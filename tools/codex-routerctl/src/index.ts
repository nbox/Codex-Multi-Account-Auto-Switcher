#!/usr/bin/env node

import os from "node:os";
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  CodexIntegrationService,
  CodexSessionRetagService,
  ConfigurationMutationLeaseManager,
  discoverCodexCli,
  HttpCodexRouterVerifier,
  resolveCodexBindingPaths,
  resolveCodexHome,
  type CodexIntegrationResult,
  type CodexIntegrationStatus,
  type CodexRouterConnection,
  type CodexCliDiscoveryResult,
  type CodexSessionRetagResult,
  type CodexSessionRetagStatus,
} from "@codex-switcher/codex-integration";
import {
  createDiagnosticPreview,
  redactText,
  type DiagnosticSnapshotInput,
} from "@codex-switcher/diagnostics";
import { atomicWriteFile, resolveApplicationDataDirectory } from "@codex-switcher/platform-node";

const MAX_ARGUMENTS = 64;

export type RouterCtlCommand =
  | "status"
  | "connect"
  | "disconnect"
  | "repair"
  | "doctor"
  | "export"
  | "history-status"
  | "history-assess"
  | "history-preview"
  | "history-apply"
  | "history-reverse"
  | "history-adopt"
  | "history-restore";

export interface RouterCtlIo {
  readonly write: (text: string) => void;
  readonly error: (text: string) => void;
}

export interface RouterCtlService {
  inspect(): Promise<CodexIntegrationStatus>;
  connect(options: {
    readonly consent: true;
    readonly connection: CodexRouterConnection;
  }): Promise<CodexIntegrationResult>;
  disconnect(): Promise<CodexIntegrationResult>;
  repair(): Promise<CodexIntegrationResult>;
}

export interface RouterCtlDependencies {
  readonly service: RouterCtlService;
  readonly discover: () => CodexCliDiscoveryResult;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly applicationVersion: string;
  readonly sessionRetag: Pick<
    CodexSessionRetagService,
    | "status"
    | "recoveryAssessment"
    | "preview"
    | "apply"
    | "reverse"
    | "adoptVerifiedCurrentState"
    | "restoreLatest"
  >;
  readonly isCodexClosed: () => Promise<boolean>;
  readonly now?: () => Date;
}

export interface ParsedRouterCtlArguments {
  readonly command: RouterCtlCommand;
  readonly consent: boolean;
  readonly confirmed: boolean;
  readonly keepBackup?: true;
  readonly outputPath?: string;
  readonly baseUrl?: string;
  readonly bearerToken?: string;
}

export class RouterCtlUsageError extends Error {}

const commands = new Set<RouterCtlCommand>([
  "status",
  "connect",
  "disconnect",
  "repair",
  "doctor",
  "export",
  "history-status",
  "history-assess",
  "history-preview",
  "history-apply",
  "history-reverse",
  "history-adopt",
  "history-restore",
]);

function takeValue(
  args: readonly string[],
  index: number,
  flag: string,
): { value: string; next: number } {
  const value = args[index + 1];
  if (value === undefined || value.length === 0 || value.includes("\0")) {
    throw new RouterCtlUsageError(`${flag} requires a bounded value`);
  }
  return { value, next: index + 2 };
}

