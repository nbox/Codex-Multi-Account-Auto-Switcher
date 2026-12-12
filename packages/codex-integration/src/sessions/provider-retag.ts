import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";

import { createAsyncMutex, type AsyncMutex } from "@codex-switcher/core";
import {
  atomicWriteFile,
  ensurePrivateDirectory,
  withFileOperationRetry,
} from "@codex-switcher/platform-node";

import type { ConfigurationMutationLeaseManager } from "../binding/mutation-lease.js";
import { CODEX_SWITCHER_PROVIDER_ID } from "../config/toml-binding.js";

const MANIFEST_SCHEMA_VERSION = 1;
const MANIFEST_KIND = "codex-switcher-session-retag-backup";
const JOURNAL_KIND = "codex-switcher-session-retag-transaction";
const MAX_JSONL_FILES = 50_000;
const MAX_JSONL_RECORD_BYTES = 64 * 1024 * 1024;
const JSONL_READ_CHUNK_BYTES = 1024 * 1024;
const JSONL_WRITE_BATCH_BYTES = 1024 * 1024;
const MAX_SESSION_DIRECTORIES = 20_000;
const MAX_SQLITE_DATABASES = 32;
const MIN_FREE_STORAGE_RESERVE_BYTES = 512 * 1024 * 1024;
const BACKUP_ID_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DEFAULT_STATUS_CACHE_TTL_MS = 30_000;
const MAX_STATUS_CACHE_TTL_MS = 5 * 60_000;
const SQLITE_SIDECAR_SUFFIXES = ["-wal", "-shm"] as const;
const SESSION_PROVIDERS = ["openai", CODEX_SWITCHER_PROVIDER_ID] as const;
const MODEL_PROVIDER_FIELD = Buffer.from('"model_provider"');
const THREAD_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export type CodexSessionProvider = "openai" | typeof CODEX_SWITCHER_PROVIDER_ID;
export type CodexSessionRetagErrorCode =
  | "confirmation-required"
  | "codex-running"
  | "invalid-path"
  | "scan-limit-exceeded"
  | "file-too-large"
  | "sqlite-unavailable"
  | "repair-required"
  | "invalid-backup"
  | "operation-failed";

export type CodexSessionRetagStage =
  | "preflight"
  | "scan"
  | "backup"
  | "journal"
  | "write-jsonl"
  | "write-sqlite"
  | "verify"
  | "rollback"
  | "restore"
  | "assess"
  | "adopt";

export type CodexSessionRetagFailureCause =
  | "confirmation-required"
  | "codex-running"
  | "cancelled"
  | "lease-failed"
  | "invalid-path"
  | "invalid-journal"
  | "invalid-backup"
  | "concurrent-change"
  | "sqlite-unavailable"
  | "sqlite-integrity-failed"
  | "verification-failed"
  | "rollback-verification-failed"
  | "insufficient-storage"
  | "filesystem-failed"
  | "unknown";

export interface CodexSessionProviderCount {
  readonly provider: CodexSessionProvider;
  readonly count: number;
}

export interface CodexSessionRetagPreview {
  readonly requiredFreeBytes?: number;
  readonly sourceProvider: CodexSessionProvider;
  readonly targetProvider: CodexSessionProvider;
  readonly jsonlFilesScanned: number;
  readonly jsonlFilesMatched: number;
  readonly jsonlRecordsMatched: number;
  readonly sqliteDatabasesScanned: number;
  readonly sqliteDatabasesMatched: number;
  readonly sqliteRowsMatched: number;
  readonly methods: readonly ("jsonl" | "sqlite")[];
}

export interface CodexSessionRetagStatus {
  readonly forward: CodexSessionRetagPreview;
  readonly reverse: CodexSessionRetagPreview;
  readonly repairRequired: boolean;
  readonly backupAvailable: boolean;
  readonly failureCause?: CodexSessionRetagFailureCause | null;
}

function emptyRetagPreview(
  sourceProvider: CodexSessionProvider,
  targetProvider: CodexSessionProvider,
): CodexSessionRetagPreview {
  return {
    sourceProvider,
    targetProvider,
    jsonlFilesScanned: 0,
    jsonlFilesMatched: 0,
    jsonlRecordsMatched: 0,
    sqliteDatabasesScanned: 0,
    sqliteDatabasesMatched: 0,
    sqliteRowsMatched: 0,
    methods: [],
  };
}

export interface CodexSessionRecoveryAssessment {
  readonly repairRequired: boolean;
  readonly journalState: "absent" | "invalid" | TransactionJournal["stage"];
  readonly failureStage: CodexSessionRetagStage | null;
  readonly failureCause: CodexSessionRetagFailureCause | null;
  readonly backupState: "unavailable" | "invalid" | "valid";
  readonly sourceProvider: CodexSessionProvider | null;
  readonly targetProvider: CodexSessionProvider | null;
  readonly sourceRecords: number;
  readonly targetRecords: number;
  readonly sqliteIntegrity: "not-checked" | "ok" | "failed";
  readonly currentState: "unavailable" | "source-consistent" | "target-consistent" | "mixed";
  readonly filesChangedSinceBackup: number | null;
  readonly adoptable: boolean;
}

export interface CodexSessionAdoptResult {
  readonly adopted: boolean;
  readonly backupRetained: boolean;
}

export interface CodexSessionRetagResult extends CodexSessionRetagPreview {
  readonly changed: boolean;
  readonly jsonlFilesUpdated: number;
  readonly sqliteRowsUpdated: number;
  readonly backupId: string | null;
}

export interface CodexSessionRetagMutationOptions {
  readonly confirmed: true;
  readonly codexClosed: true;
  readonly keepBackup?: true;
  readonly signal?: AbortSignal;
  readonly threadId?: string;
}

type RestoreOptions = CodexSessionRetagMutationOptions & {
  readonly requireActiveTransaction?: true;
};

export interface CodexSessionSqliteAdapter {
  findThreadRollout?(databasePath: string, threadId: string): Promise<string | null>;
  countProviderRows(
    databasePath: string,
    provider: CodexSessionProvider,
    threadId?: string,
  ): Promise<number>;
  updateProviderRows(
    databasePath: string,
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
    threadId?: string,
  ): Promise<number>;
  integrityCheck(databasePath: string): Promise<boolean>;
}

export interface CodexSessionRetagServiceOptions {
  readonly codexHome: string;
  readonly platform?: NodeJS.Platform;
  readonly leaseManager: Pick<ConfigurationMutationLeaseManager, "acquire">;
  readonly sqlite?: CodexSessionSqliteAdapter;
  readonly now?: () => Date;
  readonly randomId?: () => string;
  readonly statusCacheTtlMs?: number;
  readonly availableStorageBytes?: (target: string) => Promise<number>;
  readonly retryFileOperation?: <T>(operation: () => Promise<T>) => Promise<T>;
}

interface JsonlScan {
  readonly path: string;
  readonly relativePath: string;
  readonly matchedRecords: number;
  readonly sha256: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly dev: number;
  readonly ino: number;
  readonly mode: number;
}

interface SqliteScan {
  readonly path: string;
  readonly relativePath: string;
  readonly matchedRows: number;
}

interface ScanResult {
  readonly preview: CodexSessionRetagPreview;
  readonly jsonl: readonly JsonlScan[];
  readonly sqlite: readonly SqliteScan[];
}

interface JsonlInventoryEntry {
  readonly path: string;
  readonly relativePath: string;
  readonly sha256: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly dev: number;
  readonly ino: number;
  readonly mode: number;
  readonly matchedRecords: Readonly<Record<CodexSessionProvider, number>>;
}

interface SqliteInventoryEntry {
  readonly path: string;
  readonly relativePath: string;
  readonly matchedRows: Readonly<Record<CodexSessionProvider, number>>;
}

interface SessionInventory {
  readonly jsonl: readonly JsonlInventoryEntry[];
  readonly sqlite: readonly SqliteInventoryEntry[];
  readonly fingerprint: string;
}

interface BackupEntry {
  readonly relativePath: string;
  readonly backupRelativePath: string | null;
  readonly existed: boolean;
  readonly sha256: string | null;
  readonly mode: number | null;
}

interface BackupManifest {
  readonly schemaVersion: 1;
  readonly kind: typeof MANIFEST_KIND;
  readonly backupId: string;
  readonly createdAt: string;
  readonly sourceProvider: CodexSessionProvider;
  readonly targetProvider: CodexSessionProvider;
  readonly state: "prepared" | "complete" | "rolled-back";
  readonly temporary?: true;
  readonly entries: readonly BackupEntry[];
}

interface TransactionJournal {
  readonly schemaVersion: 1;
  readonly kind: typeof JOURNAL_KIND;
  readonly backupId: string;
  readonly sourceProvider: CodexSessionProvider;
  readonly targetProvider: CodexSessionProvider;
  readonly stage: "prepared" | "writing" | "verifying" | "rollback-required";
  readonly failureStage?: CodexSessionRetagStage;
  readonly failureCause?: CodexSessionRetagFailureCause;
  readonly threadId?: string;
}

interface SqliteDatabase {
  prepare(source: string): {
    get(...parameters: readonly unknown[]): unknown;
    run(...parameters: readonly unknown[]): { readonly changes: number | bigint };
  };
  exec(source: string): void;
  close(): void;
}

export class CodexSessionRetagError extends Error {
  public constructor(
    public readonly code: CodexSessionRetagErrorCode,
    message: string,
    options: ErrorOptions & {
      readonly stage?: CodexSessionRetagStage;
      readonly causeCode?: CodexSessionRetagFailureCause;
    } = {},
  ) {
    super(message, options);
    this.name = "CodexSessionRetagError";
    this.stage = options.stage ?? "preflight";
    this.causeCode = options.causeCode ?? defaultFailureCause(code);
  }

  public readonly stage: CodexSessionRetagStage;
  public readonly causeCode: CodexSessionRetagFailureCause;
}

function defaultFailureCause(code: CodexSessionRetagErrorCode): CodexSessionRetagFailureCause {
  if (code === "confirmation-required") return "confirmation-required";
  if (code === "codex-running") return "codex-running";
  if (code === "invalid-path") return "invalid-path";
  if (code === "invalid-backup") return "invalid-backup";
  if (code === "sqlite-unavailable") return "sqlite-unavailable";
  return "unknown";
}

