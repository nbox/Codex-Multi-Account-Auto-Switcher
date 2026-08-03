import { spawn, type ChildProcess, type SpawnOptions, type StdioOptions } from "node:child_process";
import path from "node:path";

import {
  createOneRunAccountPinConfigArguments,
  type OneRunAccountPinLease,
} from "./account-pin-launcher.js";
import type { CodexCliCandidate } from "./discovery.js";

const DEFAULT_TERMINATION_GRACE_MS = 3_000;
const MIN_TERMINATION_GRACE_MS = 100;
const MAX_TERMINATION_GRACE_MS = 30_000;
const MAX_ARGUMENT_COUNT = 4_096;
const MAX_ARGUMENT_LENGTH = 32_768;

export type CodexSessionLauncherErrorCode =
  | "invalid-launch"
  | "launch-aborted"
  | "spawn-failed"
  | "termination-failed"
  | "termination-timeout"
  | "unsupported-launch-mode";

export class CodexSessionLauncherError extends Error {
  public constructor(
    public readonly code: CodexSessionLauncherErrorCode,
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = "CodexSessionLauncherError";
  }
}

export interface CodexLaunchPlan {
  readonly executable: string;
  readonly arguments: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly shell: false;
}

export interface CreateCodexLaunchPlanInput {
  readonly candidate: CodexCliCandidate;
  readonly arguments?: readonly string[];
  readonly oneRunToken?: string;
  readonly nodeExecutable?: string;
}

export interface CodexSessionExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface CodexSessionHandle {
  readonly pid: number;
  readonly completed: Promise<CodexSessionExit>;
  terminate(): Promise<void>;
}

export interface LaunchCodexSessionInput extends CreateCodexLaunchPlanInput {
  readonly cwd?: string;
  readonly temporaryEnvironment?: Readonly<Record<string, string | undefined>>;
  readonly stdio?: StdioOptions;
  readonly signal?: AbortSignal;
  readonly oneRunPinLease?: OneRunAccountPinLease;
}

export interface SpawnedCodexProcess {
  readonly pid?: number | undefined;
  once(event: "error", listener: (error: Error) => void): this;
  once(
    event: "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
}

export interface CodexSessionLauncherRuntime {
  readonly platform: NodeJS.Platform;
  readonly baseEnvironment: Readonly<Record<string, string | undefined>>;
  readonly nodeExecutable: string;
  spawn(
    executable: string,
    argumentsList: readonly string[],
    options: SpawnOptions,
  ): SpawnedCodexProcess;
  terminateTree(process: SpawnedCodexProcess, force: boolean): Promise<void>;
  schedule(delayMs: number, callback: () => void): ReturnType<typeof setTimeout>;
  cancel(timer: ReturnType<typeof setTimeout>): void;
}

export interface CodexSessionLauncherOptions {
  readonly runtime?: CodexSessionLauncherRuntime;
  readonly terminationGraceMs?: number;
}

function isAbsolute(candidate: string): boolean {
  return path.posix.isAbsolute(candidate) || path.win32.isAbsolute(candidate);
}

function validateString(name: string, value: string, allowEmpty = true): void {
  if (
    (!allowEmpty && value.length === 0) ||
    value.length > MAX_ARGUMENT_LENGTH ||
    value.includes("\0")
  ) {
    throw new CodexSessionLauncherError("invalid-launch", `${name} is not safe to launch`);
  }
}

function validateArguments(argumentsList: readonly string[]): void {
  if (argumentsList.length > MAX_ARGUMENT_COUNT) {
    throw new CodexSessionLauncherError(
      "invalid-launch",
      `Codex launch accepts at most ${String(MAX_ARGUMENT_COUNT)} arguments`,
    );
  }
  for (const argument of argumentsList) validateString("Codex argument", argument);
}

export function createCodexLaunchPlan(input: CreateCodexLaunchPlanInput): CodexLaunchPlan {
  validateString("Codex executable", input.candidate.path, false);
  if (!isAbsolute(input.candidate.path)) {
    throw new CodexSessionLauncherError("invalid-launch", "Codex executable must be absolute");
  }
  const callerArguments = input.arguments ?? [];
  validateArguments(callerArguments);
  const pinArguments =
    input.oneRunToken === undefined
      ? []
      : [...createOneRunAccountPinConfigArguments(input.oneRunToken)];

  if (input.candidate.launchMode === "command-shell") {
    throw new CodexSessionLauncherError(
      "unsupported-launch-mode",
      "Command-shell Codex wrappers are not launched because argument boundaries cannot be guaranteed",
    );
  }
  if (input.candidate.launchMode === "node") {
    const nodeExecutable = input.nodeExecutable ?? process.execPath;
    validateString("Node executable", nodeExecutable, false);
    if (!isAbsolute(nodeExecutable)) {
      throw new CodexSessionLauncherError("invalid-launch", "Node executable must be absolute");
    }
    return {
      executable: nodeExecutable,
      arguments: [input.candidate.path, ...pinArguments, ...callerArguments],
      environment: { ELECTRON_RUN_AS_NODE: "1" },
      shell: false,
    };
  }
  return {
    executable: input.candidate.path,
    arguments: [...pinArguments, ...callerArguments],
    environment: {},
    shell: false,
  };
}

function childExit(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", () => resolve());
  });
}