export function parseRouterCtlArguments(args: readonly string[]): ParsedRouterCtlArguments {
  if (args.length === 0 || args.length > MAX_ARGUMENTS) {
    throw new RouterCtlUsageError(
      "Usage: codex-routerctl <status|connect|disconnect|repair|doctor|export|history-status|history-assess|history-preview|history-apply|history-reverse|history-adopt|history-restore>",
    );
  }
  const command = args[0];
  if (!commands.has(command as RouterCtlCommand)) throw new RouterCtlUsageError("Unknown command");
  let consent = false;
  let confirmed = false;
  let keepBackup: true | undefined;
  let outputPath: string | undefined;
  let baseUrl: string | undefined;
  let bearerToken: string | undefined;
  let index = 1;
  while (index < args.length) {
    const flag = args[index];
    if (flag === "--consent") {
      consent = true;
      index += 1;
    } else if (flag === "--yes") {
      confirmed = true;
      index += 1;
    } else if (flag === "--keep-backup") {
      keepBackup = true;
      index += 1;
    } else if (flag === "--output") {
      const result = takeValue(args, index, flag);
      outputPath = result.value;
      index = result.next;
    } else if (flag === "--base-url") {
      const result = takeValue(args, index, flag);
      baseUrl = result.value;
      index = result.next;
    } else if (flag === "--bearer-token") {
      throw new RouterCtlUsageError(
        "Pass the local router bearer token through CODEX_SWITCHER_ROUTER_TOKEN",
      );
    } else {
      throw new RouterCtlUsageError(`Unknown option: ${flag}`);
    }
  }
  if (command === "connect" && !consent) {
    throw new RouterCtlUsageError("connect requires --consent");
  }
  if (
    (command === "history-apply" ||
      command === "history-reverse" ||
      command === "history-adopt" ||
      command === "history-restore") &&
    !confirmed
  ) {
    throw new RouterCtlUsageError(`${command} requires --yes`);
  }
  if (
    confirmed &&
    command !== "history-apply" &&
    command !== "history-reverse" &&
    command !== "history-adopt" &&
    command !== "history-restore"
  ) {
    throw new RouterCtlUsageError("--yes is valid only for history write operations");
  }
  if (command !== "export" && outputPath !== undefined) {
    throw new RouterCtlUsageError("--output is valid only for export");
  }
  if (keepBackup && command !== "history-apply" && command !== "history-reverse") {
    throw new RouterCtlUsageError(
      "--keep-backup is valid only for history-apply or history-reverse",
    );
  }
  return {
    command: command as RouterCtlCommand,
    consent,
    confirmed,
    ...(keepBackup === undefined ? {} : { keepBackup }),
    ...(outputPath === undefined ? {} : { outputPath }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(bearerToken === undefined ? {} : { bearerToken }),
  };
}

function historyStatusJson(status: CodexSessionRetagStatus): string {
  return JSON.stringify({
    forward: status.forward,
    reverse: status.reverse,
    repairRequired: status.repairRequired,
    backupAvailable: status.backupAvailable,
  });
}

function historyResultJson(result: CodexSessionRetagResult): string {
  return JSON.stringify({
    sourceProvider: result.sourceProvider,
    targetProvider: result.targetProvider,
    changed: result.changed,
    jsonlFilesScanned: result.jsonlFilesScanned,
    jsonlFilesMatched: result.jsonlFilesMatched,
    jsonlRecordsMatched: result.jsonlRecordsMatched,
    jsonlFilesUpdated: result.jsonlFilesUpdated,
    sqliteDatabasesScanned: result.sqliteDatabasesScanned,
    sqliteDatabasesMatched: result.sqliteDatabasesMatched,
    sqliteRowsMatched: result.sqliteRowsMatched,
    sqliteRowsUpdated: result.sqliteRowsUpdated,
    backupCreated: result.backupId !== null,
  });
}

function statusJson(status: CodexIntegrationStatus): string {
  return JSON.stringify({
    code: status.code,
    managed: status.managed,
    configExists: status.configExists,
    bound: status.bound,
    router: status.router,
    restartRequired: status.restartRequired,
  });
}

function discoveryJson(discovery: CodexCliDiscoveryResult, homeDirectory: string): string {
  const mask = (value: string): string => redactText(value.replaceAll(homeDirectory, "<home>"));
  if (discovery.status === "found") {
    return JSON.stringify({
      status: discovery.status,
      path: mask(discovery.candidate.path),
      launchMode: discovery.candidate.launchMode,
    });
  }
  return JSON.stringify({
    status: discovery.status,
    ...(discovery.status === "ambiguous"
      ? { candidates: discovery.candidates.map((candidate) => mask(candidate.path)) }
      : {}),
  });
}

function diagnosticInput(
  dependencies: RouterCtlDependencies,
  status: CodexIntegrationStatus,
  discovery: CodexCliDiscoveryResult,
): DiagnosticSnapshotInput {
  const generatedAt = (dependencies.now ?? (() => new Date()))().toISOString();
  return {
    generatedAt,
    applicationVersion: dependencies.applicationVersion,
    homeDirectory: dependencies.homeDirectory,
    system: { platform: dependencies.platform, architecture: os.arch(), release: os.release() },
    router: { state: status.router },
    storage: { databaseState: "not-inspected", vaultState: "not-inspected" },
    operations: { lastIntegrationVerificationCode: status.code },
    compatibility: {
      clients: [
        {
          kind: "codex-cli",
          version: discovery.status === "found" ? discovery.candidate.launchMode : "unresolved",
          status: discovery.status,
        },
      ],
    },
    configuration: {
      state: status.code,
      topLevelKeys: [],
      providerIds: status.bound ? ["codex-switcher"] : [],
    },
  };
}

export async function runRouterCtl(
  args: readonly string[],
  dependencies: RouterCtlDependencies,
  io: RouterCtlIo,
): Promise<number> {
  const parsed = parseRouterCtlArguments(args);
  if (parsed.command === "history-status") {
    io.write(historyStatusJson(await dependencies.sessionRetag.status()));
    return 0;
  }
  if (parsed.command === "history-assess") {
    io.write(JSON.stringify(await dependencies.sessionRetag.recoveryAssessment()));
    return 0;
  }
  if (parsed.command === "history-preview") {
    io.write(JSON.stringify(await dependencies.sessionRetag.preview("openai", "codex-switcher")));
    return 0;
  }
  if (
    parsed.command === "history-apply" ||
    parsed.command === "history-reverse" ||
    parsed.command === "history-adopt" ||
    parsed.command === "history-restore"
  ) {
    if (!(await dependencies.isCodexClosed())) {
      io.error("Close Codex Desktop and every Codex CLI process before changing chat metadata");
      return 4;
    }
    if (parsed.command === "history-restore") {
      const restored = await dependencies.sessionRetag.restoreLatest({
        confirmed: true,
        codexClosed: true,
      });
      io.write(JSON.stringify({ restored: restored.restored }));
      return 0;
    }
    if (parsed.command === "history-adopt") {
      const adopted = await dependencies.sessionRetag.adoptVerifiedCurrentState({
        confirmed: true,
        codexClosed: true,
      });
      io.write(JSON.stringify(adopted));
      return 0;
    }
    const options = {
      confirmed: true,
      codexClosed: true,
      ...(parsed.keepBackup === undefined ? {} : { keepBackup: parsed.keepBackup }),
    } as const;
    const result =
      parsed.command === "history-apply"
        ? await dependencies.sessionRetag.apply(options)
        : await dependencies.sessionRetag.reverse(options);
    io.write(historyResultJson(result));
    return 0;
  }
  if (parsed.command === "status") {
    io.write(statusJson(await dependencies.service.inspect()));
    return 0;
  }
  if (parsed.command === "doctor") {
    const discovery = dependencies.discover();
    const status = await dependencies.service.inspect();
    io.write(
      JSON.stringify({
        status: JSON.parse(statusJson(status)) as unknown,
        cli: JSON.parse(discoveryJson(discovery, dependencies.homeDirectory)) as unknown,
      }),
    );
    return 0;
  }
  if (parsed.command === "export") {
    const discovery = dependencies.discover();
    const status = await dependencies.service.inspect();
    const preview = createDiagnosticPreview(diagnosticInput(dependencies, status, discovery));
    if (parsed.outputPath === undefined) io.write(preview.json);
    else {
      const pathApi = dependencies.platform === "win32" ? path.win32 : path.posix;
      if (
        parsed.outputPath.includes("\0") ||
        !pathApi.isAbsolute(parsed.outputPath) ||
        pathApi.extname(parsed.outputPath).toLowerCase() !== ".json"
      ) {
        throw new RouterCtlUsageError("Diagnostic export requires an absolute .json target");
      }
      await atomicWriteFile(parsed.outputPath, preview.json, {
        platform: dependencies.platform,
        directoryMode: 0o700,
        fileMode: 0o600,
      });
      io.write(JSON.stringify({ exported: true, byteLength: preview.byteLength }));
    }
    return 0;
  }
  if (parsed.command === "disconnect") {
    io.write(statusJson((await dependencies.service.disconnect()).status));
    return 0;
  }
  if (parsed.command === "repair") {
    io.write(statusJson((await dependencies.service.repair()).status));
    return 0;
  }
  const baseUrl = parsed.baseUrl ?? dependencies.environment["CODEX_SWITCHER_ROUTER_BASE_URL"];
  const bearerToken = dependencies.environment["CODEX_SWITCHER_ROUTER_TOKEN"];
  if (baseUrl === undefined || bearerToken === undefined) {
    io.error("connect requires CODEX_SWITCHER_ROUTER_BASE_URL and CODEX_SWITCHER_ROUTER_TOKEN");
    return 2;
  }
  io.write(
    statusJson(
      (
        await dependencies.service.connect({
          consent: true,
          connection: { baseUrl, bearerToken },
        })
      ).status,
    ),
  );
  return 0;
}

function createNodeDependencies(): RouterCtlDependencies {
  const homeDirectory = os.homedir();
  const codexHome = resolveCodexHome({
    platform: process.platform,
    homeDirectory,
    environment: process.env,
  });
  const dataDirectory = resolveApplicationDataDirectory({
    platform: process.platform,
    homeDirectory,
    ...(process.platform === "win32" && process.env["APPDATA"] !== undefined
      ? { roamingAppDataDirectory: process.env["APPDATA"] }
      : {}),
  });
  const paths = resolveCodexBindingPaths({
    platform: process.platform,
    configPath: codexHome.configPath,
    applicationDataDirectory: dataDirectory,
  });
  const leaseManager = new ConfigurationMutationLeaseManager({
    leasePath: paths.leasePath,
    owner: "codex-routerctl",
  });
  const service = new CodexIntegrationService({
    paths,
    leaseManager,
    routerVerifier: new HttpCodexRouterVerifier(),
  });
  const sessionRetag = new CodexSessionRetagService({
    codexHome: codexHome.codexHome,
    platform: process.platform,
    leaseManager,
  });
  const discover = () =>
    discoverCodexCli({
      platform: process.platform,
      environment: process.env,
      excludedPaths: [process.argv[1] ?? ""],
    });
  return {
    service,
    sessionRetag,
    discover,
    isCodexClosed: () => verifyCodexClosed(discover(), process.platform),
    environment: process.env,
    homeDirectory,
    platform: process.platform,
    applicationVersion: process.env["CODEX_SWITCHER_APP_VERSION"] ?? "unknown",
  };
}

const executeFile = promisify(execFile);

function canonicalPath(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return path.normalize(value);
  }
}