function asRetagError(
  error: unknown,
  stage: CodexSessionRetagStage,
  causeCode: CodexSessionRetagFailureCause,
  message: string,
): CodexSessionRetagError {
  if (error instanceof CodexSessionRetagError) {
    if (error.stage !== "preflight" || stage === "preflight") return error;
    return new CodexSessionRetagError(error.code, error.message, {
      cause: error,
      stage,
      causeCode: error.causeCode === "unknown" ? causeCode : error.causeCode,
    });
  }
  return new CodexSessionRetagError("operation-failed", message, {
    cause: error,
    stage,
    causeCode: isStorageExhaustion(error) ? "insufficient-storage" : causeCode,
  });
}

function isStorageExhaustion(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const candidate = current as NodeJS.ErrnoException & { readonly cause?: unknown };
    if (candidate.code === "ENOSPC" || candidate.code === "EDQUOT") return true;
    current = candidate.cause;
  }
  return false;
}

function hardLinkUnavailable(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return new Set(["EXDEV", "EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP"]).has(
    String((error as NodeJS.ErrnoException).code),
  );
}

function defaultSqliteAdapter(): CodexSessionSqliteAdapter {
  const open = async (databasePath: string, readOnly: boolean): Promise<SqliteDatabase> => {
    try {
      const module = await import("node:sqlite");
      return new module.DatabaseSync(databasePath, { readOnly });
    } catch (error) {
      throw new CodexSessionRetagError(
        "sqlite-unavailable",
        "The embedded SQLite runtime is unavailable",
        { cause: error },
      );
    }
  };
  const supportsThreads = (database: SqliteDatabase): boolean => {
    const table = database
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'threads'")
      .get() as { readonly present?: unknown } | undefined;
    if (table?.present !== 1 && table?.present !== 1n) return false;
    const column = database
      .prepare(
        "SELECT 1 AS present FROM pragma_table_info('threads') WHERE name = 'model_provider'",
      )
      .get() as { readonly present?: unknown } | undefined;
    return column?.present === 1 || column?.present === 1n;
  };
  const count = (
    database: SqliteDatabase,
    provider: CodexSessionProvider,
    threadId?: string,
  ): number => {
    if (!supportsThreads(database)) return 0;
    const row = (
      threadId === undefined
        ? database
            .prepare("SELECT COUNT(*) AS count FROM threads WHERE model_provider = ?")
            .get(provider)
        : database
            .prepare("SELECT COUNT(*) AS count FROM threads WHERE id = ? AND model_provider = ?")
            .get(threadId, provider)
    ) as { readonly count?: unknown } | undefined;
    const value = row?.count;
    if (typeof value === "bigint") return Number(value);
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  };
  return {
    async findThreadRollout(databasePath, threadId) {
      const database = await open(databasePath, true);
      try {
        if (!supportsThreads(database)) return null;
        const row = database
          .prepare("SELECT rollout_path FROM threads WHERE id = ?")
          .get(threadId) as { readonly rollout_path?: unknown } | undefined;
        return typeof row?.rollout_path === "string" ? row.rollout_path : null;
      } finally {
        database.close();
      }
    },
    async countProviderRows(databasePath, provider, threadId) {
      const database = await open(databasePath, true);
      try {
        return count(database, provider, threadId);
      } finally {
        database.close();
      }
    },
    async updateProviderRows(databasePath, sourceProvider, targetProvider, threadId) {
      const database = await open(databasePath, false);
      try {
        if (!supportsThreads(database)) return 0;
        database.exec("BEGIN IMMEDIATE");
        try {
          const result =
            threadId === undefined
              ? database
                  .prepare("UPDATE threads SET model_provider = ? WHERE model_provider = ?")
                  .run(targetProvider, sourceProvider)
              : database
                  .prepare(
                    "UPDATE threads SET model_provider = ? WHERE id = ? AND model_provider = ?",
                  )
                  .run(targetProvider, threadId, sourceProvider);
          database.exec("COMMIT");
          return Number(result.changes);
        } catch (error) {
          try {
            database.exec("ROLLBACK");
          } catch {
            // The original SQLite error remains authoritative.
          }
          throw error;
        }
      } finally {
        database.close();
      }
    },
    async integrityCheck(databasePath) {
      const database = await open(databasePath, true);
      try {
        const row = database.prepare("PRAGMA integrity_check").get() as
          { readonly integrity_check?: unknown } | undefined;
        return row?.integrity_check === "ok";
      } finally {
        database.close();
      }
    },
  };
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function pathApiFor(platform: NodeJS.Platform): typeof path.posix {
  if (platform === "win32") return path.win32;
  if (platform === "darwin" || platform === "linux") return path.posix;
  throw new CodexSessionRetagError("invalid-path", "Unsupported Codex platform");
}

function assertProvider(value: string): asserts value is CodexSessionProvider {
  if (value !== "openai" && value !== CODEX_SWITCHER_PROVIDER_ID) {
    throw new TypeError("Unsupported Codex session provider");
  }
}

function safeRelativePath(value: string, pathApi: typeof path.posix): boolean {
  return (
    value.length > 0 &&
    !value.includes("\0") &&
    !pathApi.isAbsolute(value) &&
    value !== ".." &&
    !value.startsWith(`..${pathApi.sep}`)
  );
}

function parseJsonlRecord(rawLine: Buffer): {
  readonly record: Record<string, unknown>;
  readonly ending: Buffer;
} | null {
  if (rawLine.indexOf(MODEL_PROVIDER_FIELD) < 0) return null;
  let contentEnd = rawLine.byteLength;
  if (contentEnd > 0 && rawLine[contentEnd - 1] === 0x0a) {
    contentEnd -= 1;
    if (contentEnd > 0 && rawLine[contentEnd - 1] === 0x0d) contentEnd -= 1;
  }
  const jsonText = rawLine.subarray(0, contentEnd).toString("utf8");
  if (jsonText.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  return {
    record: parsed as Record<string, unknown>,
    ending: rawLine.subarray(contentEnd),
  };
}

function recordProviders(record: Readonly<Record<string, unknown>>): Set<CodexSessionProvider> {
  const providers = new Set<CodexSessionProvider>();
  const topLevelProvider = record["model_provider"];
  if (topLevelProvider === "openai" || topLevelProvider === CODEX_SWITCHER_PROVIDER_ID) {
    providers.add(topLevelProvider);
  }
  if (
    record["type"] === "session_meta" &&
    typeof record["payload"] === "object" &&
    record["payload"] !== null &&
    !Array.isArray(record["payload"])
  ) {
    const payloadProvider = (record["payload"] as Record<string, unknown>)["model_provider"];
    if (payloadProvider === "openai" || payloadProvider === CODEX_SWITCHER_PROVIDER_ID) {
      providers.add(payloadProvider);
    }
  }
  return providers;
}

function retagJsonlLine(
  rawLine: Buffer,
  sourceProvider: CodexSessionProvider,
  targetProvider: CodexSessionProvider,
): { readonly output: Buffer; readonly matched: boolean } {
  const parsed = parseJsonlRecord(rawLine);
  if (parsed === null) return { output: rawLine, matched: false };
  const { record, ending } = parsed;
  let changed = false;
  if (record["model_provider"] === sourceProvider) {
    record["model_provider"] = targetProvider;
    changed = true;
  }
  if (
    record["type"] === "session_meta" &&
    typeof record["payload"] === "object" &&
    record["payload"] !== null &&
    !Array.isArray(record["payload"])
  ) {
    const payload = record["payload"] as Record<string, unknown>;
    if (payload["model_provider"] === sourceProvider) {
      payload["model_provider"] = targetProvider;
      changed = true;
    }
  }
  if (!changed) return { output: rawLine, matched: false };
  return {
    output: Buffer.concat([Buffer.from(JSON.stringify(record), "utf8"), ending]),
    matched: true,
  };
}

async function* readJsonlLines(
  target: string,
  signal?: AbortSignal,
): AsyncGenerator<Buffer, void, undefined> {
  const stream = createReadStream(target, {
    highWaterMark: JSONL_READ_CHUNK_BYTES,
    ...(signal === undefined ? {} : { signal }),
  });
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  const chunks: AsyncIterable<unknown> = stream;
  for await (const value of chunks) {
    if (!(value instanceof Uint8Array)) {
      throw new CodexSessionRetagError(
        "operation-failed",
        "Codex JSONL read returned invalid data",
      );
    }
    const chunk = Buffer.from(value);
    let offset = 0;
    while (offset < chunk.byteLength) {
      const newline = chunk.indexOf(0x0a, offset);
      const end = newline < 0 ? chunk.byteLength : newline + 1;
      const segment = chunk.subarray(offset, end);
      pending.push(segment);
      pendingBytes += segment.byteLength;
      if (pendingBytes > MAX_JSONL_RECORD_BYTES) {
        throw new CodexSessionRetagError(
          "file-too-large",
          "A Codex JSONL record exceeds the safe streaming bound",
        );
      }
      if (newline >= 0) {
        yield pending.length === 1 ? pending[0]! : Buffer.concat(pending, pendingBytes);
        pending = [];
        pendingBytes = 0;
      }
      offset = end;
    }
  }
  if (pendingBytes > 0) {
    yield pending.length === 1 ? pending[0]! : Buffer.concat(pending, pendingBytes);
  }
}

async function hashFile(target: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const value of createReadStream(target, {
    highWaterMark: JSONL_READ_CHUNK_BYTES,
  })) {
    hash.update(Buffer.isBuffer(value) ? value : Buffer.from(value));
  }
  return hash.digest("hex");
}

async function syncDirectoryBestEffort(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(directory, "r");
    await handle.sync();
  } catch {
    // Directory fsync support differs by platform; file fsync remains mandatory.
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export function parseSessionRetagBackupManifest(raw: string): BackupManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (
    record["schemaVersion"] !== MANIFEST_SCHEMA_VERSION ||
    record["kind"] !== MANIFEST_KIND ||
    typeof record["backupId"] !== "string" ||
    !BACKUP_ID_PATTERN.test(record["backupId"]) ||
    typeof record["createdAt"] !== "string" ||
    !Number.isFinite(Date.parse(record["createdAt"])) ||
    !Array.isArray(record["entries"]) ||
    record["entries"].length > MAX_JSONL_FILES + MAX_SQLITE_DATABASES * 3 ||
    typeof record["sourceProvider"] !== "string" ||
    typeof record["targetProvider"] !== "string" ||
    record["sourceProvider"] === record["targetProvider"]
  ) {
    return null;
  }
  try {
    assertProvider(record["sourceProvider"]);
    assertProvider(record["targetProvider"]);
  } catch {
    return null;
  }
  if (
    record["state"] !== "prepared" &&
    record["state"] !== "complete" &&
    record["state"] !== "rolled-back"
  ) {
    return null;
  }
  const entries: BackupEntry[] = [];
  for (const value of record["entries"]) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const entry = value as Record<string, unknown>;
    if (
      typeof entry["relativePath"] !== "string" ||
      (entry["backupRelativePath"] !== null && typeof entry["backupRelativePath"] !== "string") ||
      typeof entry["existed"] !== "boolean" ||
      (entry["sha256"] !== null && typeof entry["sha256"] !== "string") ||
      (entry["mode"] !== null &&
        (typeof entry["mode"] !== "number" || !Number.isSafeInteger(entry["mode"])))
    ) {
      return null;
    }
    entries.push({
      relativePath: entry["relativePath"],
      backupRelativePath: entry["backupRelativePath"],
      existed: entry["existed"],
      sha256: entry["sha256"],
      mode: entry["mode"],
    });
  }
  return {
    schemaVersion: 1,
    kind: MANIFEST_KIND,
    backupId: record["backupId"],
    createdAt: record["createdAt"],
    sourceProvider: record["sourceProvider"],
    targetProvider: record["targetProvider"],
    state: record["state"],
    ...(record["temporary"] === true ? { temporary: true } : {}),
    entries,
  };
}

