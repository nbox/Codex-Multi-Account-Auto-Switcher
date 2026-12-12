import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";

import { atomicWriteFile, withFileOperationRetry } from "@codex-switcher/platform-node";

import { CodexBackupRotation, type CodexBackupRotationStore } from "./backup-rotation.js";
import { planFileCredentialStore } from "../config/file-credential-store.js";
import { assertNoPendingNativeProfileRepair } from "./native-profile-repair-guard.js";
import type {
  ConfigurationMutationLeaseManager,
  ConfigurationMutationLease,
} from "./mutation-lease.js";
import {
  CODEX_SWITCHER_CLIENT_TOKEN_HEADER,
  codexSwitcherBindingMaterial,
  createCodexConfigBindingPlan,
  hasCodexSwitcherBinding,
  planEmergencyCodexDetach,
  recoverCodexConfigWithoutBackup,
  restoreCodexConfig,
  standardHistoryProvider,
  withNativeLegacyProvider,
  withoutNativeLegacyProvider,
  type CodexConfigBindingOptions,
} from "../config/toml-binding.js";

import {
  readCodexProfileIdentity,
  sameCodexProfile,
  isCodexProfileIdentity,
  type CodexProfileIdentity,
} from "./profile-identity.js";

const STATE_VERSION = 1;
const BACKUP_VERSION = 1;
const ROUTER_VERIFICATION_RESPONSE_LIMIT_BYTES = 4 * 1_024;

export interface CodexBindingPaths {
  readonly configPath: string;
  readonly statePath: string;
  readonly backupPath: string;
  readonly leasePath: string;
  readonly backupDirectory?: string;
}

export interface ResolveCodexBindingPathsInput {
  readonly platform?: NodeJS.Platform;
  readonly configPath: string;
  readonly applicationDataDirectory: string;
}

