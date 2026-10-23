import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";

import { ensurePrivateDirectory, withFileOperationRetry } from "@codex-switcher/platform-node";

import { assertNoPendingNativeProfileRepair } from "./native-profile-repair-guard.js";

const LEASE_SCHEMA_VERSION = 1;
const LEASE_KIND = "codex-configuration-mutation";
const DEFAULT_LEASE_TTL_MS = 30_000;
const DEFAULT_WAIT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 100;

export type ConfigurationMutation =
  | "connect"
  | "disconnect"
  | "repair"
  | "native-profile-repair"
  | "session-retag"
  | "session-restore"
  | "storage-cleanup"
  | "storage-restore"
  | "storage-backup-delete";
export type ConfigurationMutationOwner = "desktop" | "codex-routerctl";

export interface ConfigurationMutationLeaseMetadata {
  readonly schemaVersion: 1;
  readonly kind: "codex-configuration-mutation";
  readonly leaseId: string;
  readonly ownerInstanceId: string;
  readonly owner: ConfigurationMutationOwner;
  readonly operation: ConfigurationMutation;
  readonly pid: number;
  readonly processStartedAt: number;
  readonly acquiredAt: number;
  readonly expiresAt: number;
}

export interface ConfigurationMutationLease {
  readonly metadata: ConfigurationMutationLeaseMetadata;
  assertOwned(): Promise<void>;
  release(): Promise<void>;
}

export type ConfigurationMutationLeaseErrorCode =
  "aborted" | "invalid-options" | "io-error" | "lease-lost" | "timeout";

export class ConfigurationMutationLeaseError extends Error {
  public constructor(
    public readonly code: ConfigurationMutationLeaseErrorCode,
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = "ConfigurationMutationLeaseError";
  }
}