function parseJournal(raw: string): TransactionJournal | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (
    record["schemaVersion"] !== MANIFEST_SCHEMA_VERSION ||
    record["kind"] !== JOURNAL_KIND ||
    typeof record["backupId"] !== "string" ||
    !BACKUP_ID_PATTERN.test(record["backupId"]) ||
    typeof record["sourceProvider"] !== "string" ||
    typeof record["targetProvider"] !== "string" ||
    record["sourceProvider"] === record["targetProvider"] ||
    (record["stage"] !== "prepared" &&
      record["stage"] !== "writing" &&
      record["stage"] !== "verifying" &&
      record["stage"] !== "rollback-required")
  ) {
    return null;
  }
  try {
    assertProvider(record["sourceProvider"]);
    assertProvider(record["targetProvider"]);
  } catch {
    return null;
  }
  const failureStage = record["failureStage"];
  const failureCause = record["failureCause"];
  const threadId = record["threadId"];
  if (threadId !== undefined && (typeof threadId !== "string" || !THREAD_ID_PATTERN.test(threadId)))
    return null;
  const validStages = new Set<CodexSessionRetagStage>([
    "preflight",
    "scan",
    "backup",
    "journal",
    "write-jsonl",
    "write-sqlite",
    "verify",
    "rollback",
    "restore",
    "assess",
    "adopt",
  ]);
  const validCauses = new Set<CodexSessionRetagFailureCause>([
    "confirmation-required",
    "codex-running",
    "cancelled",
    "lease-failed",
    "invalid-path",
    "invalid-journal",
    "invalid-backup",
    "concurrent-change",
    "sqlite-unavailable",
    "sqlite-integrity-failed",
    "verification-failed",
    "rollback-verification-failed",
    "insufficient-storage",
    "filesystem-failed",
    "unknown",
  ]);
  if (
    (failureStage !== undefined &&
      (typeof failureStage !== "string" ||
        !validStages.has(failureStage as CodexSessionRetagStage))) ||
    (failureCause !== undefined &&
      (typeof failureCause !== "string" ||
        !validCauses.has(failureCause as CodexSessionRetagFailureCause)))
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    kind: JOURNAL_KIND,
    backupId: record["backupId"],
    sourceProvider: record["sourceProvider"],
    targetProvider: record["targetProvider"],
    stage: record["stage"],
    ...(threadId === undefined ? {} : { threadId }),
    ...(failureStage === undefined ? {} : { failureStage: failureStage as CodexSessionRetagStage }),
    ...(failureCause === undefined
      ? {}
      : { failureCause: failureCause as CodexSessionRetagFailureCause }),
  };
}