export interface CodexBindingState {
  readonly version: 1;
  readonly profileIdentity?: CodexProfileIdentity;
  readonly configPath: string;
  readonly backupPath: string;
  readonly baseUrl: string;
  readonly boundConfigHash: string;
  readonly backupContentHash: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CodexBindingBackup {
  readonly version: 1;
  readonly profileIdentity?: CodexProfileIdentity;
  readonly configPath: string;
  readonly existed: boolean;
  readonly content: string;
  readonly contentHash: string;
  readonly createdAt: number;
}

export type CodexIntegrationStatusCode =
  | "not-connected"
  | "connected-and-healthy"
  | "connected-router-stopped"
  | "configuration-drift"
  | "bound-but-unmanaged"
  | "repair-required";

export type CodexRouterHealth = "healthy" | "not-checked" | "unreachable";

export interface CodexIntegrationStatus {
  readonly code: CodexIntegrationStatusCode;
  readonly managed: boolean;
  readonly configExists: boolean;
  readonly bound: boolean;
  readonly router: CodexRouterHealth;
  readonly restartRequired: boolean;
  readonly emergencyDetachAvailable?: true;
  readonly chatHistoryTarget?: "openai" | "codex-switcher";
  readonly paths: CodexBindingPaths;
}

export interface CodexIntegrationResult {
  readonly changed: boolean;
  readonly status: CodexIntegrationStatus;
}

export type CodexRouterConnection = CodexConfigBindingOptions;

export interface CodexRouterVerifier {
  verify(connection: CodexRouterConnection, signal?: AbortSignal): Promise<boolean>;
}

export type CodexRouterVerificationReason =
  | "verified"
  | "invalid-connection"
  | "invalid-url"
  | "request-failed"
  | "unexpected-status"
  | "response-too-large"
  | "invalid-response";

export interface CodexRouterVerificationDiagnostic {
  readonly outcome: "success" | "failure";
  readonly reason: CodexRouterVerificationReason;
  readonly endpoint?: string;
  readonly httpStatus?: number;
  readonly declaredResponseBytes?: number;
  readonly receivedResponseBytes?: number;
  readonly durationMs: number;
  readonly error?: unknown;
}

export interface HttpCodexRouterVerifierOptions {
  readonly fetch?: typeof fetch;
  readonly onDiagnostic?: (diagnostic: CodexRouterVerificationDiagnostic) => void;
}

export interface CodexBindingFileSystem {
  readFile(target: string, encoding: "utf8"): Promise<string>;
  writeFile(target: string, content: string, signal?: AbortSignal): Promise<void>;
  unlink(target: string, signal?: AbortSignal): Promise<void>;
}

export interface CodexIntegrationServiceOptions {
  readonly paths: CodexBindingPaths;
  readonly leaseManager: ConfigurationMutationLeaseManager;
  readonly routerVerifier: CodexRouterVerifier;
  readonly fileSystem?: Partial<CodexBindingFileSystem>;
  readonly backupRotation?: CodexBackupRotationStore;
  readonly now?: () => number;
  readonly assertProfileOwnership?: () => Promise<void>;
}

export interface ConnectCodexOptions {
  readonly consent: true;
  readonly connection: CodexRouterConnection;
  readonly signal?: AbortSignal;
  readonly preserveProvider?: true;
}

type DisconnectPurpose = "detach" | "native-mode" | "rollback";

export interface VerifyCodexOptions {
  readonly baseUrl?: string;
  readonly bearerToken?: string;
  readonly signal?: AbortSignal;
}

export interface RepairCodexOptions {
  readonly strategy?: "restore-native" | "reconnect";
  readonly connection?: CodexRouterConnection;
  readonly consent?: true;
  readonly signal?: AbortSignal;
}

export type CodexIntegrationErrorCode =
  | "configuration-conflict"
  | "consent-required"
  | "invalid-artifact"
  | "invalid-paths"
  | "repair-required"
  | "router-unavailable";

export class CodexIntegrationError extends Error {
  public constructor(
    public readonly code: CodexIntegrationErrorCode,
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = "CodexIntegrationError";
  }
}

interface FileSnapshot {
  readonly exists: boolean;
  readonly content: string;
}

interface ArtifactSet {
  readonly config: FileSnapshot;
  readonly stateFile: FileSnapshot;
  readonly backupFile: FileSnapshot;
  readonly state: CodexBindingState | null;
  readonly backup: CodexBindingBackup | null;
  readonly stateCorrupt: boolean;
  readonly backupCorrupt: boolean;
}

const nodeBindingFileSystem: CodexBindingFileSystem = {
  readFile: fs.readFile,
  writeFile: (target, content, signal) =>
    atomicWriteFile(target, content, signal === undefined ? {} : { signal }),
  unlink: async (target, signal) => {
    try {
      await withFileOperationRetry(() => fs.unlink(target), signal === undefined ? {} : { signal });
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  },
};

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function managedBindingHash(content: string): string | null {
  const material = codexSwitcherBindingMaterial(content);
  return material === null ? null : hashContent(material);
}

function matchesManagedBinding(content: string, state: CodexBindingState): boolean {
  const bindingHash = managedBindingHash(content);
  return (
    bindingHash === state.boundConfigHash ||
    // State written before the owned-fragment migration used the whole-file hash.
    hashContent(content) === state.boundConfigHash
  );
}

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/u.test(value);
}

function isLoopbackBaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "[::1]" ||
        parsed.hostname === "::1") &&
      parsed.port.length > 0 &&
      parsed.username.length === 0 &&
      parsed.password.length === 0 &&
      parsed.search.length === 0 &&
      parsed.hash.length === 0
    );
  } catch {
    return false;
  }
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readNonNegativeInteger(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(raw) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseCodexBindingState(raw: string): CodexBindingState | null {
  const record = parseJsonRecord(raw);
  if (
    record === null ||
    record["version"] !== STATE_VERSION ||
    (record["profileIdentity"] !== undefined && !isCodexProfileIdentity(record["profileIdentity"]))
  )
    return null;
  const configPath = readString(record, "configPath");
  const backupPath = readString(record, "backupPath");
  const baseUrl = readString(record, "baseUrl");
  const boundConfigHash = readString(record, "boundConfigHash");
  const backupContentHash = readString(record, "backupContentHash");
  const createdAt = readNonNegativeInteger(record, "createdAt");
  const updatedAt = readNonNegativeInteger(record, "updatedAt");
  if (
    configPath === null ||
    backupPath === null ||
    baseUrl === null ||
    boundConfigHash === null ||
    backupContentHash === null ||
    !isLoopbackBaseUrl(baseUrl) ||
    !isSha256(boundConfigHash) ||
    !isSha256(backupContentHash) ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null;
  }
  return {
    version: STATE_VERSION,
    ...(isCodexProfileIdentity(record["profileIdentity"])
      ? { profileIdentity: record["profileIdentity"] }
      : {}),
    configPath,
    backupPath,
    baseUrl,
    boundConfigHash,
    backupContentHash,
    createdAt,
    updatedAt,
  };
}

export function parseCodexBindingBackup(raw: string): CodexBindingBackup | null {
  const record = parseJsonRecord(raw);
  if (
    record === null ||
    record["version"] !== BACKUP_VERSION ||
    (record["profileIdentity"] !== undefined && !isCodexProfileIdentity(record["profileIdentity"]))
  )
    return null;
  const configPath = readString(record, "configPath");
  const content = typeof record["content"] === "string" ? record["content"] : null;
  const contentHash = readString(record, "contentHash");
  const createdAt = readNonNegativeInteger(record, "createdAt");
  if (
    configPath === null ||
    content === null ||
    contentHash === null ||
    !isSha256(contentHash) ||
    createdAt === null ||
    typeof record["existed"] !== "boolean" ||
    hashContent(content) !== contentHash
  ) {
    return null;
  }
  return {
    version: BACKUP_VERSION,
    ...(isCodexProfileIdentity(record["profileIdentity"])
      ? { profileIdentity: record["profileIdentity"] }
      : {}),
    configPath,
    existed: record["existed"],
    content,
    contentHash,
    createdAt,
  };
}

function serializeArtifact(value: CodexBindingState | CodexBindingBackup): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function validateAbsoluteFilePath(target: string): void {
  if (
    target.includes("\0") ||
    !path.isAbsolute(target) ||
    path.normalize(target) === path.parse(path.normalize(target)).root
  ) {
    throw new CodexIntegrationError("invalid-paths", "Integration paths must be absolute files");
  }
}

function validatePaths(paths: CodexBindingPaths): void {
  const values = [paths.configPath, paths.statePath, paths.backupPath, paths.leasePath];
  for (const value of values) validateAbsoluteFilePath(value);
  if (new Set(values.map((value) => path.normalize(value))).size !== values.length) {
    throw new CodexIntegrationError("invalid-paths", "Integration paths must be distinct");
  }
  if (paths.backupDirectory !== undefined) validateAbsoluteFilePath(paths.backupDirectory);
}

export function resolveCodexBindingPaths(input: ResolveCodexBindingPathsInput): CodexBindingPaths {
  const platform = input.platform ?? process.platform;
  const pathApi = platform === "darwin" ? path.posix : platform === "win32" ? path.win32 : null;
  if (pathApi === null) {
    throw new CodexIntegrationError(
      "invalid-paths",
      `Unsupported integration platform: ${platform}`,
    );
  }
  const configPath = pathApi.normalize(input.configPath);
  const dataDirectory = pathApi.normalize(input.applicationDataDirectory);
  if (
    input.configPath.includes("\0") ||
    input.applicationDataDirectory.includes("\0") ||
    !pathApi.isAbsolute(configPath) ||
    !pathApi.isAbsolute(dataDirectory) ||
    configPath === pathApi.parse(configPath).root ||
    dataDirectory === pathApi.parse(dataDirectory).root
  ) {
    throw new CodexIntegrationError(
      "invalid-paths",
      "Config and application-data paths must be safe absolute paths",
    );
  }
  const integrationDirectory = pathApi.join(dataDirectory, "integration");
  return {
    configPath,
    statePath: pathApi.join(integrationDirectory, "binding-state.json"),
    backupPath: pathApi.join(integrationDirectory, "config-backup.json"),
    leasePath: pathApi.join(integrationDirectory, "configuration-mutation.lock"),
    backupDirectory: pathApi.join(integrationDirectory, "backups"),
  };
}

type BoundedResponseBody =
  | { readonly status: "ok"; readonly raw: string; readonly byteLength: number }
  | { readonly status: "too-large"; readonly byteLength: number };

async function readBoundedResponseBody(
  response: Response,
  maximumBytes: number,
): Promise<BoundedResponseBody> {
  const declaredHeader = response.headers.get("content-length");
  const declaredLength =
    declaredHeader !== null && /^\d+$/u.test(declaredHeader) ? Number(declaredHeader) : undefined;
  if (declaredLength !== undefined && declaredLength > maximumBytes) {
    return { status: "too-large", byteLength: declaredLength };
  }

  if (response.body === null) return { status: "ok", raw: "", byteLength: 0 };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      byteLength += chunk.value.byteLength;
      if (byteLength > maximumBytes) {
        await reader.cancel();
        return { status: "too-large", byteLength };
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { status: "ok", raw: new TextDecoder().decode(body), byteLength };
}

export class HttpCodexRouterVerifier implements CodexRouterVerifier {
  readonly #fetch: typeof fetch;
  readonly #onDiagnostic: ((diagnostic: CodexRouterVerificationDiagnostic) => void) | undefined;

  public constructor(options: HttpCodexRouterVerifierOptions = {}) {
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#onDiagnostic = options.onDiagnostic;
  }

  public async verify(connection: CodexRouterConnection, signal?: AbortSignal): Promise<boolean> {
    const startedAt = performance.now();
    const report = (diagnostic: Omit<CodexRouterVerificationDiagnostic, "durationMs">): boolean => {
      try {
        this.#onDiagnostic?.({ ...diagnostic, durationMs: performance.now() - startedAt });
      } catch {
        // Diagnostics must never change the outcome of a router verification.
      }
      return diagnostic.outcome === "success";
    };
    if (
      !isLoopbackBaseUrl(connection.baseUrl) ||
      connection.bearerToken.length === 0 ||
      connection.bearerToken.length > 4_096
    ) {
      return report({ outcome: "failure", reason: "invalid-connection" });
    }
    let healthUrl: URL;
    try {
      healthUrl = new URL(`${connection.baseUrl.replace(/\/+$/u, "")}/health`);
    } catch {
      return report({ outcome: "failure", reason: "invalid-url" });
    }
    if (
      healthUrl.protocol !== "http:" ||
      (healthUrl.hostname !== "127.0.0.1" &&
        healthUrl.hostname !== "[::1]" &&
        healthUrl.hostname !== "::1")
    ) {
      return report({ outcome: "failure", reason: "invalid-url" });
    }
    const endpoint = healthUrl.toString();
    try {
      const response = await this.#fetch(healthUrl, {
        method: "GET",
        headers: { [CODEX_SWITCHER_CLIENT_TOKEN_HEADER]: connection.bearerToken },
        ...(signal === undefined ? {} : { signal }),
      });
      const declaredHeader = response.headers.get("content-length");
      const declaredResponseBytes =
        declaredHeader !== null && /^\d+$/u.test(declaredHeader)
          ? Number(declaredHeader)
          : undefined;
      if (!response.ok) {
        return report({
          outcome: "failure",
          reason: "unexpected-status",
          endpoint,
          httpStatus: response.status,
          ...(declaredResponseBytes === undefined ? {} : { declaredResponseBytes }),
        });
      }
      const body = await readBoundedResponseBody(
        response,
        ROUTER_VERIFICATION_RESPONSE_LIMIT_BYTES,
      );
      if (body.status === "too-large") {
        return report({
          outcome: "failure",
          reason: "response-too-large",
          endpoint,
          httpStatus: response.status,
          ...(declaredResponseBytes === undefined ? {} : { declaredResponseBytes }),
          receivedResponseBytes: body.byteLength,
        });
      }
      let value: unknown;
      try {
        value = JSON.parse(body.raw) as unknown;
      } catch {
        return report({
          outcome: "failure",
          reason: "invalid-response",
          endpoint,
          httpStatus: response.status,
          ...(declaredResponseBytes === undefined ? {} : { declaredResponseBytes }),
          receivedResponseBytes: body.byteLength,
        });
      }
      const verified =
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        (value as Record<string, unknown>)["status"] === "ok" &&
        (value as Record<string, unknown>)["service"] === "codex-switcher-router";
      return report({
        outcome: verified ? "success" : "failure",
        reason: verified ? "verified" : "invalid-response",
        endpoint,
        httpStatus: response.status,
        ...(declaredResponseBytes === undefined ? {} : { declaredResponseBytes }),
        receivedResponseBytes: body.byteLength,
      });
    } catch (error) {
      return report({ outcome: "failure", reason: "request-failed", endpoint, error });
    }
  }
}

