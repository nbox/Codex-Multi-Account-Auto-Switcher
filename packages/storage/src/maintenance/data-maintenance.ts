import { createAsyncMutex } from "@codex-switcher/core";
import {
  atomicWriteFile,
  ensurePrivateDirectory,
  withFileOperationRetry,
} from "@codex-switcher/platform-node";
import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { backup } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";
import { parseVaultDocument } from "../vault/encrypted-vault.js";
import type { VaultDocument, VaultDocumentStore } from "../vault/vault-document.js";

const BACKUP_FORMAT_VERSION = 1 as const;
const RESET_JOURNAL_VERSION = 1 as const;
const MAX_BACKUP_DOCUMENT_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_BACKUPS = 5;
const BACKUP_DIRECTORY_PREFIX = "data-";
const MANIFEST_FILE_NAME = "manifest.json";
const DATABASE_FILE_NAME = "metadata.sqlite";
const VAULT_FILE_NAME = "encrypted-vault.json";
const RESET_JOURNAL_FILE_NAME = "reset-transaction.json";

export type DataBackupScope = "usage-history" | "application";

export interface DataMaintenancePreconditions {
  readonly storageState: "quiesced" | "running";
  readonly integrationState?: "disconnected" | "connected" | "unknown";
}

interface BackupFileRecord {
  readonly fileName: string;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface DataBackupManifest {
  readonly formatVersion: typeof BACKUP_FORMAT_VERSION;
  readonly id: string;
  readonly scope: DataBackupScope;
  readonly createdAt: string;
  readonly files: {
    readonly metadataDatabase: BackupFileRecord;
    readonly encryptedVault?: BackupFileRecord;
  };
}

export interface DataBackupResult {
  readonly directory: string;
  readonly manifest: DataBackupManifest;
}

export interface DataResetResult {
  readonly scope: DataBackupScope;
  readonly backup: DataBackupResult;
}

export type DataMaintenanceErrorCode =
  | "INVALID_PRECONDITION"
  | "RESET_BLOCKED"
  | "BACKUP_FAILED"
  | "RESET_FAILED"
  | "RESTORE_REQUIRED"
  | "RECOVERY_FAILED";

export class DataMaintenanceError extends Error {
  public constructor(
    public readonly code: DataMaintenanceErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DataMaintenanceError";
  }
}

export interface DataMaintenanceOptions {
  readonly database: MetadataDatabase;
  readonly vaultStore: VaultDocumentStore;
  readonly backupRoot: string;
  readonly platform?: string;
  readonly maxBackups?: number;
  readonly now?: () => string;
  readonly createId?: () => string;
}

type ResetJournalState = "prepared" | "commit-intent" | "complete";

interface ResetJournal {
  readonly version: typeof RESET_JOURNAL_VERSION;
  readonly scope: "application";
  readonly state: ResetJournalState;
  readonly backupId: string;
  readonly backupDirectory: string;
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw signal.reason instanceof Error ? signal.reason : new Error("Operation aborted");
  }
}

function validatePreconditions(
  preconditions: DataMaintenancePreconditions,
  requiresDisconnectedIntegration: boolean,
): void {
  if (preconditions.storageState !== "quiesced") {
    throw new DataMaintenanceError(
      "INVALID_PRECONDITION",
      "Storage services must be stopped before backup or reset",
    );
  }
  if (requiresDisconnectedIntegration && preconditions.integrationState !== "disconnected") {
    throw new DataMaintenanceError(
      "RESET_BLOCKED",
      "Codex integration must be disconnected before application data reset",
    );
  }
}

function validateBackupId(id: string): void {
  if (!/^[a-z0-9][a-z0-9-]{7,63}$/.test(id)) {
    throw new TypeError("Backup ID must be a safe lowercase identifier");
  }
}

function cloneVaultDocument(document: VaultDocument): VaultDocument {
  return {
    ...document,
    keyCheck: { ...document.keyCheck },
    records: Object.fromEntries(
      Object.entries(document.records).map(([id, envelope]) => [id, { ...envelope }]),
    ),
  };
}