function guardedExecutablePaths(
  discovery: CodexCliDiscoveryResult,
  platform: NodeJS.Platform,
): readonly string[] | null {
  if (discovery.status !== "found") return null;
  const cliPath = canonicalPath(discovery.candidate.path);
  const values = new Set([cliPath]);
  if (discovery.candidate.source === "desktop-bundle") {
    const pathApi = platform === "win32" ? path.win32 : path.posix;
    if (platform === "darwin") {
      const contents = pathApi.dirname(pathApi.dirname(discovery.candidate.path));
      const application = pathApi.dirname(contents);
      const bundleName = pathApi.basename(application).replace(/\.app$/u, "");
      values.add(canonicalPath(pathApi.join(contents, "MacOS", bundleName)));
    } else if (platform === "win32") {
      const application = pathApi.dirname(pathApi.dirname(discovery.candidate.path));
      values.add(canonicalPath(pathApi.join(application, `${pathApi.basename(application)}.exe`)));
    }
  }
  return [...values];
}

async function verifyCodexClosed(
  discovery: CodexCliDiscoveryResult,
  platform: NodeJS.Platform,
): Promise<boolean> {
  const expected = guardedExecutablePaths(discovery, platform);
  if (expected === null || expected.length === 0) return false;
  if (platform === "darwin") {
    const { stdout } = await executeFile("/bin/ps", ["-axo", "comm="], {
      encoding: "utf8",
    });
    const running = String(stdout)
      .split(/\r?\n/u)
      .map((value) => value.trim())
      .filter((value) => value.length > 0)
      .map(canonicalPath);
    return !running.some((candidate) => expected.includes(candidate));
  }
  if (platform === "win32") {
    const { stdout } = await executeFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { $_.ExecutablePath }",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    const expectedLower = expected.map((value) => value.toLowerCase());
    return !String(stdout)
      .split(/\r?\n/u)
      .map((value) => canonicalPath(value.trim()).toLowerCase())
      .some((candidate) => expectedLower.includes(candidate));
  }
  return false;
}

export async function main(args = process.argv.slice(2)): Promise<number> {
  const io: RouterCtlIo = {
    write: (text) => process.stdout.write(`${text}\n`),
    error: (text) => process.stderr.write(`${text}\n`),
  };
  try {
    return await runRouterCtl(args, createNodeDependencies(), io);
  } catch (error) {
    io.error(
      error instanceof RouterCtlUsageError ? error.message : "codex-routerctl operation failed",
    );
    return error instanceof RouterCtlUsageError ? 2 : 3;
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  process.exitCode = await main();
}