export class CodexIntegrationService {
  private readonly paths: CodexBindingPaths;
  private readonly leaseManager: ConfigurationMutationLeaseManager;
  private readonly routerVerifier: CodexRouterVerifier;
  private readonly fileSystem: CodexBindingFileSystem;
  private readonly backupRotation: CodexBackupRotationStore;
  private readonly now: () => number;
  private readonly assertNativeProfile: (() => Promise<void>) | undefined;

  public constructor(options: CodexIntegrationServiceOptions) {
    validatePaths(options.paths);
    this.paths = options.paths;
    this.leaseManager = options.leaseManager;
    this.routerVerifier = options.routerVerifier;
    this.fileSystem = { ...nodeBindingFileSystem, ...options.fileSystem };
    this.backupRotation =
      options.backupRotation ??
      new CodexBackupRotation({
        directory: options.paths.backupDirectory ?? path.dirname(options.paths.backupPath),
      });
    this.now = options.now ?? Date.now;
    this.assertNativeProfile = options.assertProfileOwnership;
  }

  public async inspect(): Promise<CodexIntegrationStatus> {
    return this.profileStatus(await this.readArtifacts());
  }

  public async verify(options: VerifyCodexOptions = {}): Promise<CodexIntegrationStatus> {
    const artifacts = await this.readArtifacts();
    const inspected = await this.profileStatus(artifacts);
    if (
      artifacts.state === null ||
      options.bearerToken === undefined ||
      (inspected.code !== "connected-router-stopped" && inspected.code !== "configuration-drift")
    ) {
      return inspected;
    }
    const healthy = await this.routerVerifier.verify(
      {
        baseUrl: options.baseUrl ?? artifacts.state.baseUrl,
        bearerToken: options.bearerToken,
      },
      options.signal,
    );
    if (inspected.code === "configuration-drift") {
      return { ...inspected, router: healthy ? "healthy" : "unreachable" };
    }
    return {
      ...inspected,
      code: healthy ? "connected-and-healthy" : "connected-router-stopped",
      router: healthy ? "healthy" : "unreachable",
    };
  }

