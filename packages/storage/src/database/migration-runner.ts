import type { DatabaseSync } from "node:sqlite";

import type { SchemaMigration } from "./migrations.js";

interface AppliedMigrationRow {
  readonly version: number;
  readonly name: string;
}

export type MigrationErrorCode =
  | "INVALID_MIGRATION_PLAN"
  | "INVALID_TARGET_VERSION"
  | "MIGRATION_HISTORY_INVALID"
  | "DATABASE_TOO_NEW"
  | "MIGRATION_FAILED";

export class MigrationError extends Error {
  public constructor(
    public readonly code: MigrationErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MigrationError";
  }
}

function bootstrapMigrationTable(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY CHECK (version > 0),
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);
}

function validateMigrationPlan(migrations: readonly SchemaMigration[]): void {
  for (const [index, migration] of migrations.entries()) {
    const expectedVersion = index + 1;
    if (
      migration.version !== expectedVersion ||
      migration.name.trim().length === 0 ||
      !Number.isSafeInteger(migration.version)
    ) {
      throw new MigrationError(
        "INVALID_MIGRATION_PLAN",
        `Migration plan must contain contiguous named versions starting at 1; expected ${expectedVersion}`,
      );
    }
  }
}

function readAppliedMigrations(database: DatabaseSync): readonly AppliedMigrationRow[] {
  const rows = database
    .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
    .all();
  return rows.map((row) => {
    if (typeof row["version"] !== "number" || typeof row["name"] !== "string") {
      throw new MigrationError("MIGRATION_HISTORY_INVALID", "Migration history has invalid values");
    }
    return { version: row["version"], name: row["name"] };
  });
}

function validateAppliedHistory(
  applied: readonly AppliedMigrationRow[],
  migrations: readonly SchemaMigration[],
): void {
  for (const [index, row] of applied.entries()) {
    const expectedVersion = index + 1;
    if (row.version > migrations.length) {
      throw new MigrationError(
        "DATABASE_TOO_NEW",
        `Database schema version ${row.version} is newer than supported version ${migrations.length}`,
      );
    }
    const migration = migrations[index];
    if (row.version !== expectedVersion || migration === undefined || row.name !== migration.name) {
      throw new MigrationError(
        "MIGRATION_HISTORY_INVALID",
        `Migration history is inconsistent at version ${row.version}`,
      );
    }
  }
}

function inImmediateTransaction(database: DatabaseSync, operation: () => void): void {
  database.exec("BEGIN IMMEDIATE");
  try {
    operation();
    database.exec("COMMIT");
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // Preserve the migration failure that caused rollback.
    }
    throw error;
  }
}

export function migrateDatabase(
  database: DatabaseSync,
  migrations: readonly SchemaMigration[],
  targetVersion: number,
  now: () => string,
): void {
  validateMigrationPlan(migrations);
  if (
    !Number.isSafeInteger(targetVersion) ||
    targetVersion < 0 ||
    targetVersion > migrations.length
  ) {
    throw new MigrationError(
      "INVALID_TARGET_VERSION",
      `Target schema version ${targetVersion} is not supported`,
    );
  }

  bootstrapMigrationTable(database);
  const applied = readAppliedMigrations(database);
  validateAppliedHistory(applied, migrations);
  let currentVersion = applied.length;

  try {
    while (currentVersion < targetVersion) {
      const migration = migrations[currentVersion];
      if (migration === undefined) {
        throw new MigrationError("INVALID_MIGRATION_PLAN", "Missing forward migration");
      }
      inImmediateTransaction(database, () => {
        migration.up(database);
        database
          .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
          .run(migration.version, migration.name, now());
      });
      currentVersion = migration.version;
    }

    while (currentVersion > targetVersion) {
      const migration = migrations[currentVersion - 1];
      if (migration === undefined) {
        throw new MigrationError("INVALID_MIGRATION_PLAN", "Missing rollback migration");
      }
      inImmediateTransaction(database, () => {
        migration.down(database);
        database.prepare("DELETE FROM schema_migrations WHERE version = ?").run(migration.version);
      });
      currentVersion -= 1;
    }
  } catch (error) {
    if (error instanceof MigrationError) throw error;
    throw new MigrationError(
      "MIGRATION_FAILED",
      `Failed to migrate metadata database from version ${currentVersion} to ${targetVersion}`,
      { cause: error },
    );
  }
}