async function defaultTerminateTree(
  child: SpawnedCodexProcess,
  platform: NodeJS.Platform,
  force: boolean,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) {
    throw new CodexSessionLauncherError("termination-failed", "Codex process has no valid PID");
  }
  if (platform === "win32") {
    const argumentsList = ["/pid", String(pid), "/t", ...(force ? ["/f"] : [])];
    const killer = spawn("taskkill.exe", argumentsList, {
      shell: false,
      stdio: "ignore",
      windowsHide: true,
    });
    await childExit(killer);
    return;
  }
  const signal: NodeJS.Signals = force ? "SIGKILL" : "SIGTERM";
  try {
    process.kill(-pid, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ESRCH") throw error;
  }
}

function defaultRuntime(): CodexSessionLauncherRuntime {
  const platform = process.platform;
  return {
    platform,
    baseEnvironment: process.env,
    nodeExecutable: process.execPath,
    spawn: (executable, argumentsList, options) => spawn(executable, [...argumentsList], options),
    terminateTree: (child, force) => defaultTerminateTree(child, platform, force),
    schedule: (delayMs, callback) => setTimeout(callback, delayMs),
    cancel: (timer) => clearTimeout(timer),
  };
}

function createChildEnvironment(
  base: Readonly<Record<string, string | undefined>>,
  temporary: Readonly<Record<string, string | undefined>>,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...base };
  for (const [name, value] of Object.entries(temporary)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) {
      throw new CodexSessionLauncherError("invalid-launch", "Environment name is invalid");
    }
    if (value === undefined) {
      delete environment[name];
    } else {
      validateString("Environment value", value);
      environment[name] = value;
    }
  }
  return environment;
}

export class CodexSessionLauncher {
  readonly #runtime: CodexSessionLauncherRuntime;
  readonly #terminationGraceMs: number;