async function sha256File(target: string): Promise<BackupFileRecord> {
  const bytes = await readFile(target);
  return {
    fileName: path.basename(target),
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

async function readSmallRegularFile(target: string, maximumBytes: number): Promise<Buffer> {
  const fileStat = await lstat(target);
  if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.size > maximumBytes) {
    throw new TypeError("Backup file is unsafe");
  }
  const bytes = await readFile(target);
  if (bytes.byteLength > maximumBytes) throw new TypeError("Backup file is too large");
  return bytes;
}

function parseBackupFile(value: unknown, expectedFileName: string): BackupFileRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return record["fileName"] === expectedFileName &&
    typeof record["byteLength"] === "number" &&
    Number.isSafeInteger(record["byteLength"]) &&
    record["byteLength"] >= 0 &&
    typeof record["sha256"] === "string" &&
    /^[a-f0-9]{64}$/.test(record["sha256"])
    ? {
        fileName: expectedFileName,
        byteLength: record["byteLength"],
        sha256: record["sha256"],
      }
    : null;
}

function parseBackupManifest(value: unknown): DataBackupManifest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const files = record["files"];
  if (typeof files !== "object" || files === null || Array.isArray(files)) return null;
  const fileRecord = files as Record<string, unknown>;
  const metadataDatabase = parseBackupFile(fileRecord["metadataDatabase"], DATABASE_FILE_NAME);
  const encryptedVault =
    fileRecord["encryptedVault"] === undefined
      ? undefined
      : parseBackupFile(fileRecord["encryptedVault"], VAULT_FILE_NAME);
  if (
    record["formatVersion"] !== BACKUP_FORMAT_VERSION ||
    typeof record["id"] !== "string" ||
    !/^[a-z0-9][a-z0-9-]{7,63}$/.test(record["id"]) ||
    (record["scope"] !== "usage-history" && record["scope"] !== "application") ||
    typeof record["createdAt"] !== "string" ||
    metadataDatabase === null ||
    encryptedVault === null ||
    (record["scope"] === "application" && encryptedVault === undefined)
  ) {
    return null;
  }
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    id: record["id"],
    scope: record["scope"],
    createdAt: record["createdAt"],
    files: {
      metadataDatabase,
      ...(encryptedVault === undefined ? {} : { encryptedVault }),
    },
  };
}

function parseResetJournal(value: unknown): ResetJournal | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return record["version"] === RESET_JOURNAL_VERSION &&
    record["scope"] === "application" &&
    (record["state"] === "prepared" ||
      record["state"] === "commit-intent" ||
      record["state"] === "complete") &&
    typeof record["backupId"] === "string" &&
    /^[a-z0-9][a-z0-9-]{7,63}$/.test(record["backupId"]) &&
    typeof record["backupDirectory"] === "string" &&
    path.isAbsolute(record["backupDirectory"])
    ? {
        version: RESET_JOURNAL_VERSION,
        scope: "application",
        state: record["state"],
        backupId: record["backupId"],
        backupDirectory: record["backupDirectory"],
      }
    : null;
}

export class DataMaintenanceService {
  readonly #database: MetadataDatabase;
  readonly #vaultStore: VaultDocumentStore;
  readonly #backupRoot: string;
  readonly #platform: string;
  readonly #maxBackups: number;
  readonly #now: () => string;
  readonly #createId: () => string;
  readonly #mutex = createAsyncMutex();

  public constructor(options: DataMaintenanceOptions) {
    if (!path.isAbsolute(options.backupRoot) || options.backupRoot.includes("\0")) {
      throw new TypeError("Backup root must be an absolute path");
    }
    const maxBackups = options.maxBackups ?? DEFAULT_MAX_BACKUPS;
    if (!Number.isSafeInteger(maxBackups) || maxBackups < 1 || maxBackups > 100) {
      throw new TypeError("Backup retention must be between 1 and 100 snapshots");
    }
    this.#database = options.database;
    this.#vaultStore = options.vaultStore;
    this.#backupRoot = path.resolve(options.backupRoot);
    this.#platform = options.platform ?? process.platform;
    this.#maxBackups = maxBackups;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#createId = options.createId ?? (() => randomBytes(8).toString("hex"));
  }