  public async connect(options: ConnectCodexOptions): Promise<CodexIntegrationResult> {
    if (options.consent !== true) {
      throw new CodexIntegrationError("consent-required", "Explicit consent is required");
    }
    return this.runWithLease("connect", options.signal, (lease) =>
      this.connectLocked(lease, options.connection, options.signal, options.preserveProvider),
    );
  }

  public async disconnect(
    signal?: AbortSignal,
    purpose: DisconnectPurpose = "detach",
  ): Promise<CodexIntegrationResult> {
    return this.runWithLease("disconnect", signal, (lease) =>
      this.disconnectLocked(lease, signal, purpose),
    );
  }

  /** Called by the desktop only after consent and after Codex has stopped. */
  public async prepareFileCredentialStore(): Promise<() => Promise<void>> {
    return this.runWithLease("connect", undefined, async (lease) => {
      const configPath = this.paths.configPath;
      const assertSafeFile = async () => {
        const stat = await fs.lstat(configPath).catch((error: unknown) => {
          if (errorCode(error) === "ENOENT") return null;
          throw error;
        });
        if (
          stat !== null &&
          (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024)
        ) {
          throw new CodexIntegrationError("invalid-paths", "Unsafe Codex configuration file");
        }
      };
      await assertSafeFile();
      const before = await this.readArtifacts();
      this.assertArtifactsUsableForConnect(before);
      if (
        before.state !== null ||
        before.backup !== null ||
        hasCodexSwitcherBinding(before.config.content)
      ) {
        throw new CodexIntegrationError(
          "configuration-conflict",
          "File-store setup is only available before connecting",
        );
      }
      const next = planFileCredentialStore(before.config.content);
      if (next === null) {
        throw new CodexIntegrationError(
          "configuration-conflict",
          "Codex credential storage could not be changed safely",
        );
      }
      if (next === before.config.content) return () => Promise.resolve();
      const applied = { exists: true, content: next };
      const restore = async (owned: ConfigurationMutationLease) => {
        await assertSafeFile();
        const current = await this.readSnapshot(configPath);
        if (current.exists === before.config.exists && current.content === before.config.content)
          return;
        await this.assertConfigUnchanged(applied);
        await owned.assertOwned();
        if (before.config.exists)
          await this.fileSystem.writeFile(configPath, before.config.content);
        else await this.fileSystem.unlink(configPath);
      };
      await assertSafeFile();
      await this.assertConfigUnchanged(before.config);
      await lease.assertOwned();
      try {
        await this.fileSystem.writeFile(configPath, next);
        await this.assertConfigUnchanged(applied);
      } catch (error) {
        await restore(lease);
        throw error;
      }
      return () => this.runWithLease("repair", undefined, restore);
    });
  }

  /**
   * Adopt a device-only Codex profile drift without touching config or auth.
   *
   * A reboot can change the filesystem device number while the profile path
   * and inode remain the same. The binding metadata must follow that verified
   * profile before connect/disconnect can safely run. This deliberately refuses
   * path or inode changes and does not repair arbitrary/corrupt artifacts.
   */
  public async adoptUnverifiedProfile(): Promise<CodexIntegrationResult> {
    const lease = await this.leaseManager.acquire({ operation: "repair" });
    let operationFailure: unknown;
    try {
      await assertNoPendingNativeProfileRepair(path.dirname(this.paths.leasePath));
      const before = await this.readArtifacts();
      if (before.stateCorrupt || before.backupCorrupt) {
        throw new CodexIntegrationError(
          "invalid-artifact",
          "Binding state or backup is invalid; automatic profile adoption is unavailable",
        );
      }
      if (before.state === null && before.backup === null) {
        return { changed: false, status: await this.inspect() };
      }
      if (before.state === null || before.backup === null) {
        throw new CodexIntegrationError(
          "repair-required",
          "Complete binding state and backup are required for profile adoption",
        );
      }
      this.assertArtifactPaths(before.state, before.backup);
      const current = await readCodexProfileIdentity(path.dirname(this.paths.configPath));
      const saved = before.state.profileIdentity;
      if (
        saved === undefined ||
        before.backup.profileIdentity === undefined ||
        !sameCodexProfile(saved, before.backup.profileIdentity) ||
        saved.realPath !== current.realPath ||
        saved.inode !== current.inode
      ) {
        throw new CodexIntegrationError(
          "repair-required",
          "Only a device-id-only Codex profile change can be adopted",
        );
      }
      if (before.config.exists && hasCodexSwitcherBinding(before.config.content)) {
        if (!matchesManagedBinding(before.config.content, before.state)) {
          throw new CodexIntegrationError(
            "repair-required",
            "The current Codex binding does not match the saved binding state",
          );
        }
      }

      // The native-mode state is stored separately. A restart between the two
      // steps must be able to resume after verifying the already-adopted artifacts.
      if (sameCodexProfile(saved, current)) {
        return { changed: false, status: await this.inspect() };
      }

      const state: CodexBindingState = { ...before.state, profileIdentity: current };
      const backup: CodexBindingBackup = { ...before.backup, profileIdentity: current };
      const mutated: Array<keyof Pick<ArtifactSet, "stateFile" | "backupFile">> = [];
      try {
        await lease.assertOwned();
        if (
          !sameCodexProfile(
            current,
            await readCodexProfileIdentity(path.dirname(this.paths.configPath)),
          )
        ) {
          throw new CodexIntegrationError(
            "configuration-conflict",
            "Codex profile changed during adoption",
          );
        }
        mutated.push("stateFile");
        await this.fileSystem.writeFile(this.paths.statePath, serializeArtifact(state));
        mutated.push("backupFile");
        await lease.assertOwned();
        await this.fileSystem.writeFile(this.paths.backupPath, serializeArtifact(backup));
        await lease.assertOwned();
        const after = await this.readArtifacts();
        if (
          after.state === null ||
          after.backup === null ||
          after.state.profileIdentity === undefined ||
          after.backup.profileIdentity === undefined ||
          !sameCodexProfile(after.state.profileIdentity, current) ||
          !sameCodexProfile(after.backup.profileIdentity, current) ||
          after.config.content !== before.config.content
        ) {
          throw new Error("Binding profile adoption did not verify");
        }
      } catch (error) {
        await this.rollbackOrThrow(lease, before, mutated, error);
        throw error;
      }
      return { changed: true, status: await this.inspect() };
    } catch (error) {
      operationFailure = error;
      throw error;
    } finally {
      try {
        await lease.release();
      } catch (releaseError) {
        if (operationFailure === undefined) throw releaseError;
      }
    }
  }

