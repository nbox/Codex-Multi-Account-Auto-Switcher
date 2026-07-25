import { DatabaseSync } from "node:sqlite";
import { chmod, lstat } from "node:fs/promises";
import path from "node:path";

import {
  ensurePrivateDirectory,
  UnsafeFilePathError,
  withFileOperationRetry,
} from "@codex-switcher/platform-node";

import { metadataMigrations, type SchemaMigration } from "./migrations.js";
import { migrateDatabase } from "./migration-runner.js";

const connections = new WeakMap<MetadataDatabase, DatabaseSync>();

export interface OpenMetadataDatabaseOptions {
  readonly targetVersion?: number;
  readonly now?: () => string;
  readonly migrations?: readonly SchemaMigration[];
  readonly signal?: AbortSignal;
}

export class MetadataDatabase {
  readonly #migrations: readonly SchemaMigration[];
  readonly #now: () => string;
  #closed = false;

  public constructor(
    connection: DatabaseSync,
    migrations: readonly SchemaMigration[],
    now: () => string,
  ) {
    connections.set(this, connection);
    this.#migrations = migrations;
    this.#now = now;
  }

  public get schemaVersion(): number {
    const row = getConnection(this)
      .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations")
      .get();
    if (typeof row?.["version"] !== "number") {
      throw new TypeError("Metadata schema version is invalid");
    }
    return row["version"];
  }

  public migrateTo(targetVersion: number): void {
    migrateDatabase(getConnection(this), this.#migrations, targetVersion, this.#now);
  }

  public close(): void {
    if (this.#closed) return;
    getConnection(this).close();
    this.#closed = true;
  }
}

export function getConnection(database: MetadataDatabase): DatabaseSync {
  const connection = connections.get(database);
  if (connection === undefined) {
    throw new TypeError("Unknown metadata database handle");
  }
  return connection;
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

async function assertSafeDatabasePath(databasePath: string, signal?: AbortSignal): Promise<void> {
  if (
    databasePath.includes("\0") ||
    databasePath.trim().length === 0 ||
    !path.isAbsolute(databasePath)
  ) {
    throw new UnsafeFilePathError("Database path must be a non-empty absolute path");
  }
  await ensurePrivateDirectory(path.dirname(databasePath), {
    ...(signal === undefined ? {} : { signal }),
  });
  try {
    const stat = await withFileOperationRetry(() => lstat(databasePath), {
      ...(signal === undefined ? {} : { signal }),
    });
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new UnsafeFilePathError("Database path must be a regular file");
    }
    if (process.platform !== "win32") {
      await withFileOperationRetry(() => chmod(databasePath, 0o600), {
        ...(signal === undefined ? {} : { signal }),
      });
    }
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
  }
}

async function hardenDatabaseFiles(databasePath: string, signal?: AbortSignal): Promise<void> {
  if (process.platform === "win32") return;
  for (const candidate of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
    try {
      await withFileOperationRetry(() => chmod(candidate, 0o600), {
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") throw error;
    }
  }
}

export async function openMetadataDatabase(
  databasePath: string,
  options: OpenMetadataDatabaseOptions = {},
): Promise<MetadataDatabase> {
  if (databasePath !== ":memory:") {
    await assertSafeDatabasePath(databasePath, options.signal);
  }
  const migrations = options.migrations ?? metadataMigrations;
  const now = options.now ?? (() => new Date().toISOString());
  const connection = new DatabaseSync(databasePath, {
    allowExtension: false,
    enableDoubleQuotedStringLiterals: false,
    enableForeignKeyConstraints: true,
    timeout: 5_000,
  });

  try {
    connection.exec("PRAGMA trusted_schema = OFF");
    connection.exec("PRAGMA synchronous = FULL");
    if (databasePath !== ":memory:") {
      connection.exec("PRAGMA journal_mode = WAL");
    }
    const database = new MetadataDatabase(connection, migrations, now);
    database.migrateTo(options.targetVersion ?? migrations.length);
    if (databasePath !== ":memory:") {
      await hardenDatabaseFiles(databasePath, options.signal);
    }
    return database;
  } catch (error) {
    connection.close();
    throw error;
  }
}