  public createBackup(
    scope: DataBackupScope,
    preconditions: DataMaintenancePreconditions,
    signal?: AbortSignal,
  ): Promise<DataBackupResult> {
    return this.#mutex.runExclusive(() => {
      validatePreconditions(preconditions, false);
      return this.#createBackup(scope, signal);
    }, signal);
  }

  public resetUsageHistory(
    preconditions: DataMaintenancePreconditions,
    signal?: AbortSignal,
  ): Promise<DataResetResult> {
    return this.#mutex.runExclusive(async () => {
      validatePreconditions(preconditions, false);
      const snapshot = await this.#createBackup("usage-history", signal);
      throwIfAborted(signal);
      const connection = getConnection(this.#database);
      connection.exec("BEGIN IMMEDIATE");
      try {
        connection.exec(`
          DELETE FROM request_events;
          DELETE FROM routing_decisions;
          DELETE FROM response_token_usage;
        `);
        connection.exec("COMMIT");
      } catch (error) {
        try {
          connection.exec("ROLLBACK");
        } catch {
          // Preserve the original failure; SQLite may already have rolled back.
        }
        throw new DataMaintenanceError("RESET_FAILED", "Usage history reset failed", {
          cause: error,
        });
      }
      return { scope: "usage-history", backup: snapshot };
    }, signal);
  }

  public resetApplication(
    preconditions: DataMaintenancePreconditions,
    signal?: AbortSignal,
  ): Promise<DataResetResult> {
    return this.#mutex.runExclusive(async () => {
      validatePreconditions(preconditions, true);
      const snapshot = await this.#createBackup("application", signal);
      const originalVault = await this.#readBackupVault(snapshot.directory);
      const journal = this.#journalFor(snapshot, "prepared");
      try {
        await this.#writeJournal(journal, signal);
        throwIfAborted(signal);
      } catch (error) {
        await this.#removeJournal().catch(() => undefined);
        throw new DataMaintenanceError("RESET_FAILED", "Application reset could not be prepared", {
          cause: error,
        });
      }

      const connection = getConnection(this.#database);
      try {
        connection.exec("BEGIN IMMEDIATE");
      } catch (error) {
        await this.#removeJournal().catch(() => undefined);
        throw new DataMaintenanceError("RESET_FAILED", "Application reset could not start", {
          cause: error,
        });
      }
      let committed = false;
      try {
        this.#clearApplicationTables();
        await this.#vaultStore.save({ ...cloneVaultDocument(originalVault), records: {} });
        await this.#writeJournal({ ...journal, state: "commit-intent" }, signal);
        connection.exec("COMMIT");
        committed = true;
        await this.#writeJournal({ ...journal, state: "complete" }, signal);
        await this.#removeJournal();
        return { scope: "application", backup: snapshot };
      } catch (error) {
        if (!committed) {
          try {
            connection.exec("ROLLBACK");
          } catch {
            // Preserve the reset failure and attempt vault restoration.
          }
          try {
            await this.#vaultStore.save(originalVault);
            await this.#removeJournal();
          } catch (restoreError) {
            throw new DataMaintenanceError(
              "RESTORE_REQUIRED",
              "Application reset failed and encrypted vault restoration is required",
              { cause: new AggregateError([error, restoreError]) },
            );
          }
          throw new DataMaintenanceError("RESET_FAILED", "Application data reset failed", {
            cause: error,
          });
        }
        throw new DataMaintenanceError(
          "RECOVERY_FAILED",
          "Application data was reset but reset-journal cleanup failed",
          { cause: error },
        );
      }
    }, signal);
  }

  public recoverPendingReset(
    preconditions: DataMaintenancePreconditions,
    signal?: AbortSignal,
  ): Promise<"none" | "restored" | "completed"> {
    return this.#mutex.runExclusive(async () => {
      validatePreconditions(preconditions, true);
      try {
        await ensurePrivateDirectory(this.#backupRoot, {
          platform: this.#platform,
          ...(signal === undefined ? {} : { signal }),
        });
        const journal = await this.#readJournal();
        if (journal === null) return "none";
        if (!this.#isOwnedBackupDirectory(journal.backupId, journal.backupDirectory)) {
          throw new TypeError("Reset journal backup path is invalid");
        }
        if (journal.state === "complete" || this.#applicationTablesAreEmpty()) {
          await this.#removeJournal();
          return "completed";
        }
        const vault = await this.#readBackupVault(journal.backupDirectory);
        throwIfAborted(signal);
        await this.#vaultStore.save(vault);
        await this.#removeJournal();
        return "restored";
      } catch (error) {
        throw new DataMaintenanceError("RECOVERY_FAILED", "Pending reset recovery failed", {
          cause: error,
        });
      }
    }, signal);
  }

  async #createBackup(scope: DataBackupScope, signal: AbortSignal | undefined) {
    throwIfAborted(signal);
    const id = this.#createId();
    const directory = path.join(this.#backupRoot, `${BACKUP_DIRECTORY_PREFIX}${id}`);
    let directoryCreated = false;

    try {
      validateBackupId(id);
      if (!this.#isOwnedBackupDirectory(id, directory)) {
        throw new TypeError("Backup target escaped its private root");
      }
      await ensurePrivateDirectory(this.#backupRoot, {
        platform: this.#platform,
        ...(signal === undefined ? {} : { signal }),
      });
      await withFileOperationRetry(() => mkdir(directory, { recursive: false, mode: 0o700 }), {
        ...(signal === undefined ? {} : { signal }),
      });
      directoryCreated = true;
      await ensurePrivateDirectory(directory, {
        platform: this.#platform,
        ...(signal === undefined ? {} : { signal }),
      });
      const databasePath = path.join(directory, DATABASE_FILE_NAME);
      await backup(getConnection(this.#database), databasePath, {
        rate: 100,
        progress: () => throwIfAborted(signal),
      });
      if (this.#platform !== "win32") await chmod(databasePath, 0o600);
      const metadataDatabase = await sha256File(databasePath);
      let encryptedVault: BackupFileRecord | undefined;
      if (scope === "application") {
        const document = await this.#loadLiveVault();
        const target = path.join(directory, VAULT_FILE_NAME);
        await atomicWriteFile(target, `${JSON.stringify(document)}\n`, {
          platform: this.#platform,
          ...(signal === undefined ? {} : { signal }),
        });
        encryptedVault = await sha256File(target);
      }
      const manifest: DataBackupManifest = {
        formatVersion: BACKUP_FORMAT_VERSION,
        id,
        scope,
        createdAt: this.#now(),
        files: {
          metadataDatabase,
          ...(encryptedVault === undefined ? {} : { encryptedVault }),
        },
      };
      await atomicWriteFile(
        path.join(directory, MANIFEST_FILE_NAME),
        `${JSON.stringify(manifest, null, 2)}\n`,
        { platform: this.#platform, ...(signal === undefined ? {} : { signal }) },
      );
      await this.#pruneBackups(directory);
      return { directory, manifest };
    } catch (error) {
      if (directoryCreated) {
        await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      }
      if (error instanceof DataMaintenanceError) throw error;
      throw new DataMaintenanceError("BACKUP_FAILED", "Application data backup failed", {
        cause: error,
      });
    }
  }

  async #loadLiveVault(): Promise<VaultDocument> {
    const document = parseVaultDocument(await this.#vaultStore.load());
    if (document === null) {
      throw new DataMaintenanceError("BACKUP_FAILED", "Encrypted vault document is unavailable");
    }
    return cloneVaultDocument(document);
  }

  #clearApplicationTables(): void {
    getConnection(this.#database).exec(`
      DELETE FROM request_events;
      DELETE FROM routing_decisions;
      DELETE FROM quota_snapshots;
      DELETE FROM runtime_sessions;
      DELETE FROM accounts;
      DELETE FROM integration_backups;
    `);
  }

  #applicationTablesAreEmpty(): boolean {
    const row = getConnection(this.#database)
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM request_events) +
          (SELECT COUNT(*) FROM routing_decisions) +
          (SELECT COUNT(*) FROM quota_snapshots) +
          (SELECT COUNT(*) FROM runtime_sessions) +
          (SELECT COUNT(*) FROM accounts) +
          (SELECT COUNT(*) FROM integration_backups) AS count`,
      )
      .get();
    return row?.["count"] === 0;
  }

  #journalFor(snapshot: DataBackupResult, state: ResetJournalState): ResetJournal {
    return {
      version: RESET_JOURNAL_VERSION,
      scope: "application",
      state,
      backupId: snapshot.manifest.id,
      backupDirectory: snapshot.directory,
    };
  }

  async #writeJournal(journal: ResetJournal, signal: AbortSignal | undefined): Promise<void> {
    await atomicWriteFile(
      path.join(this.#backupRoot, RESET_JOURNAL_FILE_NAME),
      `${JSON.stringify(journal)}\n`,
      { platform: this.#platform, ...(signal === undefined ? {} : { signal }) },
    );
  }

  async #readJournal(): Promise<ResetJournal | null> {
    const journalPath = path.join(this.#backupRoot, RESET_JOURNAL_FILE_NAME);
    let raw: string;
    try {
      raw = (await readSmallRegularFile(journalPath, 64 * 1024)).toString("utf8");
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return null;
      throw error;
    }
    const parsed = parseResetJournal(JSON.parse(raw) as unknown);
    if (parsed === null) throw new TypeError("Reset journal is invalid");
    return parsed;
  }

  async #removeJournal(): Promise<void> {
    try {
      await withFileOperationRetry(() =>
        unlink(path.join(this.#backupRoot, RESET_JOURNAL_FILE_NAME)),
      );
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") throw error;
    }
  }

  async #readBackupVault(directory: string): Promise<VaultDocument> {
    const manifestRaw = await readSmallRegularFile(
      path.join(directory, MANIFEST_FILE_NAME),
      128 * 1024,
    );
    const manifest = parseBackupManifest(JSON.parse(manifestRaw.toString("utf8")) as unknown);
    if (
      manifest?.scope !== "application" ||
      manifest.files.encryptedVault === undefined ||
      !this.#isOwnedBackupDirectory(manifest.id, directory)
    ) {
      throw new TypeError("Application backup manifest is invalid");
    }
    const vaultPath = path.join(directory, VAULT_FILE_NAME);
    const vaultBytes = await readSmallRegularFile(vaultPath, MAX_BACKUP_DOCUMENT_BYTES);
    const actual = await sha256File(vaultPath);
    if (
      actual.byteLength !== manifest.files.encryptedVault.byteLength ||
      actual.sha256 !== manifest.files.encryptedVault.sha256
    ) {
      throw new TypeError("Encrypted vault backup checksum does not match");
    }
    const document = parseVaultDocument(JSON.parse(vaultBytes.toString("utf8")) as unknown);
    if (document === null) throw new TypeError("Encrypted vault backup is invalid");
    return document;
  }

  async #pruneBackups(currentDirectory: string): Promise<void> {
    const entries = await readdir(this.#backupRoot, { withFileTypes: true });
    const snapshots: { directory: string; createdAt: string; id: string }[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(BACKUP_DIRECTORY_PREFIX)) continue;
      const directory = path.join(this.#backupRoot, entry.name);
      try {
        const manifestRaw = await readSmallRegularFile(
          path.join(directory, MANIFEST_FILE_NAME),
          128 * 1024,
        );
        const manifest = parseBackupManifest(JSON.parse(manifestRaw.toString("utf8")) as unknown);
        if (
          manifest !== null &&
          this.#isOwnedBackupDirectory(manifest.id, directory) &&
          entry.name === `${BACKUP_DIRECTORY_PREFIX}${manifest.id}`
        ) {
          snapshots.push({ directory, createdAt: manifest.createdAt, id: manifest.id });
        }
      } catch {
        // Unknown or partial directories are never deleted by retention.
      }
    }
    snapshots.sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id),
    );
    for (const snapshot of snapshots.slice(this.#maxBackups)) {
      if (snapshot.directory !== currentDirectory) {
        await rm(snapshot.directory, { recursive: true });
      }
    }
  }

  #isOwnedBackupDirectory(id: string, directory: string): boolean {
    return (
      path.dirname(directory) === this.#backupRoot &&
      path.basename(directory) === `${BACKUP_DIRECTORY_PREFIX}${id}`
    );
  }
}
