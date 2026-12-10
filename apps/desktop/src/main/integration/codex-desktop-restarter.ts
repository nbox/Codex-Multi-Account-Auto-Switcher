import { execFile, spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";

import type { CodexCliDiscoveryResult } from "@codex-switcher/codex-integration";
import {
  discoverMacCodexDesktopApp,
  type MacCodexDesktopDiscoveryResult,
} from "./codex-desktop-app-discovery.js";

export type CodexDesktopRestartOutcome =
  | "restarted"
  | "started"
  | "switcher-dependent"
  | "not-found"
  | "ambiguous"
  | "unsupported"
  | "process-check-failed"
  | "quit-failed"
  | "quit-timeout"
  | "codex-cli-running"
  | "busy"
  | "stopped-action-failed"
  | "launch-failed"
  | "launch-timeout";

export type CodexDesktopStoppedActionPreflightOutcome =
  | "ready"
  | "switcher-dependent"
  | "codex-cli-running"
  | "not-found"
  | "ambiguous"
  | "unsupported"
  | "process-check-failed";

export type CodexDesktopProcessState =
  "running" | "not-running" | "not-found" | "ambiguous" | "unsupported" | "process-check-failed";

interface CodexDesktopTarget {
  readonly applicationPath: string;
  readonly executablePath: string;
  readonly auxiliaryExecutablePath?: string | null;
}

export interface CodexDesktopProcessRuntime {
  listProcessIds(executablePath: string): Promise<readonly number[]>;
  listAuxiliaryProcessIds?(executablePath: string): Promise<readonly number[]>;
  listProcessParents?(): Promise<readonly ProcessParent[]>;
  isCurrentProcessDescendantOf(processIds: readonly number[]): Promise<boolean>;
  requestGracefulQuit(processIds: readonly number[]): Promise<boolean>;
  launch(targetPath: string, arguments_?: readonly string[]): Promise<void>;
}

export interface CodexDesktopRestarterOptions {
  readonly discover: () => CodexCliDiscoveryResult;
  readonly discoverDesktop?: () => MacCodexDesktopDiscoveryResult;
  readonly platform: NodeJS.Platform;
  readonly runtime: CodexDesktopProcessRuntime;
  readonly isFile?: (candidate: string) => boolean;
  readonly realpath?: (candidate: string) => string;
  readonly delay?: (milliseconds: number) => Promise<void>;
  readonly pollIntervalMs?: number;
  readonly quitTimeoutMs?: number;
  readonly launchTimeoutMs?: number;
  readonly settleDelayMs?: number;
  readonly launchArguments?: () => readonly string[] | Promise<readonly string[]>;
  readonly onDiagnosticError?: (
    error: unknown,
    phase:
      | "process-inventory"
      | "process-parent-inventory"
      | "descendant-check"
      | "graceful-quit"
      | "process-poll"
      | "stopped-action"
      | "launch",
  ) => void;
}

function defaultIsFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function defaultRealpath(candidate: string): string {
  try {
    return realpathSync(candidate);
  } catch {
    return candidate;
  }
}

function defaultDelay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function validDuration(value: number | undefined, fallback: number, minimum: number): number {
  return value !== undefined && Number.isInteger(value) && value >= minimum ? value : fallback;
}

export function resolveWindowsCodexDesktopTarget(
  discovery: CodexCliDiscoveryResult,
  platform: NodeJS.Platform,
  options: {
    readonly isFile?: (candidate: string) => boolean;
    readonly realpath?: (candidate: string) => string;
  } = {},
):
  | { readonly target: CodexDesktopTarget }
  | { readonly error: "not-found" | "ambiguous" | "unsupported" } {
  if (platform !== "win32") return { error: "unsupported" };
  if (discovery.status === "ambiguous") return { error: "ambiguous" };
  if (discovery.status !== "found" || discovery.candidate.source !== "desktop-bundle") {
    return { error: "not-found" };
  }

  const pathApi = path.win32;
  const isFile = options.isFile ?? defaultIsFile;
  const realpath = options.realpath ?? defaultRealpath;
  const cliPath = pathApi.normalize(discovery.candidate.path);
  const resourcesDirectory = pathApi.dirname(cliPath);
  let applicationPath = pathApi.dirname(resourcesDirectory);
  if (
    pathApi.basename(cliPath).toLowerCase() !== "codex.exe" ||
    pathApi.basename(resourcesDirectory).toLowerCase() !== "resources"
  ) {
    return { error: "not-found" };
  }
  const executableRoots = [
    applicationPath,
    ...(pathApi.basename(applicationPath).toLowerCase() === "app"
      ? [pathApi.dirname(applicationPath)]
      : []),
  ];
  const executableCandidates = executableRoots
    .flatMap((root) => ["ChatGPT.exe", "Codex.exe"].map((name) => pathApi.join(root, name)))
    .filter(isFile);
  if (executableCandidates.length !== 1) return { error: "not-found" };
  const executablePath = executableCandidates[0]!;
  applicationPath = pathApi.dirname(executablePath);

  if (!isFile(executablePath)) return { error: "not-found" };
  return {
    target: {
      applicationPath,
      executablePath: pathApi.normalize(realpath(executablePath)),
    },
  };
}

export class CodexDesktopRestarter {
  readonly #options: CodexDesktopRestarterOptions;
  readonly #pollIntervalMs: number;
  readonly #quitTimeoutMs: number;
  readonly #launchTimeoutMs: number;
  readonly #settleDelayMs: number;
  readonly #delay: (milliseconds: number) => Promise<void>;
  #activeRestart: Promise<CodexDesktopRestartOutcome> | null = null;
  #activeRestartHasAction = false;

  public constructor(options: CodexDesktopRestarterOptions) {
    this.#options = options;
    this.#pollIntervalMs = validDuration(options.pollIntervalMs, 100, 10);
    this.#quitTimeoutMs = validDuration(options.quitTimeoutMs, 30_000, this.#pollIntervalMs);
    this.#launchTimeoutMs = validDuration(options.launchTimeoutMs, 15_000, this.#pollIntervalMs);
    this.#settleDelayMs = validDuration(options.settleDelayMs, 250, 0);
    this.#delay = options.delay ?? defaultDelay;
  }

  public restart(): Promise<CodexDesktopRestartOutcome> {
    return this.#beginRestart();
  }

  /** Process observation only; never launches, stops, or infers Desktop login. */
  public async inspect(): Promise<CodexDesktopProcessState> {
    const resolved = this.#resolveTarget(this.#options.discover());
    if ("error" in resolved) return resolved.error;
    try {
      const processes = await this.#options.runtime.listProcessIds(resolved.target.executablePath);
      return processes.length === 0 ? "not-running" : "running";
    } catch (error) {
      this.#report(error, "process-inventory");
      return "process-check-failed";
    }
  }

  public restartWithCodexStopped(
    action?: () => Promise<void>,
    rollbackUnlaunched?: () => Promise<void>,
  ): Promise<CodexDesktopRestartOutcome> {
    return this.#beginRestart(action, rollbackUnlaunched);
  }

  public async preflightStoppedAction(): Promise<CodexDesktopStoppedActionPreflightOutcome> {
    const discovery = this.#options.discover();
    const resolved = this.#resolveTarget(discovery);
    if ("error" in resolved) return resolved.error;
    const inventory = await this.#processInventory(discovery, resolved.target, true);
    if ("error" in inventory) return inventory.error;
    try {
      return inventory.running.length > 0 &&
        (await this.#options.runtime.isCurrentProcessDescendantOf(inventory.running))
        ? "switcher-dependent"
        : "ready";
    } catch (error) {
      this.#report(error, "descendant-check");
      return "process-check-failed";
    }
  }

  #beginRestart(
    action?: () => Promise<void>,
    rollbackUnlaunched?: () => Promise<void>,
  ): Promise<CodexDesktopRestartOutcome> {
    if (this.#activeRestart !== null) {
      return action === undefined && !this.#activeRestartHasAction
        ? this.#activeRestart
        : Promise.resolve("busy");
    }
    this.#activeRestartHasAction = action !== undefined;
    const operation = this.#restart(action, rollbackUnlaunched).finally(() => {
      if (this.#activeRestart === operation) {
        this.#activeRestart = null;
        this.#activeRestartHasAction = false;
      }
    });
    this.#activeRestart = operation;
    return operation;
  }

  async #restart(
    action?: () => Promise<void>,
    rollbackUnlaunched?: () => Promise<void>,
  ): Promise<CodexDesktopRestartOutcome> {
    const discovery = this.#options.discover();
    const resolved = this.#resolveTarget(discovery);
    if ("error" in resolved) return resolved.error;

    const inventory = await this.#processInventory(
      discovery,
      resolved.target,
      action !== undefined,
    );
    if ("error" in inventory) return inventory.error;
    const { running, desktopOwnedAuxiliaryProcesses, auxiliaryExecutablePath } = inventory;
    const wasRunning = running.length > 0;

    if (wasRunning) {
      try {
        if (await this.#options.runtime.isCurrentProcessDescendantOf(running)) {
          return "switcher-dependent";
        }
      } catch (error) {
        this.#report(error, "descendant-check");
        return "process-check-failed";
      }
      let quitAccepted: boolean;
      try {
        quitAccepted = await this.#options.runtime.requestGracefulQuit(running);
      } catch (error) {
        this.#report(error, "graceful-quit");
        return "quit-failed";
      }
      if (!quitAccepted) return "quit-failed";
      const exited = await this.#waitForProcessState(resolved.target.executablePath, false);
      if (exited === "error") return "process-check-failed";
      if (!exited) return "quit-timeout";
      if (
        desktopOwnedAuxiliaryProcesses.length > 0 &&
        this.#options.runtime.listAuxiliaryProcessIds !== undefined
      ) {
        const auxiliaryExited = await this.#waitForTrackedProcessesToExit(
          auxiliaryExecutablePath,
          desktopOwnedAuxiliaryProcesses,
        );
        if (auxiliaryExited === "error") return "process-check-failed";
        if (!auxiliaryExited) return "quit-timeout";
      }
      if (this.#settleDelayMs > 0) await this.#delay(this.#settleDelayMs);
    }

    if (action !== undefined) {
      // The graceful quit can take seconds. An independent process may have started meanwhile.
      const current = await this.#processInventory(discovery, resolved.target, true);
      if ("error" in current) return current.error;
      if (current.running.length > 0) return "quit-timeout";
      try {
        await action();
      } catch (error) {
        this.#report(error, "stopped-action");
        return "stopped-action-failed";
      }
    }

    const launchFailure = await this.#launchAndWait(resolved.target);
    if (launchFailure !== null) {
      // If spawn was rejected, undo the stopped action only after rechecking
      // that neither the app nor its CLI is running. A timeout is not proof.
      if (launchFailure === "launch-failed" && rollbackUnlaunched !== undefined) {
        const after = await this.#processInventory(discovery, resolved.target, true);
        if (!("error" in after) && after.running.length === 0) await rollbackUnlaunched();
      }
      return launchFailure;
    }
    return wasRunning ? "restarted" : "started";
  }

  async #processInventory(
    discovery: CodexCliDiscoveryResult,
    target: CodexDesktopTarget,
    inspectAuxiliaryProcesses: boolean,
  ): Promise<
    | {
        readonly running: readonly number[];
        readonly auxiliaryExecutablePath: string;
        readonly desktopOwnedAuxiliaryProcesses: readonly number[];
      }
    | { readonly error: "process-check-failed" | "codex-cli-running" }
  > {
    let running: readonly number[];
    try {
      running = await this.#options.runtime.listProcessIds(target.executablePath);
    } catch (error) {
      this.#report(error, "process-inventory");
      return { error: "process-check-failed" };
    }
    if (inspectAuxiliaryProcesses && this.#options.platform === "darwin") {
      const resourcesPath = path.posix.join(target.applicationPath, "Contents", "Resources");
      const supportedCliPaths = [
        path.posix.join(resourcesPath, "codex"),
        path.posix.join(resourcesPath, "codex-cli", "bin", "codex"),
        target.auxiliaryExecutablePath,
      ];
      if (
        discovery.status !== "found" ||
        discovery.candidate.source !== "desktop-bundle" ||
        !supportedCliPaths.includes(discovery.candidate.path)
      ) {
        return { error: "process-check-failed" };
      }
    }
    if (inspectAuxiliaryProcesses && target.auxiliaryExecutablePath === null) {
      return { error: "process-check-failed" };
    }
    const auxiliaryExecutablePath =
      target.auxiliaryExecutablePath ??
      defaultRealpath(discovery.status === "found" ? discovery.candidate.path : "");
    if (!inspectAuxiliaryProcesses || this.#options.runtime.listAuxiliaryProcessIds === undefined) {
      return { running, auxiliaryExecutablePath, desktopOwnedAuxiliaryProcesses: [] };
    }

    let auxiliaryProcesses: readonly number[];
    let processParents: readonly ProcessParent[];
    try {
      auxiliaryProcesses =
        await this.#options.runtime.listAuxiliaryProcessIds(auxiliaryExecutablePath);
      processParents =
        this.#options.runtime.listProcessParents === undefined
          ? []
          : await this.#options.runtime.listProcessParents();
    } catch (error) {
      this.#report(error, "process-parent-inventory");
      return { error: "process-check-failed" };
    }
    if (auxiliaryProcesses.length > 0 && this.#options.runtime.listProcessParents === undefined) {
      return { error: "codex-cli-running" };
    }
    const desktopOwnedAuxiliaryProcesses = auxiliaryProcesses.filter((processId) =>
      isProcessDescendantOf(processId, running, processParents),
    );
    if (
      auxiliaryProcesses.some((processId) => !desktopOwnedAuxiliaryProcesses.includes(processId))
    ) {
      return { error: "codex-cli-running" };
    }
    return { running, auxiliaryExecutablePath, desktopOwnedAuxiliaryProcesses };
  }

  #resolveTarget(
    discovery: CodexCliDiscoveryResult,
  ):
    | { readonly target: CodexDesktopTarget }
    | { readonly error: "not-found" | "ambiguous" | "unsupported" } {
    if (this.#options.platform === "darwin") {
      const result = (this.#options.discoverDesktop ?? discoverMacCodexDesktopApp)();
      return result.status === "found" ? { target: result.target } : { error: result.status };
    }
    return resolveWindowsCodexDesktopTarget(discovery, this.#options.platform, {
      ...(this.#options.isFile === undefined ? {} : { isFile: this.#options.isFile }),
      ...(this.#options.realpath === undefined ? {} : { realpath: this.#options.realpath }),
    });
  }

  async #waitForTrackedProcessesToExit(
    executablePath: string,
    trackedProcessIds: readonly number[],
  ): Promise<boolean | "error"> {
    const tracked = new Set(trackedProcessIds);
    for (let elapsed = 0; elapsed <= this.#quitTimeoutMs; elapsed += this.#pollIntervalMs) {
      try {
        const processIds = await this.#options.runtime.listAuxiliaryProcessIds!(executablePath);
        if (!processIds.some((processId) => tracked.has(processId))) return true;
      } catch (error) {
        this.#report(error, "process-poll");
        return "error";
      }
      if (elapsed < this.#quitTimeoutMs) {
        await this.#delay(Math.min(this.#pollIntervalMs, this.#quitTimeoutMs - elapsed));
      }
    }
    return false;
  }

  async #launchAndWait(
    target: CodexDesktopTarget,
  ): Promise<"launch-failed" | "launch-timeout" | "process-check-failed" | null> {
    try {
      const targetPath =
        this.#options.platform === "win32" ? target.executablePath : target.applicationPath;
      const arguments_ = (await this.#options.launchArguments?.()) ?? [];
      if (arguments_.length === 0) await this.#options.runtime.launch(targetPath);
      else await this.#options.runtime.launch(targetPath, arguments_);
    } catch (error) {
      this.#report(error, "launch");
      return "launch-failed";
    }
    const launched = await this.#waitForProcessState(target.executablePath, true);
    if (launched === "error") return "process-check-failed";
    if (!launched) return "launch-timeout";
    return null;
  }

  async #waitForProcessState(
    executablePath: string,
    expectedRunning: boolean,
  ): Promise<boolean | "error"> {
    const timeout = expectedRunning ? this.#launchTimeoutMs : this.#quitTimeoutMs;
    for (let elapsed = 0; elapsed <= timeout; elapsed += this.#pollIntervalMs) {
      try {
        const processIds = await this.#options.runtime.listProcessIds(executablePath);
        if (processIds.length > 0 === expectedRunning) return true;
      } catch (error) {
        this.#report(error, "process-poll");
        return "error";
      }
      if (elapsed < timeout) {
        await this.#delay(Math.min(this.#pollIntervalMs, timeout - elapsed));
      }
    }
    return false;
  }

  #report(
    error: unknown,
    phase: Parameters<NonNullable<CodexDesktopRestarterOptions["onDiagnosticError"]>>[1],
  ): void {
    try {
      this.#options.onDiagnosticError?.(error, phase);
    } catch {
      // Diagnostics must never change restart or recovery behavior.
    }
  }
}