  public constructor(options: CodexSessionLauncherOptions = {}) {
    this.#runtime = options.runtime ?? defaultRuntime();
    this.#terminationGraceMs = options.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS;
    if (
      !Number.isSafeInteger(this.#terminationGraceMs) ||
      this.#terminationGraceMs < MIN_TERMINATION_GRACE_MS ||
      this.#terminationGraceMs > MAX_TERMINATION_GRACE_MS
    ) {
      throw new CodexSessionLauncherError(
        "invalid-launch",
        `terminationGraceMs must be from ${String(MIN_TERMINATION_GRACE_MS)} through ${String(MAX_TERMINATION_GRACE_MS)}`,
      );
    }
  }

  public launch(input: LaunchCodexSessionInput): CodexSessionHandle {
    const lease = input.oneRunPinLease;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      lease?.release();
    };
    if (input.signal?.aborted === true) {
      release();
      throw new CodexSessionLauncherError("launch-aborted", "Codex launch was already cancelled");
    }
    try {
      if (input.cwd !== undefined) {
        validateString("Working directory", input.cwd, false);
        if (!isAbsolute(input.cwd)) {
          throw new CodexSessionLauncherError(
            "invalid-launch",
            "Working directory must be absolute",
          );
        }
      }
    } catch (error) {
      release();
      throw error;
    }
    if (
      lease !== undefined &&
      input.oneRunToken !== undefined &&
      input.oneRunToken !== lease.runToken
    ) {
      release();
      throw new CodexSessionLauncherError(
        "invalid-launch",
        "One-run token does not match the claimed launch lease",
      );
    }

    let plan: CodexLaunchPlan;
    let environment: NodeJS.ProcessEnv;
    try {
      plan = createCodexLaunchPlan({
        candidate: input.candidate,
        ...(input.arguments === undefined ? {} : { arguments: input.arguments }),
        ...(lease === undefined
          ? input.oneRunToken === undefined
            ? {}
            : { oneRunToken: input.oneRunToken }
          : { oneRunToken: lease.runToken }),
        nodeExecutable: input.nodeExecutable ?? this.#runtime.nodeExecutable,
      });
      environment = createChildEnvironment(
        this.#runtime.baseEnvironment,
        input.temporaryEnvironment ?? {},
      );
      Object.assign(environment, plan.environment);
    } catch (error) {
      release();
      throw error;
    }

    let child: SpawnedCodexProcess;
    try {
      child = this.#runtime.spawn(plan.executable, plan.arguments, {
        cwd: input.cwd,
        env: environment,
        stdio: input.stdio ?? "inherit",
        shell: false,
        detached: this.#runtime.platform !== "win32",
        windowsHide: false,
      });
    } catch (error) {
      release();
      throw new CodexSessionLauncherError("spawn-failed", "Unable to start Codex", {
        cause: error,
      });
    }
    const pid = child.pid;
    if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) {
      release();
      throw new CodexSessionLauncherError("spawn-failed", "Codex process returned no valid PID");
    }

    let settled = false;
    let terminationStarted = false;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let settleResolve!: (exit: CodexSessionExit) => void;
    let settleReject!: (error: Error) => void;
    const completed = new Promise<CodexSessionExit>((resolve, reject) => {
      settleResolve = resolve;
      settleReject = reject;
    });
    const settle = (result: CodexSessionExit | Error): void => {
      if (settled) return;
      settled = true;
      if (forceTimer !== undefined) this.#runtime.cancel(forceTimer);
      if (timeoutTimer !== undefined) this.#runtime.cancel(timeoutTimer);
      input.signal?.removeEventListener("abort", onAbort);
      release();
      if (result instanceof Error) settleReject(result);
      else settleResolve(result);
    };
    const force = async (): Promise<void> => {
      if (settled) return;
      try {
        await this.#runtime.terminateTree(child, true);
      } catch (error) {
        settle(
          new CodexSessionLauncherError("termination-failed", "Unable to force-stop Codex", {
            cause: error,
          }),
        );
        return;
      }
      if (!settled) {
        timeoutTimer = this.#runtime.schedule(this.#terminationGraceMs, () => {
          settle(
            new CodexSessionLauncherError(
              "termination-timeout",
              "Codex process did not exit after force-stop",
            ),
          );
        });
      }
    };
    const terminate = async (): Promise<void> => {
      if (settled) return;
      if (!terminationStarted) {
        terminationStarted = true;
        try {
          await this.#runtime.terminateTree(child, false);
        } catch {
          await force();
          await completed.then(
            () => undefined,
            () => undefined,
          );
          return;
        }
        if (!settled) {
          forceTimer = this.#runtime.schedule(this.#terminationGraceMs, () => {
            void force();
          });
        }
      }
      await completed.then(
        () => undefined,
        () => undefined,
      );
    };
    const onAbort = (): void => {
      void terminate();
    };
    child.once("error", (error) => {
      settle(
        new CodexSessionLauncherError("spawn-failed", "Codex process failed", { cause: error }),
      );
    });
    child.once("close", (code, signal) => {
      settle({ code, signal });
    });
    input.signal?.addEventListener("abort", onAbort, { once: true });

    return { pid, completed, terminate };
  }
}