export class CodexSessionRetagService {
  readonly #codexHome: string;
  readonly #platform: NodeJS.Platform;
  readonly #pathApi: typeof path.posix;
  readonly #leaseManager: Pick<ConfigurationMutationLeaseManager, "acquire">;
  readonly #sqlite: CodexSessionSqliteAdapter;
  readonly #now: () => Date;
  readonly #randomId: () => string;
  readonly #availableStorageBytes: (target: string) => Promise<number>;
  readonly #retryFileOperation: <T>(operation: () => Promise<T>) => Promise<T>;
  readonly #backupRoot: string;
  readonly #journalPath: string;
  readonly #operationMutex: AsyncMutex;
  readonly #statusCacheTtlMs: number;
  #activeStatus: Promise<CodexSessionRetagStatus> | null = null;
  #statusCache: {
    readonly value: CodexSessionRetagStatus;
    readonly createdAtMs: number;
    readonly fingerprint: string;
  } | null = null;

  public constructor(options: CodexSessionRetagServiceOptions) {
    this.#platform = options.platform ?? process.platform;
    this.#pathApi = pathApiFor(this.#platform);
    if (
      options.codexHome.includes("\0") ||
      !this.#pathApi.isAbsolute(options.codexHome) ||
      this.#pathApi.normalize(options.codexHome) ===
        this.#pathApi.parse(this.#pathApi.normalize(options.codexHome)).root
    ) {
      throw new CodexSessionRetagError("invalid-path", "CODEX_HOME must be a safe absolute path");
    }
    this.#codexHome = this.#pathApi.normalize(options.codexHome);
    this.#leaseManager = options.leaseManager;
    this.#sqlite = options.sqlite ?? defaultSqliteAdapter();
    this.#now = options.now ?? (() => new Date());
    this.#randomId = options.randomId ?? randomUUID;
    this.#availableStorageBytes =
      options.availableStorageBytes ??
      (async (target) => {
        const storage = await fs.statfs(target);
        return storage.bavail * storage.bsize;
      });
    this.#retryFileOperation = options.retryFileOperation ?? withFileOperationRetry;
    const statusCacheTtlMs = options.statusCacheTtlMs ?? DEFAULT_STATUS_CACHE_TTL_MS;
    if (
      !Number.isSafeInteger(statusCacheTtlMs) ||
      statusCacheTtlMs < 0 ||
      statusCacheTtlMs > MAX_STATUS_CACHE_TTL_MS
    ) {
      throw new RangeError("Status cache TTL must be between 0 and 300000 milliseconds");
    }
    this.#statusCacheTtlMs = statusCacheTtlMs;
    this.#operationMutex = createAsyncMutex();
    this.#backupRoot = this.#pathApi.join(
      this.#codexHome,
      "backups",
      "codex-switcher",
      "provider-retag",
    );
    this.#journalPath = this.#pathApi.join(this.#backupRoot, "active-transaction.json");
  }

  public async preview(
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
    threadId?: string,
  ): Promise<CodexSessionRetagPreview> {
    const scan = await this.#scan(sourceProvider, targetProvider, threadId);
    return { ...scan.preview, requiredFreeBytes: await this.#requiredFreeBytes(scan) };
  }

  public status(): Promise<CodexSessionRetagStatus> {
    const cached = this.#statusCache;
    const currentTimeMs = this.#now().getTime();
    if (
      cached !== null &&
      currentTimeMs >= cached.createdAtMs &&
      currentTimeMs - cached.createdAtMs < this.#statusCacheTtlMs
    ) {
      return Promise.resolve(cached.value);
    }
    if (this.#activeStatus !== null) return this.#activeStatus;
    const operation = this.#operationMutex.runExclusive(async () => {
      const previous = this.#statusCache;
      if (previous !== null) {
        const fingerprint = await this.#inventoryFingerprint();
        if (fingerprint === previous.fingerprint) {
          this.#statusCache = {
            value: previous.value,
            createdAtMs: this.#now().getTime(),
            fingerprint,
          };
          return previous.value;
        }
      }
      const result = await this.#readStatus();
      this.#statusCache = {
        value: result.value,
        createdAtMs: this.#now().getTime(),
        fingerprint: result.fingerprint,
      };
      return result.value;
    });
    this.#activeStatus = operation;
    void operation
      .finally(() => {
        if (this.#activeStatus === operation) this.#activeStatus = null;
      })
      .catch(() => undefined);
    return operation;
  }

  /**
   * Reads an unresolved operation without scanning or hashing the chat inventory.
   */
  public async statusNonBlocking(): Promise<CodexSessionRetagStatus> {
    const journal = await this.#journalState();
    const incident = {
      repairRequired: journal.exists,
      failureCause: journal.exists
        ? journal.journal === null
          ? ("invalid-journal" as const)
          : (journal.journal.failureCause ?? null)
        : null,
    };
    // A broken or inaccessible backup must not hide an existing recovery marker.
    const backupAvailable =
      journal.exists &&
      journal.journal !== null &&
      (await this.#latestBackup(journal.journal.backupId).then(
        (backup) => backup !== null,
        () => false,
      ));
    return {
      forward: emptyRetagPreview("openai", CODEX_SWITCHER_PROVIDER_ID),
      reverse: emptyRetagPreview(CODEX_SWITCHER_PROVIDER_ID, "openai"),
      ...incident,
      backupAvailable,
    };
  }

  async #readStatus(): Promise<{
    readonly value: CodexSessionRetagStatus;
    readonly fingerprint: string;
  }> {
    const [inventory, repairRequired, backupAvailable] = await Promise.all([
      this.#inventory(),
      this.#journalState().then(({ exists }) => exists),
      this.#latestBackup().then((value) => value !== null),
    ]);
    const forward = this.#scanFromInventory(inventory, "openai", CODEX_SWITCHER_PROVIDER_ID);
    const reverse = this.#scanFromInventory(inventory, CODEX_SWITCHER_PROVIDER_ID, "openai");
    const [forwardBytes, reverseBytes] = await Promise.all([
      this.#requiredFreeBytes(forward),
      this.#requiredFreeBytes(reverse),
    ]);
    return {
      value: {
        forward: { ...forward.preview, requiredFreeBytes: forwardBytes },
        reverse: { ...reverse.preview, requiredFreeBytes: reverseBytes },
        repairRequired,
        backupAvailable,
      },
      fingerprint: inventory.fingerprint,
    };
  }

  public async recoveryState(): Promise<{
    readonly repairRequired: boolean;
    readonly backupAvailable: boolean;
  }> {
    return this.#operationMutex.runExclusive(async () => {
      const [repairRequired, backupAvailable] = await Promise.all([
        this.#journalState().then(({ exists }) => exists),
        this.#latestBackup().then((value) => value !== null),
      ]);
      return { repairRequired, backupAvailable };
    });
  }

  public recoveryAssessment(): Promise<CodexSessionRecoveryAssessment> {
    return this.#operationMutex.runExclusive(() => this.#recoveryAssessment());
  }

  public adoptVerifiedCurrentState(
    options: CodexSessionRetagMutationOptions,
  ): Promise<CodexSessionAdoptResult> {
    return this.#operationMutex.runExclusive(
      () => this.#withStatusInvalidation(() => this.#adoptVerifiedCurrentState(options)),
      options.signal,
    );
  }

  public apply(options: CodexSessionRetagMutationOptions): Promise<CodexSessionRetagResult> {
    return this.#operationMutex.runExclusive(
      () =>
        this.#withStatusInvalidation(() =>
          this.#mutate("openai", CODEX_SWITCHER_PROVIDER_ID, options),
        ),
      options.signal,
    );
  }

  public reverse(options: CodexSessionRetagMutationOptions): Promise<CodexSessionRetagResult> {
    return this.#operationMutex.runExclusive(
      () =>
        this.#withStatusInvalidation(() =>
          this.#mutate(CODEX_SWITCHER_PROVIDER_ID, "openai", options),
        ),
      options.signal,
    );
  }

  public async restoreLatest(options: RestoreOptions): Promise<{
    readonly restored: boolean;
    readonly backupId: string | null;
  }> {
    return this.#operationMutex.runExclusive(
      () => this.#withStatusInvalidation(() => this.#restoreLatest(options)),
      options.signal,
    );
  }

  /** Cheap UI eligibility check. Deletion rechecks the journal under its lease. */
  public async canDiscardBackup(): Promise<boolean> {
    return !this.#operationMutex.isLocked() && !(await this.#journalExists());
  }

  public async discardBackup(
    backupId: string,
    options: {
      readonly confirmed: true;
      readonly signal?: AbortSignal;
    },
  ): Promise<{ readonly discarded: boolean; readonly backupId: string | null }> {
    if (options.confirmed !== true) {
      throw new CodexSessionRetagError(
        "confirmation-required",
        "Discarding a session rollback backup requires explicit confirmation",
      );
    }
    return this.#operationMutex.runExclusive(async () => {
      const journal = await this.#journalState();
      if (journal.exists) {
        throw new CodexSessionRetagError(
          "repair-required",
          "An interrupted session operation must be repaired before deleting its backup",
        );
      }
      const lease = await this.#leaseManager.acquire({
        operation: "storage-backup-delete",
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      try {
        await lease.assertOwned();
        if (await this.#journalExists()) {
          throw new CodexSessionRetagError(
            "repair-required",
            "An interrupted session operation must be repaired before deleting its backup",
          );
        }
        const backup = await this.#backupById(backupId);
        if (backup === null) return { discarded: false, backupId: null };
        // Content integrity is required for restore, not for deleting an
        // explicitly selected, owned snapshot. Do not hash gigabytes here.
        await this.#assertSafeFile(this.#pathApi.join(backup.directory, "manifest.json"));
        await lease.assertOwned();
        await this.#retryFileOperation(() =>
          fs.rm(backup.directory, { recursive: true, force: false }),
        );
        await syncDirectoryBestEffort(this.#backupRoot);
        this.#statusCache = null;
        return { discarded: true, backupId };
      } finally {
        await lease.release();
      }
    }, options.signal);
  }

  async #withStatusInvalidation<T>(operation: () => Promise<T>): Promise<T> {
    this.#statusCache = null;
    try {
      return await operation();
    } finally {
      this.#statusCache = null;
    }
  }

  async #recoveryAssessment(): Promise<CodexSessionRecoveryAssessment> {
    const journalState = await this.#journalState();
    if (!journalState.exists) {
      let backupState: CodexSessionRecoveryAssessment["backupState"] = "unavailable";
      try {
        const latest = await this.#latestBackup();
        if (latest !== null) {
          backupState = (await this.#verifyBackup(latest.manifest, latest.directory))
            ? "valid"
            : "invalid";
        }
      } catch {
        backupState = "invalid";
      }
      return {
        repairRequired: false,
        journalState: "absent",
        failureStage: null,
        failureCause: null,
        backupState,
        sourceProvider: null,
        targetProvider: null,
        sourceRecords: 0,
        targetRecords: 0,
        sqliteIntegrity: "not-checked",
        currentState: "unavailable",
        filesChangedSinceBackup: null,
        adoptable: false,
      };
    }
    if (journalState.journal === null) {
      return {
        repairRequired: true,
        journalState: "invalid",
        failureStage: null,
        failureCause: "invalid-journal",
        backupState: "invalid",
        sourceProvider: null,
        targetProvider: null,
        sourceRecords: 0,
        targetRecords: 0,
        sqliteIntegrity: "not-checked",
        currentState: "unavailable",
        filesChangedSinceBackup: null,
        adoptable: false,
      };
    }
    const journal = journalState.journal;
    let backup: { readonly directory: string; readonly manifest: BackupManifest } | null = null;
    let backupState: CodexSessionRecoveryAssessment["backupState"] = "unavailable";
    try {
      backup = await this.#latestBackup(journal.backupId);
      if (
        backup !== null &&
        backup.manifest.sourceProvider === journal.sourceProvider &&
        backup.manifest.targetProvider === journal.targetProvider &&
        (await this.#verifyBackup(backup.manifest, backup.directory))
      ) {
        backupState = "valid";
      } else if (backup !== null) {
        backupState = "invalid";
      }
    } catch {
      backupState = "invalid";
    }

    try {
      const inventory = await this.#inventory(journal.threadId);
      if (journal.threadId !== undefined && inventory.jsonl.length !== 1) {
        throw new CodexSessionRetagError("invalid-path", "The selected chat is no longer indexed");
      }
      const source = this.#scanFromInventory(
        inventory,
        journal.sourceProvider,
        journal.targetProvider,
      ).preview;
      const target = this.#scanFromInventory(
        inventory,
        journal.targetProvider,
        journal.sourceProvider,
      ).preview;
      const sourceRecords = source.jsonlRecordsMatched + source.sqliteRowsMatched;
      const targetRecords = target.jsonlRecordsMatched + target.sqliteRowsMatched;
      const sqliteIntegrity = (
        await Promise.all(inventory.sqlite.map((entry) => this.#sqlite.integrityCheck(entry.path)))
      ).every(Boolean)
        ? "ok"
        : "failed";
      const currentState =
        targetRecords === 0
          ? "source-consistent"
          : sourceRecords === 0
            ? "target-consistent"
            : "mixed";
      const filesChangedSinceBackup =
        backupState === "valid" && backup !== null
          ? await this.#countCurrentChanges(backup.manifest)
          : null;
      return {
        repairRequired: true,
        journalState: journal.stage,
        failureStage: journal.failureStage ?? null,
        failureCause: journal.failureCause ?? null,
        backupState,
        sourceProvider: journal.sourceProvider,
        targetProvider: journal.targetProvider,
        sourceRecords,
        targetRecords,
        sqliteIntegrity,
        currentState,
        filesChangedSinceBackup,
        adoptable:
          journal.stage === "rollback-required" &&
          backupState === "valid" &&
          sqliteIntegrity === "ok" &&
          currentState === "source-consistent",
      };
    } catch {
      return {
        repairRequired: true,
        journalState: journal.stage,
        failureStage: journal.failureStage ?? null,
        failureCause: journal.failureCause ?? null,
        backupState,
        sourceProvider: journal.sourceProvider,
        targetProvider: journal.targetProvider,
        sourceRecords: 0,
        targetRecords: 0,
        sqliteIntegrity: "not-checked",
        currentState: "unavailable",
        filesChangedSinceBackup: null,
        adoptable: false,
      };
    }
  }

  async #adoptVerifiedCurrentState(
    options: CodexSessionRetagMutationOptions,
  ): Promise<CodexSessionAdoptResult> {
    this.#assertMutationOptions(options);
    let lease: Awaited<ReturnType<ConfigurationMutationLeaseManager["acquire"]>> | undefined;
    try {
      lease = await this.#leaseManager.acquire({
        operation: "session-restore",
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      await lease.assertOwned();
      const assessment = await this.#recoveryAssessment();
      if (!assessment.adoptable) {
        throw new CodexSessionRetagError(
          "repair-required",
          "The current Codex history state is not safe to adopt",
          { stage: "adopt", causeCode: "verification-failed" },
        );
      }
      const journal = await this.#journalState();
      const backup =
        journal.exists && journal.journal !== null
          ? await this.#latestBackup(journal.journal.backupId)
          : null;
      await this.#retryFileOperation(() => fs.unlink(this.#journalPath));
      await syncDirectoryBestEffort(this.#backupRoot);
      return {
        adopted: true,
        backupRetained: backup !== null && !(await this.#discardTemporaryBackup(backup)),
      };
    } catch (error) {
      throw asRetagError(error, "adopt", "filesystem-failed", "Recovery adoption failed");
    } finally {
      await lease?.release();
    }
  }

  async #restoreLatest(options: RestoreOptions): Promise<{
    readonly restored: boolean;
    readonly backupId: string | null;
  }> {
    this.#assertMutationOptions(options);
    let lease: Awaited<ReturnType<ConfigurationMutationLeaseManager["acquire"]>> | undefined;
    try {
      lease = await this.#leaseManager.acquire({
        operation: "session-restore",
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      await lease.assertOwned();
      const journalState = await this.#journalState();
      if (options.requireActiveTransaction && !journalState.exists) {
        return { restored: false, backupId: null };
      }
      let preferredBackupId: string | undefined;
      if (journalState.exists) {
        if (journalState.journal === null) {
          throw new CodexSessionRetagError(
            "repair-required",
            "The interrupted session-retag journal is invalid",
          );
        }
        preferredBackupId = journalState.journal.backupId;
      }
      const latest = await this.#latestBackup(preferredBackupId, false);
      if (latest === null) return { restored: false, backupId: null };
      if (
        journalState.exists &&
        journalState.journal !== null &&
        (latest.manifest.sourceProvider !== journalState.journal.sourceProvider ||
          latest.manifest.targetProvider !== journalState.journal.targetProvider)
      ) {
        throw new CodexSessionRetagError(
          "invalid-backup",
          "Backup does not match the transaction",
          {
            stage: "restore",
            causeCode: "invalid-backup",
          },
        );
      }
      if (!(await this.#verifyBackup(latest.manifest, latest.directory))) {
        throw new CodexSessionRetagError("invalid-backup", "Backup checksum verification failed", {
          stage: "restore",
          causeCode: "invalid-backup",
        });
      }
      await this.#restoreManifest(latest.manifest, latest.directory);
      const rolledBack: BackupManifest = { ...latest.manifest, state: "rolled-back" };
      await this.#writeManifest(latest.directory, rolledBack);
      await this.#retryFileOperation(() => fs.unlink(this.#journalPath)).catch((error) => {
        if (!isMissing(error)) throw error;
      });
      await syncDirectoryBestEffort(this.#backupRoot);
      await this.#discardTemporaryBackup(latest);
      return { restored: true, backupId: latest.manifest.backupId };
    } catch (error) {
      throw asRetagError(error, "restore", "filesystem-failed", "Backup restoration failed");
    } finally {
      await lease?.release();
    }
  }

  async #mutate(
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
    options: CodexSessionRetagMutationOptions,
  ): Promise<CodexSessionRetagResult> {
    this.#assertMutationOptions(options);
    if (await this.#journalExists()) {
      throw new CodexSessionRetagError(
        "repair-required",
        "An interrupted session retag must be restored before another mutation",
      );
    }
    const lease = await this.#leaseManager.acquire({
      operation: "session-retag",
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    let backup: { readonly directory: string; readonly manifest: BackupManifest } | undefined;
    let stage: CodexSessionRetagStage = "preflight";
    try {
      await lease.assertOwned();
      const journalState = await this.#journalState();
      if (journalState.exists) {
        throw new CodexSessionRetagError(
          "repair-required",
          journalState.journal === null
            ? "An invalid session retag journal must be repaired before another mutation"
            : "An interrupted session retag appeared while acquiring the mutation lease",
          {
            stage: "preflight",
            causeCode: journalState.journal === null ? "invalid-journal" : "unknown",
          },
        );
      }
      stage = "scan";
      const { threadId } = options;
      const scope = threadId === undefined ? {} : { threadId };
      const scan = await this.#scan(sourceProvider, targetProvider, threadId);
      if (scan.preview.jsonlRecordsMatched === 0 && scan.preview.sqliteRowsMatched === 0) {
        return {
          ...scan.preview,
          changed: false,
          jsonlFilesUpdated: 0,
          sqliteRowsUpdated: 0,
          backupId: null,
        };
      }
      stage = "backup";
      await this.#prepareBackupRoot();
      await this.#assertBackupCapacity(scan);
      const prepared = await this.#createBackup(
        scan,
        sourceProvider,
        targetProvider,
        options.keepBackup !== true,
      );
      try {
        // Verify the rewrite/rollback working space again after the snapshot was written.
        // No live file or journal has changed yet, so there is nothing to roll back.
        await this.#assertBackupCapacity(scan);
      } catch (error) {
        await this.#retryFileOperation(() =>
          fs.rm(prepared.directory, { recursive: true, force: true }),
        ).catch(() => undefined);
        throw error;
      }
      backup = prepared;
      stage = "journal";
      await this.#writeJournal({
        schemaVersion: 1,
        kind: JOURNAL_KIND,
        backupId: backup.manifest.backupId,
        sourceProvider,
        targetProvider,
        stage: "prepared",
        ...scope,
      });
      await this.#writeJournal({
        schemaVersion: 1,
        kind: JOURNAL_KIND,
        backupId: backup.manifest.backupId,
        sourceProvider,
        targetProvider,
        stage: "writing",
        ...scope,
      });

      let jsonlFilesUpdated = 0;
      stage = "write-jsonl";
      for (const session of scan.jsonl) {
        await lease.assertOwned();
        await this.#retagJsonlFile(session, sourceProvider, targetProvider, options.signal);
        jsonlFilesUpdated += 1;
      }

      let sqliteRowsUpdated = 0;
      stage = "write-sqlite";
      for (const database of scan.sqlite) {
        await lease.assertOwned();
        await this.#assertSafeFile(database.path);
        const updated = await this.#sqlite.updateProviderRows(
          database.path,
          sourceProvider,
          targetProvider,
          ...(threadId === undefined ? [] : ([threadId] as const)),
        );
        if (updated !== database.matchedRows) {
          throw new CodexSessionRetagError(
            "operation-failed",
            "SQLite session rows changed after preview",
            { stage: "write-sqlite", causeCode: "concurrent-change" },
          );
        }
        sqliteRowsUpdated += updated;
      }

      stage = "verify";
      await this.#writeJournal({
        schemaVersion: 1,
        kind: JOURNAL_KIND,
        backupId: backup.manifest.backupId,
        sourceProvider,
        targetProvider,
        stage: "verifying",
        ...scope,
      });
      const verified = await this.#scan(sourceProvider, targetProvider, threadId);
      if (
        verified.preview.jsonlRecordsMatched !== 0 ||
        verified.preview.sqliteRowsMatched !== 0 ||
        (threadId !== undefined &&
          (verified.preview.jsonlFilesScanned !== 1 ||
            verified.preview.sqliteDatabasesScanned !== 1))
      ) {
        throw new CodexSessionRetagError(
          "operation-failed",
          "Session retag verification found remaining source-provider records",
          { stage: "verify", causeCode: "verification-failed" },
        );
      }
      for (const database of scan.sqlite) {
        if (!(await this.#sqlite.integrityCheck(database.path))) {
          throw new CodexSessionRetagError(
            "operation-failed",
            "SQLite integrity verification failed",
            { stage: "verify", causeCode: "sqlite-integrity-failed" },
          );
        }
      }
      const completeManifest: BackupManifest = { ...backup.manifest, state: "complete" };
      await this.#writeManifest(backup.directory, completeManifest);
      await this.#retryFileOperation(() => fs.unlink(this.#journalPath));
      await syncDirectoryBestEffort(this.#backupRoot);
      const backupRemoved = await this.#discardTemporaryBackup(backup);
      return {
        ...scan.preview,
        changed: true,
        jsonlFilesUpdated,
        sqliteRowsUpdated,
        backupId: backupRemoved ? null : backup.manifest.backupId,
      };
    } catch (error) {
      const primary = asRetagError(
        error,
        stage,
        stage === "verify" ? "verification-failed" : "filesystem-failed",
        "Session retag failed",
      );
      if (backup !== undefined) {
        try {
          await this.#restoreManifest(backup.manifest, backup.directory);
          await this.#writeManifest(backup.directory, {
            ...backup.manifest,
            state: "rolled-back",
          });
          await this.#retryFileOperation(() => fs.unlink(this.#journalPath)).catch(
            (unlinkError) => {
              if (!isMissing(unlinkError)) throw unlinkError;
            },
          );
          await syncDirectoryBestEffort(this.#backupRoot);
          await this.#discardTemporaryBackup(backup);
        } catch (rollbackError) {
          await this.#writeJournal({
            schemaVersion: 1,
            kind: JOURNAL_KIND,
            backupId: backup.manifest.backupId,
            sourceProvider,
            targetProvider,
            stage: "rollback-required",
            ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
            failureStage: primary.stage,
            failureCause: primary.causeCode,
          }).catch(() => undefined);
          throw new CodexSessionRetagError(
            "repair-required",
            "Session retag failed and exact rollback could not be verified",
            {
              cause: new AggregateError(
                [
                  primary,
                  rollbackError instanceof Error
                    ? rollbackError
                    : new Error("Session rollback failed"),
                ],
                "Session retag and rollback failed",
              ),
              stage: "rollback",
              causeCode: "rollback-verification-failed",
            },
          );
        }
      }
      throw primary;
    } finally {
      await lease.release();
    }
  }

  #assertMutationOptions(options: CodexSessionRetagMutationOptions): void {
    if (options.confirmed !== true) {
      throw new CodexSessionRetagError(
        "confirmation-required",
        "Session retag requires explicit confirmation",
      );
    }
    if (options.codexClosed !== true) {
      throw new CodexSessionRetagError(
        "codex-running",
        "Codex must be fully closed before changing session metadata",
      );
    }
    if (options.signal?.aborted === true) {
      throw new CodexSessionRetagError("operation-failed", "Session retag was cancelled", {
        stage: "preflight",
        causeCode: "cancelled",
      });
    }
  }

  async #scan(
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
    threadId?: string,
  ): Promise<ScanResult> {
    assertProvider(sourceProvider);
    assertProvider(targetProvider);
    if (sourceProvider === targetProvider) throw new TypeError("Retag providers must differ");
    return this.#scanFromInventory(await this.#inventory(threadId), sourceProvider, targetProvider);
  }

  #scanFromInventory(
    inventory: SessionInventory,
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
  ): ScanResult {
    const jsonl: JsonlScan[] = inventory.jsonl
      .filter((entry) => entry.matchedRecords[sourceProvider] > 0)
      .map((entry) => ({
        path: entry.path,
        relativePath: entry.relativePath,
        matchedRecords: entry.matchedRecords[sourceProvider],
        sha256: entry.sha256,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        dev: entry.dev,
        ino: entry.ino,
        mode: entry.mode,
      }));
    const sqlite: SqliteScan[] = inventory.sqlite
      .filter((entry) => entry.matchedRows[sourceProvider] > 0)
      .map((entry) => ({
        path: entry.path,
        relativePath: entry.relativePath,
        matchedRows: entry.matchedRows[sourceProvider],
      }));
    const methods: ("jsonl" | "sqlite")[] = [];
    if (jsonl.length > 0) methods.push("jsonl");
    if (sqlite.length > 0) methods.push("sqlite");
    return {
      preview: {
        sourceProvider,
        targetProvider,
        jsonlFilesScanned: inventory.jsonl.length,
        jsonlFilesMatched: jsonl.length,
        jsonlRecordsMatched: jsonl.reduce((total, entry) => total + entry.matchedRecords, 0),
        sqliteDatabasesScanned: inventory.sqlite.length,
        sqliteDatabasesMatched: sqlite.length,
        sqliteRowsMatched: sqlite.reduce((total, entry) => total + entry.matchedRows, 0),
        methods,
      },
      jsonl,
      sqlite,
    };
  }

  async #findThreadFiles(
    threadId: string,
  ): Promise<{ jsonlPaths: readonly string[]; sqlitePaths: readonly string[] }> {
    if (!THREAD_ID_PATTERN.test(threadId)) {
      throw new CodexSessionRetagError("invalid-path", "Invalid local chat ID");
    }
    const matches: { database: string; rollout: string }[] = [];
    for (const database of await this.#findSqliteDatabases()) {
      await this.#assertSafeFile(database);
      const rollout = await this.#sqlite.findThreadRollout?.(database, threadId);
      if (rollout) matches.push({ database, rollout });
    }
    if (matches.length === 0) return { jsonlPaths: [], sqlitePaths: [] };
    const { database, rollout } = matches[0]!;
    if (!(await fs.lstat(this.#codexHome)).isDirectory()) {
      throw new CodexSessionRetagError("invalid-path", "Unsafe Codex home for chat rollback");
    }
    // Codex can store the canonical path even when CODEX_HOME was given through an alias.
    const realHome = await fs.realpath(this.#codexHome);
    const configuredRelative = this.#pathApi.relative(this.#codexHome, rollout);
    const relative = safeRelativePath(configuredRelative, this.#pathApi)
      ? configuredRelative
      : this.#pathApi.relative(realHome, rollout);
    if (
      matches.length !== 1 ||
      !this.#pathApi.isAbsolute(rollout) ||
      !safeRelativePath(relative, this.#pathApi) ||
      !relative.startsWith(`sessions${this.#pathApi.sep}`) ||
      !this.#pathApi.basename(rollout).endsWith(`-${threadId}.jsonl`)
    ) {
      throw new CodexSessionRetagError(
        "invalid-path",
        "The selected chat has no unique supported local history file",
      );
    }
    const selectedFile = this.#resolveRelative(relative);
    await this.#assertSafeFile(selectedFile);
    if ((await fs.realpath(selectedFile)) !== this.#pathApi.join(realHome, relative)) {
      throw new CodexSessionRetagError("invalid-path", "Unsafe selected chat path");
    }
    return { jsonlPaths: [selectedFile], sqlitePaths: [database] };
  }

  async #inventory(threadId?: string): Promise<SessionInventory> {
    const { jsonlPaths, sqlitePaths } =
      threadId === undefined
        ? {
            jsonlPaths: await this.#findJsonlFiles(),
            sqlitePaths: await this.#findSqliteDatabases(),
          }
        : await this.#findThreadFiles(threadId);
    const fingerprint = await this.#fingerprintForPaths(jsonlPaths, sqlitePaths);
    const jsonl: JsonlInventoryEntry[] = [];
    for (const sessionPath of jsonlPaths) {
      const initialStat = await this.#assertSafeFile(sessionPath);
      const hash = createHash("sha256");
      const matchedRecords: Record<CodexSessionProvider, number> = {
        openai: 0,
        [CODEX_SWITCHER_PROVIDER_ID]: 0,
      };
      let verifiedThread = threadId === undefined;
      for await (const rawLine of readJsonlLines(sessionPath)) {
        hash.update(rawLine);
        const parsed = parseJsonlRecord(rawLine);
        if (parsed === null) continue;
        if (threadId !== undefined && parsed.record["type"] === "session_meta") {
          const meta = parsed.record["payload"] as {
            readonly id?: unknown;
            readonly model_provider?: unknown;
          } | null;
          if (
            verifiedThread ||
            meta?.id !== threadId ||
            !SESSION_PROVIDERS.some((provider) => provider === meta?.model_provider)
          ) {
            throw new CodexSessionRetagError(
              "invalid-path",
              "The session file does not match the selected chat",
            );
          }
          verifiedThread = true;
        }
        for (const provider of recordProviders(parsed.record)) {
          matchedRecords[provider] += 1;
        }
      }
      if (!verifiedThread)
        throw new CodexSessionRetagError("invalid-path", "The selected chat metadata is missing");
      const currentStat = await this.#assertSafeFile(sessionPath);
      if (
        currentStat.dev !== initialStat.dev ||
        currentStat.ino !== initialStat.ino ||
        currentStat.size !== initialStat.size ||
        currentStat.mtimeMs !== initialStat.mtimeMs
      ) {
        throw new CodexSessionRetagError(
          "operation-failed",
          "Codex session changed while it was being scanned",
          { stage: "scan", causeCode: "concurrent-change" },
        );
      }
      jsonl.push({
        path: sessionPath,
        relativePath: this.#relativeToCodexHome(sessionPath),
        sha256: hash.digest("hex"),
        size: Number(initialStat.size),
        mtimeMs: Number(initialStat.mtimeMs),
        dev: Number(initialStat.dev),
        ino: Number(initialStat.ino),
        mode: Number(initialStat.mode) & 0o777,
        matchedRecords,
      });
    }

    const sqlite: SqliteInventoryEntry[] = [];
    for (const databasePath of sqlitePaths) {
      await this.#assertSafeFile(databasePath);
      const [openai, switcher] = await Promise.all(
        SESSION_PROVIDERS.map((provider) =>
          this.#sqlite.countProviderRows(
            databasePath,
            provider,
            ...(threadId === undefined ? [] : ([threadId] as const)),
          ),
        ),
      );
      if (threadId !== undefined && (openai ?? 0) + (switcher ?? 0) !== 1) {
        throw new CodexSessionRetagError(
          "invalid-path",
          "The selected chat's index has no supported provider",
        );
      }
      sqlite.push({
        path: databasePath,
        relativePath: this.#relativeToCodexHome(databasePath),
        matchedRows: {
          openai: openai ?? 0,
          [CODEX_SWITCHER_PROVIDER_ID]: switcher ?? 0,
        },
      });
    }
    return { jsonl, sqlite, fingerprint };
  }

  async #inventoryFingerprint(): Promise<string> {
    const [jsonlPaths, sqlitePaths] = await Promise.all([
      this.#findJsonlFiles(),
      this.#findSqliteDatabases(),
    ]);
    return this.#fingerprintForPaths(jsonlPaths, sqlitePaths);
  }

  async #fingerprintForPaths(
    jsonlPaths: readonly string[],
    sqlitePaths: readonly string[],
  ): Promise<string> {
    const candidates = new Set<string>([...jsonlPaths, ...sqlitePaths]);
    for (const databasePath of sqlitePaths) {
      for (const suffix of SQLITE_SIDECAR_SUFFIXES) candidates.add(`${databasePath}${suffix}`);
    }
    const metadata: Array<{
      readonly path: string;
      readonly size: number;
      readonly mtimeMs: number;
      readonly dev: number;
      readonly ino: number;
    }> = [];
    for (const candidate of [...candidates].sort()) {
      let stat: Awaited<ReturnType<typeof fs.lstat>>;
      try {
        stat = await fs.lstat(candidate);
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new CodexSessionRetagError("invalid-path", "Unsafe Codex inventory path");
      }
      metadata.push({
        path: this.#relativeToCodexHome(candidate),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        dev: Number(stat.dev),
        ino: Number(stat.ino),
      });
    }
    return createHash("sha256").update(JSON.stringify(metadata)).digest("hex");
  }

  async #findJsonlFiles(): Promise<readonly string[]> {
    const sessionsDirectory = this.#pathApi.join(this.#codexHome, "sessions");
    let rootStat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      rootStat = await fs.lstat(sessionsDirectory);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new CodexSessionRetagError("invalid-path", "Unsafe Codex sessions directory");
    }
    const pending = [sessionsDirectory];
    const files: string[] = [];
    let directories = 0;
    while (pending.length > 0) {
      const directory = pending.pop()!;
      directories += 1;
      if (directories > MAX_SESSION_DIRECTORIES) {
        throw new CodexSessionRetagError(
          "scan-limit-exceeded",
          "Codex sessions directory exceeds scan bounds",
        );
      }
      const entries = await fs.readdir(directory, { withFileTypes: true });
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        const candidate = this.#pathApi.join(directory, entry.name);
        if (entry.isSymbolicLink()) {
          throw new CodexSessionRetagError(
            "invalid-path",
            "Symbolic links are not supported in Codex sessions",
          );
        }
        if (entry.isDirectory()) pending.push(candidate);
        else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          files.push(candidate);
          if (files.length > MAX_JSONL_FILES) {
            throw new CodexSessionRetagError(
              "scan-limit-exceeded",
              "Codex session file count exceeds bounds",
            );
          }
        }
      }
    }
    return files.sort();
  }

  async #findSqliteDatabases(): Promise<readonly string[]> {
    let entries: Dirent<string>[];
    try {
      entries = await fs.readdir(this.#codexHome, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const databases: string[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() && /^state_.+\.sqlite$/u.test(entry.name)) {
        throw new CodexSessionRetagError("invalid-path", "Unsafe Codex SQLite path");
      }
      if (entry.isFile() && /^state_\d+\.sqlite$/u.test(entry.name)) {
        databases.push(this.#pathApi.join(this.#codexHome, entry.name));
      }
    }
    if (databases.length > MAX_SQLITE_DATABASES) {
      throw new CodexSessionRetagError(
        "scan-limit-exceeded",
        "Codex SQLite database count exceeds bounds",
      );
    }
    return databases.sort();
  }

  async #assertSafeFile(target: string): Promise<Awaited<ReturnType<typeof fs.stat>>> {
    const relative = this.#relativeToCodexHome(target);
    if (!safeRelativePath(relative, this.#pathApi)) {
      throw new CodexSessionRetagError("invalid-path", "Codex path escapes CODEX_HOME");
    }
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new CodexSessionRetagError("invalid-path", "Unsafe Codex data file");
    }
    const realHome = await fs.realpath(this.#codexHome);
    const realTarget = await fs.realpath(target);
    const realRelative = this.#pathApi.relative(realHome, realTarget);
    if (!safeRelativePath(realRelative, this.#pathApi)) {
      throw new CodexSessionRetagError("invalid-path", "Codex path escapes CODEX_HOME");
    }
    return stat;
  }

  async #assertSafeDestination(target: string): Promise<void> {
    const relative = this.#relativeToCodexHome(target);
    if (!safeRelativePath(relative, this.#pathApi)) {
      throw new CodexSessionRetagError("invalid-path", "Codex path escapes CODEX_HOME");
    }
    await ensurePrivateDirectory(this.#pathApi.dirname(target), {
      platform: this.#platform,
      directoryMode: 0o700,
    });
    const realHome = await fs.realpath(this.#codexHome);
    const realParent = await fs.realpath(this.#pathApi.dirname(target));
    const parentRelative = this.#pathApi.relative(realHome, realParent);
    if (realParent !== realHome && !safeRelativePath(parentRelative, this.#pathApi)) {
      throw new CodexSessionRetagError("invalid-path", "Codex path escapes CODEX_HOME");
    }
    try {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new CodexSessionRetagError("invalid-path", "Unsafe Codex data file");
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async #retagJsonlFile(
    session: JsonlScan,
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
    signal?: AbortSignal,
  ): Promise<void> {
    const initialStat = await this.#assertSafeFile(session.path);
    const mode = Number(initialStat.mode) & 0o777;
    const temporary = `${session.path}.codex-switcher-${randomUUID()}.tmp`;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    let temporaryCreated = false;
    try {
      handle = await fs.open(temporary, "wx", mode);
      temporaryCreated = true;
      const sourceHash = createHash("sha256");
      let matchedRecords = 0;
      let batch: Buffer[] = [];
      let batchBytes = 0;
      const flush = async (): Promise<void> => {
        if (batchBytes === 0) return;
        await handle!.writeFile(batch.length === 1 ? batch[0]! : Buffer.concat(batch, batchBytes));
        batch = [];
        batchBytes = 0;
      };
      for await (const rawLine of readJsonlLines(session.path, signal)) {
        sourceHash.update(rawLine);
        const transformed = retagJsonlLine(rawLine, sourceProvider, targetProvider);
        if (transformed.matched) matchedRecords += 1;
        batch.push(transformed.output);
        batchBytes += transformed.output.byteLength;
        if (batchBytes >= JSONL_WRITE_BATCH_BYTES) await flush();
      }
      await flush();
      await handle.sync();
      await handle.close();
      handle = undefined;

      if (
        sourceHash.digest("hex") !== session.sha256 ||
        matchedRecords !== session.matchedRecords
      ) {
        throw new CodexSessionRetagError(
          "operation-failed",
          "Codex session changed after preview",
          { stage: "write-jsonl", causeCode: "concurrent-change" },
        );
      }
      if (signal?.aborted === true) {
        throw new CodexSessionRetagError("operation-failed", "Session retag was cancelled");
      }
      const currentStat = await this.#assertSafeFile(session.path);
      if (
        currentStat.dev !== initialStat.dev ||
        currentStat.ino !== initialStat.ino ||
        currentStat.size !== initialStat.size ||
        currentStat.mtimeMs !== initialStat.mtimeMs
      ) {
        throw new CodexSessionRetagError(
          "operation-failed",
          "Codex session changed while it was being rewritten",
          { stage: "write-jsonl", causeCode: "concurrent-change" },
        );
      }
      await this.#retryFileOperation(() => fs.rename(temporary, session.path));
      temporaryCreated = false;
      if (this.#platform !== "win32") await fs.chmod(session.path, mode);
      await syncDirectoryBestEffort(this.#pathApi.dirname(session.path));
    } finally {
      await handle?.close().catch(() => undefined);
      if (temporaryCreated) {
        await this.#retryFileOperation(() => fs.unlink(temporary)).catch((error) => {
          if (!isMissing(error)) throw error;
        });
      }
    }
  }

  async #atomicCopyWithHash(source: string, destination: string, mode: number): Promise<string> {
    await ensurePrivateDirectory(this.#pathApi.dirname(destination), {
      platform: this.#platform,
      directoryMode: 0o700,
    });
    const temporary = `${destination}.codex-switcher-${randomUUID()}.tmp`;
    let temporaryCreated = false;
    try {
      const reservation = await fs.open(temporary, "wx", mode);
      temporaryCreated = true;
      await reservation.close();
      await this.#retryFileOperation(() => fs.copyFile(source, temporary));
      if (this.#platform !== "win32") await fs.chmod(temporary, mode);
      const checksum = await hashFile(temporary);
      const handle = await fs.open(temporary, "r+");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.#retryFileOperation(() => fs.rename(temporary, destination));
      temporaryCreated = false;
      await syncDirectoryBestEffort(this.#pathApi.dirname(destination));
      return checksum;
    } finally {
      if (temporaryCreated) {
        await this.#retryFileOperation(() => fs.unlink(temporary)).catch((error) => {
          if (!isMissing(error)) throw error;
        });
      }
    }
  }

  #relativeToCodexHome(target: string): string {
    const relative = this.#pathApi.relative(this.#codexHome, target);
    if (!safeRelativePath(relative, this.#pathApi)) {
      throw new CodexSessionRetagError("invalid-path", "Codex path escapes CODEX_HOME");
    }
    return relative;
  }

  #resolveRelative(relative: string): string {
    if (!safeRelativePath(relative, this.#pathApi)) {
      throw new CodexSessionRetagError("invalid-backup", "Backup contains an unsafe path");
    }
    const resolved = this.#pathApi.resolve(this.#codexHome, relative);
    if (this.#relativeToCodexHome(resolved) !== this.#pathApi.normalize(relative)) {
      throw new CodexSessionRetagError("invalid-backup", "Backup path is not canonical");
    }
    return resolved;
  }

  async #prepareBackupRoot(): Promise<void> {
    let current = this.#codexHome;
    for (const component of this.#relativeToCodexHome(this.#backupRoot).split(this.#pathApi.sep)) {
      current = this.#pathApi.join(current, component);
      const directory = await fs.lstat(current).catch((error) => {
        if (isMissing(error)) return null;
        throw error;
      });
      if (directory === null) break;
      if (!directory.isDirectory() || directory.isSymbolicLink()) {
        throw new CodexSessionRetagError("invalid-path", "Unsafe session rollback directory", {
          stage: "backup",
          causeCode: "invalid-path",
        });
      }
    }
    await ensurePrivateDirectory(this.#backupRoot, {
      platform: this.#platform,
      directoryMode: 0o700,
    });
    await this.#assertCanonicalBackupPath(this.#backupRoot);
  }

  async #requiredFreeBytes(scan: ScanResult): Promise<number> {
    if (scan.jsonl.length === 0 && scan.sqlite.length === 0) return 0;
    const growthPerRecord = Math.max(
      0,
      scan.preview.targetProvider.length - scan.preview.sourceProvider.length,
    );
    let rewrittenJsonlBytes = 0;
    let largestOriginal = 0;
    for (const entry of scan.jsonl) {
      rewrittenJsonlBytes += entry.size + entry.matchedRecords * growthPerRecord;
      largestOriginal = Math.max(largestOriginal, entry.size);
    }
    let copiedDatabaseBytes = 0;
    for (const database of scan.sqlite) {
      for (const relativePath of [
        database.relativePath,
        ...SQLITE_SIDECAR_SUFFIXES.map((suffix) => `${database.relativePath}${suffix}`),
      ]) {
        try {
          copiedDatabaseBytes += Number(
            (await this.#assertSafeFile(this.#resolveRelative(relativePath))).size,
          );
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
      }
    }
    // The snapshots can retain the original inodes, so each replacement adds bytes.
    // Leave room for one atomic restore as well as the new copies and SQLite work.
    return (
      MIN_FREE_STORAGE_RESERVE_BYTES + rewrittenJsonlBytes + largestOriginal + copiedDatabaseBytes
    );
  }

  async #assertBackupCapacity(scan: ScanResult): Promise<void> {
    const required = await this.#requiredFreeBytes(scan);
    const available = await this.#availableStorageBytes(this.#codexHome);
    if (!Number.isFinite(available) || available < 0) {
      throw new CodexSessionRetagError(
        "operation-failed",
        "Available storage could not be determined safely",
        { stage: "backup", causeCode: "filesystem-failed" },
      );
    }
    if (available < required) {
      throw new CodexSessionRetagError(
        "operation-failed",
        "Insufficient storage for a reversible chat-history update",
        { stage: "backup", causeCode: "insufficient-storage" },
      );
    }
  }

  async #snapshotJsonl(session: JsonlScan, destination: string): Promise<string> {
    const current = await this.#assertSafeFile(session.path);
    if (
      Number(current.dev) !== session.dev ||
      Number(current.ino) !== session.ino ||
      current.size !== session.size ||
      current.mtimeMs !== session.mtimeMs
    ) {
      throw new CodexSessionRetagError(
        "operation-failed",
        "Codex session changed before its backup was created",
        { stage: "backup", causeCode: "concurrent-change" },
      );
    }
    await ensurePrivateDirectory(this.#pathApi.dirname(destination), {
      platform: this.#platform,
      directoryMode: 0o700,
    });
    try {
      await this.#retryFileOperation(() => fs.link(session.path, destination));
      const snapshot = await fs.lstat(destination);
      if (
        snapshot.isSymbolicLink() ||
        !snapshot.isFile() ||
        Number(snapshot.dev) !== session.dev ||
        Number(snapshot.ino) !== session.ino ||
        snapshot.size !== session.size ||
        snapshot.mtimeMs !== session.mtimeMs
      ) {
        await this.#retryFileOperation(() => fs.unlink(destination)).catch(() => undefined);
        throw new CodexSessionRetagError(
          "operation-failed",
          "Codex session changed while its backup link was being created",
          { stage: "backup", causeCode: "concurrent-change" },
        );
      }
      await syncDirectoryBestEffort(this.#pathApi.dirname(destination));
      return session.sha256;
    } catch (error) {
      if (!hardLinkUnavailable(error)) throw error;
      const checksum = await this.#atomicCopyWithHash(session.path, destination, 0o600);
      if (checksum !== session.sha256) {
        throw new CodexSessionRetagError(
          "operation-failed",
          "Codex session changed while its backup was being copied",
          { stage: "backup", causeCode: "concurrent-change" },
        );
      }
      return checksum;
    }
  }

  async #createBackup(
    scan: ScanResult,
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
    temporary: boolean,
  ): Promise<{ readonly directory: string; readonly manifest: BackupManifest }> {
    const timestamp = this.#now().toISOString().replace(/[:.]/gu, "-");
    const backupId = `${timestamp}-${this.#randomId()}`;
    if (!BACKUP_ID_PATTERN.test(backupId)) {
      throw new CodexSessionRetagError("operation-failed", "Backup identity is invalid", {
        stage: "backup",
        causeCode: "filesystem-failed",
      });
    }
    const directory = this.#pathApi.join(this.#backupRoot, backupId);
    let directoryCreated = false;
    try {
      await this.#retryFileOperation(() => fs.mkdir(directory, { mode: 0o700 }));
      directoryCreated = true;
      const candidateRelativePaths = new Set<string>([
        ...scan.jsonl.map(({ relativePath }) => relativePath),
        ...scan.sqlite.map(({ relativePath }) => relativePath),
      ]);
      for (const database of scan.sqlite) {
        for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
          candidateRelativePaths.add(`${database.relativePath}${suffix}`);
        }
      }
      const entries: BackupEntry[] = [];
      const jsonlByRelativePath = new Map(
        scan.jsonl.map((entry) => [entry.relativePath, entry] as const),
      );
      for (const relativePath of [...candidateRelativePaths].sort()) {
        const source = this.#resolveRelative(relativePath);
        let stat: Awaited<ReturnType<typeof fs.stat>>;
        try {
          stat = await this.#assertSafeFile(source);
        } catch (error) {
          if (isMissing(error)) {
            entries.push({
              relativePath,
              backupRelativePath: null,
              existed: false,
              sha256: null,
              mode: null,
            });
            continue;
          }
          throw error;
        }
        const backupRelativePath = this.#pathApi.join("data", relativePath);
        const destination = this.#pathApi.join(directory, backupRelativePath);
        const jsonl = jsonlByRelativePath.get(relativePath);
        const checksum =
          jsonl === undefined
            ? await this.#atomicCopyWithHash(source, destination, 0o600)
            : await this.#snapshotJsonl(jsonl, destination);
        entries.push({
          relativePath,
          backupRelativePath,
          existed: true,
          sha256: checksum,
          mode: jsonl?.mode ?? Number(stat.mode) & 0o777,
        });
      }
      const manifest: BackupManifest = {
        schemaVersion: 1,
        kind: MANIFEST_KIND,
        backupId,
        createdAt: this.#now().toISOString(),
        sourceProvider,
        targetProvider,
        state: "prepared",
        ...(temporary ? { temporary: true } : {}),
        entries,
      };
      await this.#writeManifest(directory, manifest);
      return { directory, manifest };
    } catch (error) {
      if (directoryCreated) {
        await this.#retryFileOperation(() =>
          fs.rm(directory, { recursive: true, force: true }),
        ).catch(() => undefined);
      }
      throw error;
    }
  }

  async #verifyBackup(manifest: BackupManifest, directory: string): Promise<boolean> {
    for (const entry of manifest.entries) {
      if (!entry.existed) {
        if (entry.backupRelativePath !== null || entry.sha256 !== null) return false;
        continue;
      }
      if (
        entry.backupRelativePath === null ||
        entry.sha256 === null ||
        !safeRelativePath(entry.backupRelativePath, this.#pathApi)
      ) {
        return false;
      }
      const source = this.#pathApi.resolve(directory, entry.backupRelativePath);
      const relative = this.#pathApi.relative(directory, source);
      if (!safeRelativePath(relative, this.#pathApi)) return false;
      try {
        await this.#assertSafeBackupFile(source);
        if ((await hashFile(source)) !== entry.sha256) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  async #countCurrentChanges(manifest: BackupManifest): Promise<number> {
    let changed = 0;
    for (const entry of manifest.entries) {
      const destination = this.#resolveRelative(entry.relativePath);
      try {
        const stat = await fs.lstat(destination);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          changed += 1;
          continue;
        }
        if (
          !entry.existed ||
          entry.sha256 === null ||
          (await hashFile(destination)) !== entry.sha256
        ) {
          changed += 1;
        }
      } catch (error) {
        if (isMissing(error)) {
          if (entry.existed) changed += 1;
          continue;
        }
        throw error;
      }
    }
    return changed;
  }

  async #restoreManifest(manifest: BackupManifest, directory: string): Promise<void> {
    for (const entry of manifest.entries) {
      const destination = this.#resolveRelative(entry.relativePath);
      if (!entry.existed) {
        await this.#retryFileOperation(() => fs.unlink(destination)).catch((error) => {
          if (!isMissing(error)) throw error;
        });
        continue;
      }
      if (
        entry.backupRelativePath === null ||
        !safeRelativePath(entry.backupRelativePath, this.#pathApi)
      ) {
        throw new CodexSessionRetagError("invalid-backup", "Backup entry is incomplete");
      }
      const source = this.#pathApi.resolve(directory, entry.backupRelativePath);
      const relativeToBackup = this.#pathApi.relative(directory, source);
      if (!safeRelativePath(relativeToBackup, this.#pathApi)) {
        throw new CodexSessionRetagError("invalid-backup", "Backup entry escapes its directory");
      }
      await this.#assertSafeBackupFile(source);
      if (entry.sha256 === null || (await hashFile(source)) !== entry.sha256) {
        throw new CodexSessionRetagError("invalid-backup", "Backup checksum verification failed");
      }
      await this.#assertSafeDestination(destination);
      // Rewriting an unchanged file consumes the same temporary space as a real restore.
      // In particular, a failed atomic rewrite normally leaves its original in place.
      const existing = await fs.lstat(destination).catch((error: unknown) => {
        if (isMissing(error)) return null;
        throw error;
      });
      if (
        existing?.isFile() &&
        (this.#platform === "win32" ||
          entry.mode === null ||
          (existing.mode & 0o777) === entry.mode) &&
        (await hashFile(destination)) === entry.sha256
      )
        continue;
      const restoredChecksum = await this.#atomicCopyWithHash(
        source,
        destination,
        entry.mode ?? 0o600,
      );
      if (restoredChecksum !== entry.sha256) {
        throw new CodexSessionRetagError("invalid-backup", "Backup changed during restoration");
      }
      if (this.#platform !== "win32" && entry.mode !== null) {
        await fs.chmod(destination, entry.mode);
      }
    }
    for (const entry of manifest.entries) {
      const destination = this.#resolveRelative(entry.relativePath);
      if (!entry.existed) {
        try {
          await fs.lstat(destination);
          throw new CodexSessionRetagError(
            "repair-required",
            "Rollback left an unexpected Codex file",
          );
        } catch (error) {
          if (isMissing(error)) continue;
          throw error;
        }
      }
      if (entry.sha256 === null || (await hashFile(destination)) !== entry.sha256) {
        throw new CodexSessionRetagError(
          "repair-required",
          "Rollback checksum verification failed",
        );
      }
    }
  }

  async #writeManifest(directory: string, manifest: BackupManifest): Promise<void> {
    await atomicWriteFile(
      this.#pathApi.join(directory, "manifest.json"),
      `${JSON.stringify(manifest)}\n`,
      {
        platform: this.#platform,
        directoryMode: 0o700,
        fileMode: 0o600,
      },
    );
  }

  async #writeJournal(journal: TransactionJournal): Promise<void> {
    await atomicWriteFile(this.#journalPath, `${JSON.stringify(journal)}\n`, {
      platform: this.#platform,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
  }

  async #journalState(): Promise<
    | { readonly exists: false }
    | { readonly exists: true; readonly journal: TransactionJournal | null }
  > {
    try {
      await this.#assertSafeBackupFile(this.#journalPath);
      return {
        exists: true,
        journal: parseJournal(await fs.readFile(this.#journalPath, "utf8")),
      };
    } catch (error) {
      if (isMissing(error)) return { exists: false };
      if (error instanceof CodexSessionRetagError && error.code === "invalid-path")
        return { exists: true, journal: null };
      throw error;
    }
  }

  async #journalExists(): Promise<boolean> {
    return this.#journalState().then(({ exists }) => exists);
  }

  async #latestBackup(
    preferredBackupId?: string,
    includeTemporary = true,
  ): Promise<{
    readonly directory: string;
    readonly manifest: BackupManifest;
  } | null> {
    if (preferredBackupId !== undefined) {
      const backup = await this.#backupById(preferredBackupId);
      if (backup !== null) return backup;
      throw new CodexSessionRetagError(
        "repair-required",
        "The backup referenced by the interrupted transaction is unavailable",
      );
    }
    let entries: Dirent<string>[];
    try {
      entries = await fs.readdir(this.#backupRoot, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    const directories = entries
      .filter((entry) => entry.isDirectory() && BACKUP_ID_PATTERN.test(entry.name))
      .map((entry) => this.#pathApi.join(this.#backupRoot, entry.name))
      .sort()
      .reverse();
    for (const directory of directories) {
      const manifest = await this.#readBackupManifest(directory);
      if (manifest !== null && (includeTemporary || manifest.temporary !== true))
        return { directory, manifest };
    }
    return null;
  }

  async #backupById(backupId: string): Promise<{
    readonly directory: string;
    readonly manifest: BackupManifest;
  } | null> {
    if (!BACKUP_ID_PATTERN.test(backupId)) return null;
    const directory = this.#pathApi.join(this.#backupRoot, backupId);
    const manifest = await this.#readBackupManifest(directory);
    return manifest === null ? null : { directory, manifest };
  }

  async #readBackupManifest(directory: string): Promise<BackupManifest | null> {
    const manifestPath = this.#pathApi.join(directory, "manifest.json");
    try {
      await this.#assertSafeBackupFile(manifestPath);
      const manifest = parseSessionRetagBackupManifest(await fs.readFile(manifestPath, "utf8"));
      if (manifest === null || manifest.backupId !== this.#pathApi.basename(directory)) return null;
      return manifest;
    } catch (error) {
      if (isMissing(error)) return null;
      throw new CodexSessionRetagError("invalid-backup", "Backup manifest is unreadable", {
        cause: error,
      });
    }
  }

  async #assertSafeBackupFile(target: string): Promise<void> {
    await this.#assertSafeFile(target);
    await this.#assertCanonicalBackupPath(target);
  }

  async #assertCanonicalBackupPath(target: string): Promise<void> {
    const expected = this.#pathApi.join(
      await fs.realpath(this.#codexHome),
      this.#relativeToCodexHome(target),
    );
    if ((await fs.realpath(target)) !== expected) {
      throw new CodexSessionRetagError("invalid-path", "Unsafe session rollback path");
    }
  }

  async #discardTemporaryBackup(backup: {
    readonly directory: string;
    readonly manifest: BackupManifest;
  }): Promise<boolean> {
    if (backup.manifest.temporary !== true) return false;
    // Best effort after commit or verified rollback. Failure to remove a snapshot
    // must not roll back an already committed history change.
    return this.#retryFileOperation(() =>
      fs.rm(backup.directory, { recursive: true, force: true }),
    ).then(
      () => true,
      () => false,
    );
  }
}