function execute(
  executable: string,
  arguments_: readonly string[],
  environment?: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      [...arguments_],
      {
        encoding: "utf8",
        windowsHide: true,
        ...(environment === undefined ? {} : { env: environment }),
      },
      (error, stdout) => {
        if (error) reject(error instanceof Error ? error : new Error("Child process failed"));
        else resolve(stdout);
      },
    );
  });
}

function parseProcessIds(output: string): readonly number[] {
  return output
    .split(/\r?\n/u)
    .map((value) => Number.parseInt(value.trim(), 10))
    .filter((value) => Number.isSafeInteger(value) && value > 0);
}

export interface ProcessParent {
  readonly processId: number;
  readonly parentProcessId: number;
}

function parseProcessParents(output: string): readonly ProcessParent[] {
  return output
    .split(/\r?\n/u)
    .map((line) => /^\s*(\d+)[\s,:]+(\d+)\s*$/u.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({
      processId: Number.parseInt(match[1]!, 10),
      parentProcessId: Number.parseInt(match[2]!, 10),
    }))
    .filter(
      ({ processId, parentProcessId }) =>
        Number.isSafeInteger(processId) &&
        processId > 0 &&
        Number.isSafeInteger(parentProcessId) &&
        parentProcessId >= 0,
    );
}