  /** Config only: never adopt a profile, copy a backup, or read or write sign-in data. */
  public async detachUnverifiedProfile(): Promise<CodexIntegrationResult> {
    const lease = await this.leaseManager.acquire({ operation: "repair" });
    let operationFailure: unknown;
    try {
      const directory = path.dirname(this.paths.configPath);
      const beforeFile = await fs.lstat(this.paths.configPath, { bigint: true });
      if (!beforeFile.isFile()) {
        throw new CodexIntegrationError("configuration-conflict", "Not a regular Codex config");
      }
      const before = await this.readArtifacts();
      const profile = await readCodexProfileIdentity(directory);
      const next = this.emergencyDetachPlan(before, profile);
      if (next === null) {
        throw new CodexIntegrationError(
          "configuration-conflict",
          "Codex binding no longer matches",
        );
      }
      await atomicWriteFile(this.paths.configPath, next, {
        fileSystem: {
          // The existing profile directory must not be created or modified here.
          mkdir: () => Promise.resolve(undefined),
          chmod: () => Promise.resolve(),
          rename: async (source, destination) => {
            await lease.assertOwned();
            await assertNoPendingNativeProfileRepair(path.dirname(this.paths.leasePath));
            if (!sameCodexProfile(profile, await readCodexProfileIdentity(directory))) {
              throw new CodexIntegrationError("configuration-conflict", "Codex profile moved");
            }
            const currentFile = await fs.lstat(destination, { bigint: true });
            if (
              !currentFile.isFile() ||
              currentFile.ino !== beforeFile.ino ||
              currentFile.dev !== beforeFile.dev
            ) {
              throw new CodexIntegrationError(
                "configuration-conflict",
                "Codex config was replaced",
              );
            }
            await this.assertConfigUnchanged(before.config);
            await fs.rename(source, destination);
          },
        },
      });
      return { changed: true, status: await this.inspect() };
    } catch (error) {
      operationFailure = error;
      throw error;
    } finally {
      try {
        await lease.release();
      } catch (releaseError) {
        if (operationFailure === undefined) throw releaseError;
      }
    }
  }

  public async repair(options: RepairCodexOptions = {}): Promise<CodexIntegrationResult> {
    const strategy = options.strategy ?? "restore-native";
    return this.runWithLease("repair", options.signal, async (lease) => {
      if (strategy === "reconnect") {
        if (options.consent !== true || options.connection === undefined) {
          throw new CodexIntegrationError(
            "consent-required",
            "Reconnect repair requires explicit consent and a router connection",
          );
        }
        return await this.connectLocked(lease, options.connection, options.signal, true);
      }
      return await this.disconnectLocked(lease, options.signal);
    });
  }

  private async runWithLease<T>(
    operation: "connect" | "disconnect" | "repair",
    signal: AbortSignal | undefined,
    action: (lease: ConfigurationMutationLease) => Promise<T>,
  ): Promise<T> {
    const lease = await this.leaseManager.acquire({
      operation,
      ...(signal === undefined ? {} : { signal }),
    });
    let operationFailure: unknown;
    try {
      const before = await this.readArtifacts();
      // Only a new, explicitly consented connection may create a missing directory.
      if (
        operation === "connect" &&
        !before.stateFile.exists &&
        !before.backupFile.exists &&
        !before.config.exists
      ) {
        await fs.mkdir(path.dirname(this.paths.configPath), { recursive: true, mode: 0o700 });
      }
      const profile = await this.assertProfileArtifacts(before);
      const guardedLease: ConfigurationMutationLease = {
        ...lease,
        assertOwned: async () => {
          await lease.assertOwned();
          await this.assertNativeProfile?.();
          if (
            !sameCodexProfile(
              profile,
              await readCodexProfileIdentity(path.dirname(this.paths.configPath)),
            )
          ) {
            throw new CodexIntegrationError(
              "repair-required",
              "Codex profile changed during integration mutation",
            );
          }
        },
      };
      await guardedLease.assertOwned();
      const result = await action(guardedLease);
      await guardedLease.assertOwned();
      return result;
    } catch (error) {
      operationFailure = error;
      throw error;
    } finally {
      try {
        await lease.release();
      } catch (releaseError) {
        if (operationFailure === undefined) throw releaseError;
      }
    }
  }