interface LeaseFileHandle {
  readFile(options: { encoding: "utf8" }): Promise<string>;
  writeFile(data: string, options: { encoding: "utf8" }): Promise<void>;
  write(
    buffer: string,
    position?: number,
    encoding?: BufferEncoding,
  ): Promise<{ bytesWritten: number }>;
  truncate(length?: number): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

interface LeasePathStat {
  readonly mtimeMs: number;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

export interface ConfigurationMutationLeaseFileSystem {
  open(target: string, flags: string, mode?: number): Promise<LeaseFileHandle>;
  readFile(target: string, encoding: "utf8"): Promise<string>;
  rename(source: string, destination: string): Promise<void>;
  unlink(target: string): Promise<void>;
  stat(target: string): Promise<LeasePathStat>;
  lstat(target: string): Promise<LeasePathStat>;
}

export interface ConfigurationMutationLeaseRuntime {
  readonly now: () => number;
  readonly randomId: () => string;
  readonly pid: number;
  readonly processStartedAt: number;
  readonly sleep: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  readonly setInterval: (
    callback: () => void,
    intervalMs: number,
  ) => ReturnType<typeof setInterval>;
  readonly clearInterval: (timer: ReturnType<typeof setInterval>) => void;
}

export interface ConfigurationMutationLeaseManagerOptions {
  readonly leasePath: string;
  readonly owner: ConfigurationMutationOwner;
  readonly ownerInstanceId?: string;
  readonly leaseTtlMs?: number;
  readonly waitTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly fileSystem?: Partial<ConfigurationMutationLeaseFileSystem>;
  readonly runtime?: Partial<ConfigurationMutationLeaseRuntime>;
}

export interface AcquireConfigurationMutationLeaseOptions {
  readonly operation: ConfigurationMutation;
  readonly signal?: AbortSignal;
}

const nodeFileSystem: ConfigurationMutationLeaseFileSystem = {
  open: fs.open,
  readFile: fs.readFile,
  rename: fs.rename,
  unlink: fs.unlink,
  stat: fs.stat,
  lstat: fs.lstat,
};

function abortableSleep(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) {
    return Promise.reject(
      new ConfigurationMutationLeaseError("aborted", "Configuration mutation was aborted"),
    );
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    const onAbort = () => {
      cleanup();
      reject(new ConfigurationMutationLeaseError("aborted", "Configuration mutation was aborted"));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const nodeRuntime: ConfigurationMutationLeaseRuntime = {
  now: Date.now,
  randomId: randomUUID,
  pid: process.pid,
  processStartedAt: Math.max(0, Math.floor(Date.now() - process.uptime() * 1_000)),
  sleep: abortableSleep,
  setInterval,
  clearInterval,
};

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function assertPositiveDuration(name: string, value: number, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new ConfigurationMutationLeaseError(
      "invalid-options",
      `${name} must be a safe integer greater than or equal to ${String(minimum)}`,
    );
  }
}

function parseFiniteInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseMetadata(raw: string): ConfigurationMutationLeaseMetadata | null {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const leaseId = typeof record["leaseId"] === "string" ? record["leaseId"] : "";
  const ownerInstanceId =
    typeof record["ownerInstanceId"] === "string" ? record["ownerInstanceId"] : "";
  const owner = record["owner"];
  const operation = record["operation"];
  const pid = parseFiniteInteger(record["pid"]);
  const processStartedAt = parseFiniteInteger(record["processStartedAt"]);
  const acquiredAt = parseFiniteInteger(record["acquiredAt"]);
  const expiresAt = parseFiniteInteger(record["expiresAt"]);
  if (
    record["schemaVersion"] !== LEASE_SCHEMA_VERSION ||
    record["kind"] !== LEASE_KIND ||
    leaseId.length < 8 ||
    ownerInstanceId.length < 8 ||
    (owner !== "desktop" && owner !== "codex-routerctl") ||
    (operation !== "connect" &&
      operation !== "disconnect" &&
      operation !== "repair" &&
      operation !== "native-profile-repair" &&
      operation !== "session-retag" &&
      operation !== "session-restore" &&
      operation !== "storage-cleanup" &&
      operation !== "storage-restore" &&
      operation !== "storage-backup-delete") ||
    pid === null ||
    pid < 1 ||
    processStartedAt === null ||
    acquiredAt === null ||
    expiresAt === null ||
    expiresAt < acquiredAt
  ) {
    return null;
  }
  return {
    schemaVersion: LEASE_SCHEMA_VERSION,
    kind: LEASE_KIND,
    leaseId,
    ownerInstanceId,
    owner,
    operation,
    pid,
    processStartedAt,
    acquiredAt,
    expiresAt,
  };
}

function serializeMetadata(metadata: ConfigurationMutationLeaseMetadata): string {
  return `${JSON.stringify(metadata)}\n`;
}

async function closeBestEffort(handle: LeaseFileHandle | undefined): Promise<void> {
  await handle?.close().catch(() => undefined);
}

export class ConfigurationMutationLeaseManager {
  private readonly leasePath: string;
  private readonly owner: ConfigurationMutationOwner;
  private readonly ownerInstanceId: string;
  private readonly leaseTtlMs: number;
  private readonly waitTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly fileSystem: ConfigurationMutationLeaseFileSystem;
  private readonly runtime: ConfigurationMutationLeaseRuntime;

  public constructor(options: ConfigurationMutationLeaseManagerOptions) {
    this.leasePath = options.leasePath;
    this.owner = options.owner;
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    this.waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.fileSystem = { ...nodeFileSystem, ...options.fileSystem };
    this.runtime = { ...nodeRuntime, ...options.runtime };
    this.ownerInstanceId = options.ownerInstanceId ?? this.runtime.randomId();

    assertPositiveDuration("leaseTtlMs", this.leaseTtlMs, 100);
    assertPositiveDuration("waitTimeoutMs", this.waitTimeoutMs, 0);
    assertPositiveDuration("pollIntervalMs", this.pollIntervalMs, 5);
    if (this.pollIntervalMs >= this.leaseTtlMs) {
      throw new ConfigurationMutationLeaseError(
        "invalid-options",
        "pollIntervalMs must be smaller than leaseTtlMs",
      );
    }
    if (!path.isAbsolute(this.leasePath) || path.parse(this.leasePath).root === this.leasePath) {
      throw new ConfigurationMutationLeaseError(
        "invalid-options",
        "leasePath must be an absolute file path",
      );
    }
    if (this.ownerInstanceId.length < 8) {
      throw new ConfigurationMutationLeaseError(
        "invalid-options",
        "ownerInstanceId must contain at least eight characters",
      );
    }
  }

  public async acquire(
    options: AcquireConfigurationMutationLeaseOptions,
  ): Promise<ConfigurationMutationLease> {
    if (isAborted(options.signal)) {
      throw new ConfigurationMutationLeaseError("aborted", "Configuration mutation was aborted");
    }
    if (options.operation !== "native-profile-repair") {
      await assertNoPendingNativeProfileRepair(path.dirname(this.leasePath), (target) =>
        this.fileSystem.lstat(target),
      );
    }
    try {
      await ensurePrivateDirectory(path.dirname(this.leasePath), {
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (error) {
      if (isAborted(options.signal)) {
        throw new ConfigurationMutationLeaseError("aborted", "Configuration mutation was aborted", {
          cause: error,
        });
      }
      throw this.asLeaseError(error, "Unable to prepare the configuration lease directory");
    }

    const deadline = this.runtime.now() + this.waitTimeoutMs;
    while (true) {
      if (options.operation !== "native-profile-repair") {
        await assertNoPendingNativeProfileRepair(path.dirname(this.leasePath), (target) =>
          this.fileSystem.lstat(target),
        );
      }
      const acquired = await this.tryCreate(options.operation);
      if (acquired !== null) {
        try {
          if (options.operation !== "native-profile-repair") {
            await assertNoPendingNativeProfileRepair(path.dirname(this.leasePath), (target) =>
              this.fileSystem.lstat(target),
            );
          }
          return acquired;
        } catch (error) {
          await acquired.release();
          throw error;
        }
      }

      await this.recoverIfStale();
      if (this.runtime.now() >= deadline) {
        throw new ConfigurationMutationLeaseError(
          "timeout",
          "Timed out waiting for another configuration mutation to finish",
        );
      }
      await this.runtime.sleep(
        Math.min(this.pollIntervalMs, Math.max(0, deadline - this.runtime.now())),
        options.signal,
      );
    }
  }

  private async tryCreate(
    operation: ConfigurationMutation,
  ): Promise<ConfigurationMutationLease | null> {
    let handle: LeaseFileHandle | undefined;
    const now = this.runtime.now();
    const metadata: ConfigurationMutationLeaseMetadata = {
      schemaVersion: LEASE_SCHEMA_VERSION,
      kind: LEASE_KIND,
      leaseId: this.runtime.randomId(),
      ownerInstanceId: this.ownerInstanceId,
      owner: this.owner,
      operation,
      pid: this.runtime.pid,
      processStartedAt: this.runtime.processStartedAt,
      acquiredAt: now,
      expiresAt: now + this.leaseTtlMs,
    };
    try {
      handle = await this.fileSystem.open(this.leasePath, "wx", 0o600);
      await handle.writeFile(serializeMetadata(metadata), { encoding: "utf8" });
      await handle.sync();
      await handle.close();
      handle = undefined;
      return this.createOwnedLease(metadata);
    } catch (error) {
      await closeBestEffort(handle);
      if (errorCode(error) === "EEXIST") return null;
      if (handle !== undefined)
        await this.removeOnlyIfOwned(metadata.leaseId).catch(() => undefined);
      throw this.asLeaseError(error, "Unable to acquire the configuration mutation lease");
    }
  }

  private createOwnedLease(
    initialMetadata: ConfigurationMutationLeaseMetadata,
  ): ConfigurationMutationLease {
    let metadata = initialMetadata;
    let released = false;
    let renewalFailure: unknown;
    let renewalOperation: Promise<void> | null = null;
    const renewalIntervalMs = Math.max(25, Math.floor(this.leaseTtlMs / 3));
    const timer = this.runtime.setInterval(() => {
      if (released || renewalOperation !== null || renewalFailure !== undefined) return;
      const operation = this.renew(metadata)
        .then((renewed) => {
          metadata = renewed;
        })
        .catch((error: unknown) => {
          renewalFailure = error;
        });
      renewalOperation = operation;
      void operation.finally(() => {
        if (renewalOperation === operation) renewalOperation = null;
      });
    }, renewalIntervalMs);
    timer.unref?.();

    const assertOwned = async (): Promise<void> => {
      if (released) {
        throw new ConfigurationMutationLeaseError("lease-lost", "Configuration lease is released");
      }
      await renewalOperation;
      if (renewalFailure !== undefined) {
        throw this.asLeaseError(renewalFailure, "Configuration lease renewal failed", "lease-lost");
      }
      const current = await this.readMetadata(this.leasePath);
      if (current?.leaseId !== metadata.leaseId) {
        throw new ConfigurationMutationLeaseError(
          "lease-lost",
          "Configuration lease ownership changed",
        );
      }
    };

    return {
      get metadata() {
        return metadata;
      },
      assertOwned,
      release: async () => {
        if (released) return;
        released = true;
        this.runtime.clearInterval(timer);
        await renewalOperation;
        if (renewalFailure !== undefined) {
          throw this.asLeaseError(
            renewalFailure,
            "Configuration lease renewal failed",
            "lease-lost",
          );
        }
        await this.removeOnlyIfOwned(metadata.leaseId);
      },
    };
  }

  private async renew(
    current: ConfigurationMutationLeaseMetadata,
  ): Promise<ConfigurationMutationLeaseMetadata> {
    let handle: LeaseFileHandle | undefined;
    try {
      handle = await this.fileSystem.open(this.leasePath, "r+");
      const raw = await handle.readFile({ encoding: "utf8" });
      const onDisk = parseMetadata(raw);
      if (onDisk?.leaseId !== current.leaseId) {
        throw new ConfigurationMutationLeaseError(
          "lease-lost",
          "Configuration lease ownership changed during renewal",
        );
      }
      const renewed: ConfigurationMutationLeaseMetadata = {
        ...current,
        expiresAt: this.runtime.now() + this.leaseTtlMs,
      };
      await handle.truncate(0);
      await handle.write(serializeMetadata(renewed), 0, "utf8");
      await handle.sync();
      return renewed;
    } catch (error) {
      throw this.asLeaseError(error, "Unable to renew the configuration lease", "lease-lost");
    } finally {
      await closeBestEffort(handle);
    }
  }

  private async recoverIfStale(): Promise<void> {
    let raw: string;
    try {
      raw = await this.fileSystem.readFile(this.leasePath, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      throw this.asLeaseError(error, "Unable to inspect the configuration mutation lease");
    }
    const metadata = parseMetadata(raw);
    if (metadata !== null) {
      if (metadata.expiresAt > this.runtime.now()) return;
      await this.quarantineAndRemove(metadata.leaseId, raw);
      return;
    }

    let stat: LeasePathStat;
    try {
      stat = await this.fileSystem.stat(this.leasePath);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      throw this.asLeaseError(error, "Unable to inspect an invalid configuration lease");
    }
    if (
      stat.isDirectory() ||
      stat.isSymbolicLink() ||
      this.runtime.now() - stat.mtimeMs < this.leaseTtlMs
    ) {
      return;
    }
    await this.quarantineAndRemove(null, raw);
  }

  private async removeOnlyIfOwned(leaseId: string): Promise<void> {
    let raw: string;
    try {
      raw = await this.fileSystem.readFile(this.leasePath, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      throw this.asLeaseError(error, "Unable to inspect the configuration lease before release");
    }
    if (parseMetadata(raw)?.leaseId !== leaseId) {
      throw new ConfigurationMutationLeaseError(
        "lease-lost",
        "Refusing to release a configuration lease owned by another process",
      );
    }
    await this.quarantineAndRemove(leaseId, raw);
  }

  private async quarantineAndRemove(
    expectedLeaseId: string | null,
    expectedRaw: string,
  ): Promise<void> {
    const quarantinePath = `${this.leasePath}.quarantine-${this.runtime.randomId()}`;
    try {
      await withFileOperationRetry(() => this.fileSystem.rename(this.leasePath, quarantinePath));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      throw this.asLeaseError(error, "Unable to quarantine a stale configuration lease");
    }

    let quarantinedRaw: string;
    try {
      quarantinedRaw = await this.fileSystem.readFile(quarantinePath, "utf8");
      const quarantined = parseMetadata(quarantinedRaw);
      const identityMatches =
        expectedLeaseId === null
          ? quarantinedRaw === expectedRaw
          : quarantined?.leaseId === expectedLeaseId;
      if (!identityMatches) {
        await this.restoreQuarantine(quarantinePath);
        throw new ConfigurationMutationLeaseError(
          "lease-lost",
          "Configuration lease identity changed during recovery",
        );
      }
      await withFileOperationRetry(() => this.fileSystem.unlink(quarantinePath));
    } catch (error) {
      if (error instanceof ConfigurationMutationLeaseError) throw error;
      await this.restoreQuarantine(quarantinePath).catch(() => undefined);
      throw this.asLeaseError(error, "Unable to remove a quarantined configuration lease");
    }
  }

  private async restoreQuarantine(quarantinePath: string): Promise<void> {
    try {
      await this.fileSystem.rename(quarantinePath, this.leasePath);
    } catch (error) {
      throw this.asLeaseError(error, "Unable to restore a configuration lease after a race");
    }
  }

  private async readMetadata(target: string): Promise<ConfigurationMutationLeaseMetadata | null> {
    try {
      return parseMetadata(await this.fileSystem.readFile(target, "utf8"));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw this.asLeaseError(error, "Unable to read the configuration mutation lease");
    }
  }

  private asLeaseError(
    error: unknown,
    message: string,
    code: ConfigurationMutationLeaseErrorCode = "io-error",
  ): ConfigurationMutationLeaseError {
    if (error instanceof ConfigurationMutationLeaseError) return error;
    return new ConfigurationMutationLeaseError(code, message, { cause: error });
  }
}