export function isProcessDescendantOf(
  processId: number,
  ancestorProcessIds: readonly number[],
  processParents: readonly ProcessParent[],
): boolean {
  const ancestors = new Set(ancestorProcessIds);
  const parentByProcess = new Map(
    processParents.map((entry) => [entry.processId, entry.parentProcessId]),
  );
  const visited = new Set<number>();
  let current = processId;
  while (current > 0 && !visited.has(current)) {
    if (ancestors.has(current)) return true;
    visited.add(current);
    current = parentByProcess.get(current) ?? 0;
  }
  return false;
}

export class NodeCodexDesktopProcessRuntime implements CodexDesktopProcessRuntime {
  public constructor(
    private readonly platform: NodeJS.Platform,
    private readonly executeCommand: typeof execute = execute,
  ) {}

  public async listProcessIds(executablePath: string): Promise<readonly number[]> {
    if (this.platform === "darwin") {
      const output = await this.executeCommand("/bin/ps", ["-axo", "pid=,comm="]);
      const expected = defaultRealpath(executablePath);
      return output
        .split(/\r?\n/u)
        .map((line) => /^\s*(\d+)\s+(.+?)\s*$/u.exec(line))
        .filter((match): match is RegExpExecArray => match !== null)
        .filter((match) => defaultRealpath(match[2]!) === expected)
        .map((match) => Number.parseInt(match[1]!, 10))
        .filter((value) => Number.isSafeInteger(value) && value > 0);
    }
    if (this.platform === "win32") {
      return this.#listWindowsProcessIds(executablePath, false);
    }
    throw new Error(`Unsupported Codex desktop platform: ${this.platform}`);
  }