  private async connectLocked(
    lease: ConfigurationMutationLease,
    connection: CodexRouterConnection,
    signal?: AbortSignal,
    preserveProvider?: true,
  ): Promise<CodexIntegrationResult> {
    createCodexConfigBindingPlan("", connection);
    const healthy = await this.routerVerifier.verify(connection, signal);
    if (!healthy) {
      throw new CodexIntegrationError(
        "router-unavailable",
        "The managed loopback router did not pass verification",
      );
    }
    await lease.assertOwned();
    const before = await this.readArtifacts();
    this.assertArtifactsUsableForConnect(before);

    const existingPair = before.state !== null && before.backup !== null;
    const backup: CodexBindingBackup = existingPair
      ? before.backup
      : {
          version: BACKUP_VERSION,
          profileIdentity: await readCodexProfileIdentity(path.dirname(this.paths.configPath)),
          configPath: this.paths.configPath,
          existed: before.config.exists,
          content: before.config.content,
          contentHash: hashContent(before.config.content),
          createdAt: this.now(),
        };
    // Rebind from the original owned keys, preserving later unrelated settings.
    // This also removes the diagnostic built-in base URL on return to custom binding.
    const sourceConfig = existingPair
      ? restoreCodexConfig(before.config.content, backup.content)
      : before.config.content;
    let binding = connection;
    if (
      preserveProvider === true &&
      connection.nativeProviderDiagnostic === true &&
      before.state !== null
    ) {
      if (!matchesManagedBinding(before.config.content, before.state)) {
        throw new CodexIntegrationError(
          "configuration-conflict",
          "Cannot identify the previous managed provider safely",
        );
      }
      binding = {
        ...connection,
        nativeProviderDiagnostic: standardHistoryProvider(before.config.content) === "openai",
      };
    }
    if (
      binding.nativeProviderDiagnostic === true &&
      standardHistoryProvider(sourceConfig) !== "openai"
    ) {
      throw new CodexIntegrationError(
        "configuration-conflict",
        "Seamless switching requires the standard OpenAI provider",
      );
    }
    const plan = createCodexConfigBindingPlan(sourceConfig, binding);
    const createdAt = before.state?.createdAt ?? this.now();
    const state: CodexBindingState = {
      version: STATE_VERSION,
      profileIdentity: await readCodexProfileIdentity(path.dirname(this.paths.configPath)),
      configPath: this.paths.configPath,
      backupPath: this.paths.backupPath,
      baseUrl: connection.baseUrl,
      boundConfigHash: managedBindingHash(plan.nextConfig) ?? hashContent(plan.nextConfig),
      backupContentHash: backup.contentHash,
      createdAt,
      updatedAt: this.now(),
    };

    if (
      existingPair &&
      before.state?.boundConfigHash === state.boundConfigHash &&
      before.config.content === plan.nextConfig
    ) {
      return {
        changed: false,
        status: this.connectedStatus("healthy", false),
      };
    }

    const mutated: Array<keyof Pick<ArtifactSet, "config" | "stateFile" | "backupFile">> = [];
    let archivePath: string | undefined;
    try {
      if (!existingPair) {
        archivePath = await this.backupRotation.create(backup);
        await this.backupRotation.prune();
        mutated.push("backupFile");
        await lease.assertOwned();
        await this.fileSystem.writeFile(this.paths.backupPath, serializeArtifact(backup), signal);
      }
      mutated.push("stateFile");
      await lease.assertOwned();
      await this.fileSystem.writeFile(this.paths.statePath, serializeArtifact(state), signal);

      await this.assertConfigUnchanged(before.config);
      mutated.push("config");
      await lease.assertOwned();
      await this.fileSystem.writeFile(this.paths.configPath, plan.nextConfig, signal);

      const applied = await this.readSnapshot(this.paths.configPath);
      if (!applied.exists || !matchesManagedBinding(applied.content, state)) {
        throw new Error("The applied Codex configuration did not verify");
      }
      await lease.assertOwned();
      return {
        changed: true,
        status: this.connectedStatus("healthy", true),
      };
    } catch (error) {
      let archiveCleanupFailure: unknown;
      if (archivePath !== undefined) {
        try {
          await this.fileSystem.unlink(archivePath);
        } catch (cleanupError) {
          archiveCleanupFailure = cleanupError;
        }
      }
      await this.rollbackOrThrow(lease, before, mutated, error);
      if (archiveCleanupFailure !== undefined) {
        throw new CodexIntegrationError(
          "repair-required",
          "The failed integration transaction left a backup-history artifact",
          {
            cause: new AggregateError(
              [
                error instanceof Error
                  ? error
                  : new Error("Integration transaction failed", { cause: error }),
                archiveCleanupFailure instanceof Error
                  ? archiveCleanupFailure
                  : new Error("Backup-history cleanup failed", {
                      cause: archiveCleanupFailure,
                    }),
              ],
              "Transaction and backup-history cleanup failed",
            ),
          },
        );
      }
      throw error;
    }
  }

