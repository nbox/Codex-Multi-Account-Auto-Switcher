import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";

import { createAsyncMutex, type AsyncMutex } from "@codex-switcher/core";
import { atomicWriteFile, ensurePrivateDirectory } from "@codex-switcher/platform-node";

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
const MAX_BACKUPS = 8;
const DEFAULT_STATUS_CACHE_TTL_MS = 30_000;
const MAX_STATUS_CACHE_TTL_MS = 5 * 60_000;
const SQLITE_SIDECAR_SUFFIXES = ["-wal", "-shm"] as const;
const SESSION_PROVIDERS = ["openai", CODEX_SWITCHER_PROVIDER_ID] as const;
const MODEL_PROVIDER_FIELD = Buffer.from('"model_provider"');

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

export interface CodexSessionProviderCount {
  readonly provider: CodexSessionProvider;
  readonly count: number;
}

export interface CodexSessionRetagPreview {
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
  readonly signal?: AbortSignal;
}

export interface CodexSessionSqliteAdapter {
  countProviderRows(databasePath: string, provider: CodexSessionProvider): Promise<number>;
  updateProviderRows(
    databasePath: string,
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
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
}

interface JsonlScan {
  readonly path: string;
  readonly relativePath: string;
  readonly matchedRecords: number;
  readonly sha256: string;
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
  readonly entries: readonly BackupEntry[];
}

interface TransactionJournal {
  readonly schemaVersion: 1;
  readonly kind: typeof JOURNAL_KIND;
  readonly backupId: string;
  readonly sourceProvider: CodexSessionProvider;
  readonly targetProvider: CodexSessionProvider;
  readonly stage: "prepared" | "writing" | "verifying" | "rollback-required";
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
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = "CodexSessionRetagError";
  }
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
  const count = (database: SqliteDatabase, provider: CodexSessionProvider): number => {
    if (!supportsThreads(database)) return 0;
    const row = database
      .prepare("SELECT COUNT(*) AS count FROM threads WHERE model_provider = ?")
      .get(provider) as { readonly count?: unknown } | undefined;
    const value = row?.count;
    if (typeof value === "bigint") return Number(value);
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  };
  return {
    async countProviderRows(databasePath, provider) {
      const database = await open(databasePath, true);
      try {
        return count(database, provider);
      } finally {
        database.close();
      }
    },
    async updateProviderRows(databasePath, sourceProvider, targetProvider) {
      const database = await open(databasePath, false);
      try {
        if (!supportsThreads(database)) return 0;
        database.exec("BEGIN IMMEDIATE");
        try {
          const result = database
            .prepare("UPDATE threads SET model_provider = ? WHERE model_provider = ?")
            .run(targetProvider, sourceProvider);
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

function parseManifest(raw: string): BackupManifest | null {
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
    typeof record["createdAt"] !== "string" ||
    !Array.isArray(record["entries"])
  ) {
    return null;
  }
  try {
    assertProvider(String(record["sourceProvider"]));
    assertProvider(String(record["targetProvider"]));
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
    sourceProvider: record["sourceProvider"] as CodexSessionProvider,
    targetProvider: record["targetProvider"] as CodexSessionProvider,
    state: record["state"],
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
    (record["stage"] !== "prepared" &&
      record["stage"] !== "writing" &&
      record["stage"] !== "verifying" &&
      record["stage"] !== "rollback-required")
  ) {
    return null;
  }
  try {
    assertProvider(String(record["sourceProvider"]));
    assertProvider(String(record["targetProvider"]));
  } catch {
    return null;
  }
  return {
    schemaVersion: 1,
    kind: JOURNAL_KIND,
    backupId: record["backupId"],
    sourceProvider: record["sourceProvider"] as CodexSessionProvider,
    targetProvider: record["targetProvider"] as CodexSessionProvider,
    stage: record["stage"],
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
  readonly #backupRoot: string;
  readonly #journalPath: string;
  readonly #operationMutex: AsyncMutex;
  readonly #statusCacheTtlMs: number;
  #activeStatus: Promise<CodexSessionRetagStatus> | null = null;
  #statusCache: { readonly value: CodexSessionRetagStatus; readonly createdAtMs: number } | null =
    null;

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

  public preview(
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
  ): Promise<CodexSessionRetagPreview> {
    return this.#scan(sourceProvider, targetProvider).then(({ preview }) => preview);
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
      const value = await this.#readStatus();
      this.#statusCache = { value, createdAtMs: this.#now().getTime() };
      return value;
    });
    this.#activeStatus = operation;
    void operation
      .finally(() => {
        if (this.#activeStatus === operation) this.#activeStatus = null;
      })
      .catch(() => undefined);
    return operation;
  }

  async #readStatus(): Promise<CodexSessionRetagStatus> {
    const [inventory, repairRequired, backupAvailable] = await Promise.all([
      this.#inventory(),
      this.#journalState().then(({ exists }) => exists),
      this.#latestBackup().then((value) => value !== null),
    ]);
    return {
      forward: this.#scanFromInventory(inventory, "openai", CODEX_SWITCHER_PROVIDER_ID).preview,
      reverse: this.#scanFromInventory(inventory, CODEX_SWITCHER_PROVIDER_ID, "openai").preview,
      repairRequired,
      backupAvailable,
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

  public async restoreLatest(options: CodexSessionRetagMutationOptions): Promise<{
    readonly restored: boolean;
    readonly backupId: string | null;
  }> {
    return this.#operationMutex.runExclusive(
      () => this.#withStatusInvalidation(() => this.#restoreLatest(options)),
      options.signal,
    );
  }

  async #withStatusInvalidation<T>(operation: () => Promise<T>): Promise<T> {
    this.#statusCache = null;
    try {
      return await operation();
    } finally {
      this.#statusCache = null;
    }
  }

  async #restoreLatest(options: CodexSessionRetagMutationOptions): Promise<{
    readonly restored: boolean;
    readonly backupId: string | null;
  }> {
    this.#assertMutationOptions(options);
    const lease = await this.#leaseManager.acquire({
      operation: "session-restore",
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    try {
      const journalState = await this.#journalState();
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
      const latest = await this.#latestBackup(preferredBackupId);
      if (latest === null) return { restored: false, backupId: null };
      await this.#restoreManifest(latest.manifest, latest.directory);
      const rolledBack: BackupManifest = { ...latest.manifest, state: "rolled-back" };
      await this.#writeManifest(latest.directory, rolledBack);
      await fs.unlink(this.#journalPath).catch((error) => {
        if (!isMissing(error)) throw error;
      });
      return { restored: true, backupId: latest.manifest.backupId };
    } finally {
      await lease.release();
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
    try {
      await lease.assertOwned();
      const scan = await this.#scan(sourceProvider, targetProvider);
      if (scan.preview.jsonlRecordsMatched === 0 && scan.preview.sqliteRowsMatched === 0) {
        return {
          ...scan.preview,
          changed: false,
          jsonlFilesUpdated: 0,
          sqliteRowsUpdated: 0,
          backupId: null,
        };
      }
      backup = await this.#createBackup(scan, sourceProvider, targetProvider);
      await this.#writeJournal({
        schemaVersion: 1,
        kind: JOURNAL_KIND,
        backupId: backup.manifest.backupId,
        sourceProvider,
        targetProvider,
        stage: "prepared",
      });
      await this.#writeJournal({
        schemaVersion: 1,
        kind: JOURNAL_KIND,
        backupId: backup.manifest.backupId,
        sourceProvider,
        targetProvider,
        stage: "writing",
      });