  public listAuxiliaryProcessIds(executablePath: string): Promise<readonly number[]> {
    if (this.platform === "win32") return this.#listWindowsProcessIds(executablePath, true);
    return this.listProcessIds(executablePath);
  }

  public async listProcessParents(): Promise<readonly ProcessParent[]> {
    if (this.platform === "darwin") {
      const output = await this.executeCommand("/bin/ps", ["-axo", "pid=,ppid="]);
      return parseProcessParents(output);
    }
    if (this.platform === "win32") {
      const output = await this.executeCommand("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | ForEach-Object { '{0}:{1}' -f $_.ProcessId,$_.ParentProcessId }",
      ]);
      return parseProcessParents(output);
    }
    throw new Error(`Unsupported Codex desktop platform: ${this.platform}`);
  }

  public async isCurrentProcessDescendantOf(processIds: readonly number[]): Promise<boolean> {
    return isProcessDescendantOf(process.pid, processIds, await this.listProcessParents());
  }

  public async requestGracefulQuit(processIds: readonly number[]): Promise<boolean> {
    if (this.platform === "darwin") {
      let accepted = true;
      for (const processId of processIds) {
        try {
          process.kill(processId, "SIGTERM");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") accepted = false;
        }
      }
      return accepted;
    }
    if (this.platform === "win32") {
      try {
        await this.executeCommand(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$all = $true; foreach ($idText in ($env:CODEX_SWITCHER_TARGET_PIDS -split ',')) { $targetProcess = Get-Process -Id ([int]$idText) -ErrorAction SilentlyContinue; if ($null -ne $targetProcess -and -not $targetProcess.CloseMainWindow()) { $all = $false } }; if (-not $all) { exit 2 }",
          ],
          {
            ...process.env,
            CODEX_SWITCHER_TARGET_PIDS: processIds.join(","),
          },
        );
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  public async launch(targetPath: string, arguments_: readonly string[] = []): Promise<void> {
    if (this.platform === "darwin") {
      await this.executeCommand(
        "/usr/bin/open",
        arguments_.length === 0 ? [targetPath] : [targetPath, "--args", ...arguments_],
      );
      return;
    }
    if (this.platform === "win32") {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(targetPath, [...arguments_], {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      });
      return;
    }
    throw new Error(`Unsupported Codex desktop platform: ${this.platform}`);
  }

  async #listWindowsProcessIds(
    executablePath: string,
    includeAuxiliary: boolean,
  ): Promise<readonly number[]> {
    const command = includeAuxiliary
      ? "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and [String]::Equals($_.ExecutablePath, $env:CODEX_SWITCHER_TARGET_EXECUTABLE, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.ProcessId }"
      : "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and [String]::Equals($_.ExecutablePath, $env:CODEX_SWITCHER_TARGET_EXECUTABLE, [StringComparison]::OrdinalIgnoreCase) -and ($_.CommandLine -eq $null -or $_.CommandLine -notmatch '(?i)(?:^|\\s)--type=') } | ForEach-Object { $_.ProcessId }";
    const output = await this.executeCommand(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { ...process.env, CODEX_SWITCHER_TARGET_EXECUTABLE: executablePath },
    );
    return parseProcessIds(output);
  }
}