  private async disconnectLocked(
    lease: ConfigurationMutationLease,
    signal?: AbortSignal,
    purpose: DisconnectPurpose = "detach",
  ): Promise<CodexIntegrationResult> {
    await lease.assertOwned();
    const before = await this.readArtifacts();
    if (before.stateCorrupt || before.backupCorrupt) {
      throw new CodexIntegrationError(
        "invalid-artifact",
        "Binding state or backup is corrupt; automatic repair preserved it for recovery",
      );
    }
    if (
      before.state === null &&
      before.backup === null &&
      !hasCodexSwitcherBinding(before.config.content) &&
      (purpose !== "detach" ||
        withoutNativeLegacyProvider(before.config.content) === before.config.content)
    ) {
      return { changed: false, status: this.notConnectedStatus(false) };
    }
    this.assertArtifactPaths(before.state, before.backup);

    let restoredConfig = before.config.content;
    let configShouldExist = before.config.exists;
    if (before.backup !== null) {
      if (!before.config.exists) {
        restoredConfig = before.backup.content;
        configShouldExist = before.backup.existed;
      } else if (hasCodexSwitcherBinding(before.config.content)) {
        restoredConfig = restoreCodexConfig(before.config.content, before.backup.content);
        configShouldExist = before.backup.existed || restoredConfig.length > 0;
      }
    } else if (before.config.exists && hasCodexSwitcherBinding(before.config.content)) {
      restoredConfig = recoverCodexConfigWithoutBackup(before.config.content);
      configShouldExist = true;
    }

    if (purpose === "native-mode") {
      const compatible = withNativeLegacyProvider(restoredConfig);
      if (compatible === null) {
        throw new CodexIntegrationError(
          "configuration-conflict",
          "Cannot preserve the native route for legacy chats safely",
        );
      }
      restoredConfig = compatible;
      configShouldExist = true;
    } else if (
      purpose === "rollback" &&
      before.backup !== null &&
      withoutNativeLegacyProvider(before.backup.content) !== before.backup.content
    ) {
      const compatible = withNativeLegacyProvider(restoredConfig);
      if (compatible === null) {
        throw new CodexIntegrationError(
          "configuration-conflict",
          "Cannot restore the prior native compatibility provider safely",
        );
      }
      restoredConfig = compatible;
      configShouldExist = true;
    } else if (purpose === "detach") {
      restoredConfig = withoutNativeLegacyProvider(restoredConfig);
    }

    const configChanges =
      before.config.exists !== configShouldExist || before.config.content !== restoredConfig;
    const artifactsChange = before.stateFile.exists || before.backupFile.exists;
    const mutated: Array<keyof Pick<ArtifactSet, "config" | "stateFile" | "backupFile">> = [];
    try {
      if (configChanges) {
        await this.assertConfigUnchanged(before.config);
        mutated.push("config");
        await lease.assertOwned();
        if (configShouldExist) {
          await this.fileSystem.writeFile(this.paths.configPath, restoredConfig, signal);
        } else {
          await this.fileSystem.unlink(this.paths.configPath, signal);
        }
      }
      if (before.stateFile.exists) {
        mutated.push("stateFile");
        await lease.assertOwned();
        await this.fileSystem.unlink(this.paths.statePath, signal);
      }
      if (before.backupFile.exists) {
        mutated.push("backupFile");
        await lease.assertOwned();
        await this.fileSystem.unlink(this.paths.backupPath, signal);
      }
      await lease.assertOwned();
      const after = await this.readArtifacts();
      if (hasCodexSwitcherBinding(after.config.content) || after.stateFile.exists) {
        throw new Error("Codex disconnect did not verify");
      }
      return {
        changed: configChanges || artifactsChange,
        status: this.notConnectedStatus(configChanges, configShouldExist),
      };
    } catch (error) {
      await this.rollbackOrThrow(lease, before, mutated, error);
      throw error;
    }
  }

  private async profileStatus(artifacts: ArtifactSet): Promise<CodexIntegrationStatus> {
    const status = this.statusFromArtifacts(artifacts, "not-checked");
    const target = standardHistoryProvider(artifacts.config.content);
    const verifiedStatus =
      target !== undefined &&
      (status.code === "not-connected" || status.code === "connected-router-stopped")
        ? { ...status, chatHistoryTarget: target }
        : status;
    if (artifacts.state === null && artifacts.backup === null) return verifiedStatus;
    try {
      await this.assertProfileArtifacts(artifacts);
      return verifiedStatus;
    } catch {
      let emergencyDetachAvailable = false;
      try {
        await assertNoPendingNativeProfileRepair(path.dirname(this.paths.leasePath));
        const profile = await readCodexProfileIdentity(path.dirname(this.paths.configPath));
        emergencyDetachAvailable =
          this.emergencyDetachPlan(artifacts, profile) !== null &&
          (await fs.lstat(this.paths.configPath)).isFile();
      } catch {
        // Unsafe or unreadable configuration is not eligible for an emergency write.
      }
      return {
        ...status,
        code: "repair-required",
        router: "not-checked",
        ...(emergencyDetachAvailable ? { emergencyDetachAvailable: true } : {}),
      };
    }
  }

  private emergencyDetachPlan(
    { config, state, backup }: ArtifactSet,
    profile: CodexProfileIdentity,
  ): string | null {
    const saved = state?.profileIdentity;
    if (
      !config.exists ||
      state === null ||
      backup === null ||
      saved === undefined ||
      backup.profileIdentity === undefined ||
      !sameCodexProfile(saved, backup.profileIdentity) ||
      saved.realPath !== profile.realPath ||
      saved.inode !== profile.inode ||
      saved.device === profile.device
    )
      return null;
    this.assertArtifactPaths(state, backup);
    return managedBindingHash(config.content) === state.boundConfigHash
      ? planEmergencyCodexDetach(config.content, state.baseUrl)
      : null;
  }

  private async assertProfileArtifacts(artifacts: ArtifactSet): Promise<CodexProfileIdentity> {
    await this.assertNativeProfile?.();
    let current: CodexProfileIdentity;
    try {
      current = await readCodexProfileIdentity(path.dirname(this.paths.configPath));
    } catch {
      throw new CodexIntegrationError("repair-required", "Codex profile identity is unavailable");
    }
    for (const item of [artifacts.state, artifacts.backup]) {
      if (
        item !== null &&
        (item.profileIdentity === undefined || !sameCodexProfile(item.profileIdentity, current))
      ) {
        throw new CodexIntegrationError(
          "repair-required",
          "Binding belongs to an unverified or replaced Codex profile",
        );
      }
    }
    return current;
  }