      let jsonlFilesUpdated = 0;
      for (const session of scan.jsonl) {
        await lease.assertOwned();
        await this.#retagJsonlFile(session, sourceProvider, targetProvider, options.signal);
        jsonlFilesUpdated += 1;
      }

      let sqliteRowsUpdated = 0;
      for (const database of scan.sqlite) {
        await lease.assertOwned();
        await this.#assertSafeFile(database.path);
        const updated = await this.#sqlite.updateProviderRows(
          database.path,
          sourceProvider,
          targetProvider,
        );
        if (updated !== database.matchedRows) {
          throw new CodexSessionRetagError(
            "operation-failed",
            "SQLite session rows changed after preview",
          );
        }
        sqliteRowsUpdated += updated;
      }

      await this.#writeJournal({
        schemaVersion: 1,
        kind: JOURNAL_KIND,
        backupId: backup.manifest.backupId,
        sourceProvider,
        targetProvider,
        stage: "verifying",
      });
      const verified = await this.#scan(sourceProvider, targetProvider);
      if (verified.preview.jsonlRecordsMatched !== 0 || verified.preview.sqliteRowsMatched !== 0) {
        throw new CodexSessionRetagError(
          "operation-failed",
          "Session retag verification found remaining source-provider records",
        );
      }
      for (const database of scan.sqlite) {
        if (!(await this.#sqlite.integrityCheck(database.path))) {
          throw new CodexSessionRetagError(
            "operation-failed",
            "SQLite integrity verification failed",
          );
        }
      }
      const completeManifest: BackupManifest = { ...backup.manifest, state: "complete" };
      await this.#writeManifest(backup.directory, completeManifest);
      await fs.unlink(this.#journalPath);
      await this.#rotateBackups();
      return {
        ...scan.preview,
        changed: true,
        jsonlFilesUpdated,
        sqliteRowsUpdated,
        backupId: backup.manifest.backupId,
      };
    } catch (error) {
      if (backup !== undefined) {
        try {
          await this.#restoreManifest(backup.manifest, backup.directory);
          await this.#writeManifest(backup.directory, {
            ...backup.manifest,
            state: "rolled-back",
          });
          await fs.unlink(this.#journalPath).catch((unlinkError) => {
            if (!isMissing(unlinkError)) throw unlinkError;
          });
        } catch (rollbackError) {
          await this.#writeJournal({
            schemaVersion: 1,
            kind: JOURNAL_KIND,
            backupId: backup.manifest.backupId,
            sourceProvider,
            targetProvider,
            stage: "rollback-required",
          }).catch(() => undefined);
          throw new CodexSessionRetagError(
            "repair-required",
            "Session retag failed and exact rollback could not be verified",
            {
              cause: new AggregateError(
                [
                  error instanceof Error ? error : new Error("Session retag failed"),
                  rollbackError instanceof Error
                    ? rollbackError
                    : new Error("Session rollback failed"),
                ],
                "Session retag and rollback failed",
              ),
            },
          );
        }
      }
      if (error instanceof CodexSessionRetagError) throw error;
      throw new CodexSessionRetagError("operation-failed", "Session retag failed", {
        cause: error,
      });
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
      throw new CodexSessionRetagError("operation-failed", "Session retag was cancelled");
    }
  }

  async #scan(
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
  ): Promise<ScanResult> {
    assertProvider(sourceProvider);
    assertProvider(targetProvider);
    if (sourceProvider === targetProvider) throw new TypeError("Retag providers must differ");
    return this.#scanFromInventory(await this.#inventory(), sourceProvider, targetProvider);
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

  async #inventory(): Promise<SessionInventory> {
    const jsonlPaths = await this.#findJsonlFiles();
    const jsonl: JsonlInventoryEntry[] = [];
    for (const sessionPath of jsonlPaths) {
      await this.#assertSafeFile(sessionPath);
      const hash = createHash("sha256");
      const matchedRecords: Record<CodexSessionProvider, number> = {
        openai: 0,
        [CODEX_SWITCHER_PROVIDER_ID]: 0,
      };
      for await (const rawLine of readJsonlLines(sessionPath)) {
        hash.update(rawLine);
        const parsed = parseJsonlRecord(rawLine);
        if (parsed === null) continue;
        for (const provider of recordProviders(parsed.record)) {
          matchedRecords[provider] += 1;
        }
      }
      jsonl.push({
        path: sessionPath,
        relativePath: this.#relativeToCodexHome(sessionPath),
        sha256: hash.digest("hex"),
        matchedRecords,
      });
    }

    const sqlitePaths = await this.#findSqliteDatabases();
    const sqlite: SqliteInventoryEntry[] = [];
    for (const databasePath of sqlitePaths) {
      await this.#assertSafeFile(databasePath);
      const [openai, switcher] = await Promise.all(
        SESSION_PROVIDERS.map((provider) => this.#sqlite.countProviderRows(databasePath, provider)),
      );
      sqlite.push({
        path: databasePath,
        relativePath: this.#relativeToCodexHome(databasePath),
        matchedRows: {
          openai: openai ?? 0,
          [CODEX_SWITCHER_PROVIDER_ID]: switcher ?? 0,
        },
      });
    }
    return { jsonl, sqlite };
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
        throw new CodexSessionRetagError("operation-failed", "Codex session changed after preview");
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
        );
      }
      await fs.rename(temporary, session.path);
      temporaryCreated = false;
      if (this.#platform !== "win32") await fs.chmod(session.path, mode);
      await syncDirectoryBestEffort(this.#pathApi.dirname(session.path));
    } finally {
      await handle?.close().catch(() => undefined);
      if (temporaryCreated) {
        await fs.unlink(temporary).catch((error) => {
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
      await fs.copyFile(source, temporary);
      if (this.#platform !== "win32") await fs.chmod(temporary, mode);
      const checksum = await hashFile(temporary);
      const handle = await fs.open(temporary, "r+");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(temporary, destination);
      temporaryCreated = false;
      await syncDirectoryBestEffort(this.#pathApi.dirname(destination));
      return checksum;
    } finally {
      if (temporaryCreated) {
        await fs.unlink(temporary).catch((error) => {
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

  async #createBackup(
    scan: ScanResult,
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
  ): Promise<{ readonly directory: string; readonly manifest: BackupManifest }> {
    await ensurePrivateDirectory(this.#backupRoot, {
      platform: this.#platform,
      directoryMode: 0o700,
    });
    const timestamp = this.#now().toISOString().replace(/[:.]/gu, "-");
    const backupId = `${timestamp}-${this.#randomId()}`;
    const directory = this.#pathApi.join(this.#backupRoot, backupId);
    await ensurePrivateDirectory(directory, {
      platform: this.#platform,
      directoryMode: 0o700,
    });
    const candidateRelativePaths = new Set<string>([
      ...scan.jsonl.map(({ relativePath }) => relativePath),
      ...scan.sqlite.map(({ relativePath }) => relativePath),
    ]);
    const indexRelative = "session_index.jsonl";
    try {
      await this.#assertSafeFile(this.#pathApi.join(this.#codexHome, indexRelative));
      candidateRelativePaths.add(indexRelative);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    for (const database of scan.sqlite) {
      for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
        candidateRelativePaths.add(`${database.relativePath}${suffix}`);
      }
    }
    const entries: BackupEntry[] = [];
    const expectedJsonlHashes = new Map(
      scan.jsonl.map((entry) => [entry.relativePath, entry.sha256] as const),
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
      const checksum = await this.#atomicCopyWithHash(source, destination, 0o600);
      const expectedJsonlHash = expectedJsonlHashes.get(relativePath);
      if (expectedJsonlHash !== undefined && checksum !== expectedJsonlHash) {
        throw new CodexSessionRetagError(
          "operation-failed",
          "Codex session changed while its backup was being created",
        );
      }
      entries.push({
        relativePath,
        backupRelativePath,
        existed: true,
        sha256: checksum,
        mode: Number(stat.mode) & 0o777,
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
      entries,
    };
    await this.#writeManifest(directory, manifest);
    return { directory, manifest };
  }

  async #restoreManifest(manifest: BackupManifest, directory: string): Promise<void> {
    for (const entry of manifest.entries) {
      const destination = this.#resolveRelative(entry.relativePath);
      if (!entry.existed) {
        await fs.unlink(destination).catch((error) => {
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
      const sourceStat = await fs.lstat(source);
      if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
        throw new CodexSessionRetagError("invalid-backup", "Backup entry is unsafe");
      }
      if (entry.sha256 === null || (await hashFile(source)) !== entry.sha256) {
        throw new CodexSessionRetagError("invalid-backup", "Backup checksum verification failed");
      }
      await this.#assertSafeDestination(destination);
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
      const stat = await fs.lstat(this.#journalPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        return { exists: true, journal: null };
      }
      return {
        exists: true,
        journal: parseJournal(await fs.readFile(this.#journalPath, "utf8")),
      };
    } catch (error) {
      if (isMissing(error)) return { exists: false };
      throw error;
    }
  }

  async #journalExists(): Promise<boolean> {
    return this.#journalState().then(({ exists }) => exists);
  }

  async #latestBackup(preferredBackupId?: string): Promise<{
    readonly directory: string;
    readonly manifest: BackupManifest;
  } | null> {
    let entries: Dirent<string>[];
    try {
      entries = await fs.readdir(this.#backupRoot, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    const directories = entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => this.#pathApi.join(this.#backupRoot, entry.name))
      .sort()
      .reverse();
    let preferredFound = false;
    for (const directory of directories) {
      try {
        const manifest = parseManifest(
          await fs.readFile(this.#pathApi.join(directory, "manifest.json"), "utf8"),
        );
        if (manifest === null) continue;
        if (this.#pathApi.basename(directory) !== manifest.backupId) {
          throw new CodexSessionRetagError(
            "invalid-backup",
            "Backup manifest identity does not match its directory",
          );
        }
        if (preferredBackupId === undefined) return { directory, manifest };
        if (manifest.backupId === preferredBackupId) {
          preferredFound = true;
          return { directory, manifest };
        }
      } catch (error) {
        if (!isMissing(error)) {
          if (error instanceof CodexSessionRetagError) throw error;
          throw new CodexSessionRetagError("invalid-backup", "Backup manifest is unreadable", {
            cause: error,
          });
        }
      }
    }
    if (preferredBackupId !== undefined && !preferredFound) {
      throw new CodexSessionRetagError(
        "repair-required",
        "The backup referenced by the interrupted transaction is unavailable",
      );
    }
    return null;
  }

  async #rotateBackups(): Promise<void> {
    const entries = await fs.readdir(this.#backupRoot, { withFileTypes: true });
    const directories = entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => this.#pathApi.join(this.#backupRoot, entry.name))
      .sort()
      .reverse();
    for (const expired of directories.slice(MAX_BACKUPS)) {
      await fs.rm(expired, { recursive: true, force: false });
    }
  }
}