  private assertArtifactsUsableForConnect(artifacts: ArtifactSet): void {
    if (artifacts.stateCorrupt || artifacts.backupCorrupt) {
      throw new CodexIntegrationError(
        "invalid-artifact",
        "Existing binding state or backup is corrupt; repair is required before connect",
      );
    }
    if ((artifacts.state === null) !== (artifacts.backup === null)) {
      throw new CodexIntegrationError(
        "repair-required",
        "Incomplete binding state must be repaired before connect",
      );
    }
    this.assertArtifactPaths(artifacts.state, artifacts.backup);
    if (artifacts.state === null && hasCodexSwitcherBinding(artifacts.config.content)) {
      throw new CodexIntegrationError(
        "repair-required",
        "An unmanaged Codex Switcher binding must be repaired before connect",
      );
    }
  }

  private assertArtifactPaths(
    state: CodexBindingState | null,
    backup: CodexBindingBackup | null,
  ): void {
    if (
      (state !== null &&
        (state.configPath !== this.paths.configPath ||
          state.backupPath !== this.paths.backupPath)) ||
      (backup !== null && backup.configPath !== this.paths.configPath) ||
      (state !== null && backup !== null && state.backupContentHash !== backup.contentHash)
    ) {
      throw new CodexIntegrationError(
        "invalid-artifact",
        "Binding artifacts do not match the configured integration paths",
      );
    }
  }

  private async assertConfigUnchanged(expected: FileSnapshot): Promise<void> {
    const current = await this.readSnapshot(this.paths.configPath);
    if (current.exists !== expected.exists || current.content !== expected.content) {
      throw new CodexIntegrationError(
        "configuration-conflict",
        "Codex configuration changed during the transaction",
      );
    }
  }

  private async rollbackOrThrow(
    lease: ConfigurationMutationLease,
    before: ArtifactSet,
    mutated: readonly (keyof Pick<ArtifactSet, "config" | "stateFile" | "backupFile">)[],
    originalError: unknown,
  ): Promise<void> {
    const unique = [...new Set(mutated)].reverse();
    const failures: Error[] = [];
    for (const key of unique) {
      try {
        await lease.assertOwned();
        const target =
          key === "config"
            ? this.paths.configPath
            : key === "stateFile"
              ? this.paths.statePath
              : this.paths.backupPath;
        await this.restoreSnapshot(target, before[key]);
      } catch (error) {
        failures.push(
          error instanceof Error ? error : new Error("Rollback failed", { cause: error }),
        );
        break;
      }
    }
    if (failures.length > 0) {
      throw new CodexIntegrationError(
        "repair-required",
        "The integration transaction failed and could not restore its exact previous state",
        {
          cause: new AggregateError(
            [
              originalError instanceof Error
                ? originalError
                : new Error("Integration transaction failed", { cause: originalError }),
              ...failures,
            ],
            "Transaction and rollback failed",
          ),
        },
      );
    }
  }

  private async restoreSnapshot(
    target: string,
    snapshot: FileSnapshot,
    signal?: AbortSignal,
  ): Promise<void> {
    if (snapshot.exists) await this.fileSystem.writeFile(target, snapshot.content, signal);
    else await this.fileSystem.unlink(target, signal);
  }

  private async readArtifacts(): Promise<ArtifactSet> {
    const [config, stateFile, backupFile] = await Promise.all([
      this.readSnapshot(this.paths.configPath),
      this.readSnapshot(this.paths.statePath),
      this.readSnapshot(this.paths.backupPath),
    ]);
    const state = stateFile.exists ? parseCodexBindingState(stateFile.content) : null;
    const backup = backupFile.exists ? parseCodexBindingBackup(backupFile.content) : null;
    return {
      config,
      stateFile,
      backupFile,
      state,
      backup,
      stateCorrupt: stateFile.exists && state === null,
      backupCorrupt: backupFile.exists && backup === null,
    };
  }

  private async readSnapshot(target: string): Promise<FileSnapshot> {
    try {
      return { exists: true, content: await this.fileSystem.readFile(target, "utf8") };
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { exists: false, content: "" };
      throw error;
    }
  }

  private statusFromArtifacts(
    artifacts: ArtifactSet,
    router: CodexRouterHealth,
  ): CodexIntegrationStatus {
    const bound = hasCodexSwitcherBinding(artifacts.config.content);
    if (artifacts.stateCorrupt || artifacts.backupCorrupt) {
      return this.status("repair-required", false, artifacts.config.exists, bound, router, false);
    }
    if (artifacts.state === null && artifacts.backup === null) {
      return bound
        ? this.status("bound-but-unmanaged", false, artifacts.config.exists, true, router, false)
        : this.notConnectedStatus(false, artifacts.config.exists);
    }
    if (artifacts.state === null || artifacts.backup === null) {
      return this.status("repair-required", false, artifacts.config.exists, bound, router, false);
    }
    try {
      this.assertArtifactPaths(artifacts.state, artifacts.backup);
    } catch {
      return this.status("repair-required", false, artifacts.config.exists, bound, router, false);
    }
    if (
      !artifacts.config.exists ||
      !bound ||
      !matchesManagedBinding(artifacts.config.content, artifacts.state)
    ) {
      return this.status(
        "configuration-drift",
        true,
        artifacts.config.exists,
        bound,
        router,
        false,
      );
    }
    return this.status("connected-router-stopped", true, true, true, router, false);
  }

  private connectedStatus(
    router: Extract<CodexRouterHealth, "healthy" | "unreachable">,
    restartRequired: boolean,
  ): CodexIntegrationStatus {
    return this.status(
      router === "healthy" ? "connected-and-healthy" : "connected-router-stopped",
      true,
      true,
      true,
      router,
      restartRequired,
    );
  }

  private notConnectedStatus(
    restartRequired: boolean,
    configExists = true,
  ): CodexIntegrationStatus {
    return this.status("not-connected", false, configExists, false, "not-checked", restartRequired);
  }

  private status(
    code: CodexIntegrationStatusCode,
    managed: boolean,
    configExists: boolean,
    bound: boolean,
    router: CodexRouterHealth,
    restartRequired: boolean,
  ): CodexIntegrationStatus {
    return {
      code,
      managed,
      configExists,
      bound,
      router,
      restartRequired,
      paths: this.paths,
    };
  }
}
