import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { getConnection, MetadataDatabase, openMetadataDatabase } from "./metadata-database.js";
import type { SchemaMigration } from "./migrations.js";
import { MigrationError } from "./migration-runner.js";

const databases = new Set<MetadataDatabase>();

async function open(
  options: Parameters<typeof openMetadataDatabase>[1] = {},
): Promise<MetadataDatabase> {
  const database = await openMetadataDatabase(":memory:", {
    now: () => "2026-07-21T00:00:00.000Z",
    ...options,
  });
  databases.add(database);
  return database;
}

function tableNames(database: MetadataDatabase): readonly string[] {
  return getConnection(database)
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => {
      if (typeof row["name"] !== "string") throw new TypeError("Invalid table name");
      return row["name"];
    });
}

afterEach(() => {
  for (const database of databases) database.close();
  databases.clear();
});

describe("metadata migrations", () => {
  it("creates the complete current secret-free schema", async () => {
    const database = await open();

    expect(database.schemaVersion).toBe(12);
    expect(tableNames(database)).toEqual([
      "account_model_capabilities",
      "accounts",
      "automatic_routing_policy",
      "integration_backups",
      "quota_snapshots",
      "request_events",
      "response_token_usage",
      "routing_decisions",
      "runtime_sessions",
      "schema_migrations",
    ]);

    const accountColumns = getConnection(database)
      .prepare("PRAGMA table_info(accounts)")
      .all()
      .map((row) => row["name"]);
    expect(accountColumns).not.toEqual(
      expect.arrayContaining(["access_token", "refresh_token", "id_token", "credential", "secret"]),
    );
    expect(accountColumns).toContain("credential_source");
    expect(
      getConnection(database)
        .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([
      {
        version: 1,
        name: "initial-secret-free-metadata",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 2,
        name: "single-global-manual-pin",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 3,
        name: "quota-reset-credit-snapshots",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 4,
        name: "unique-response-anchor-owner",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 5,
        name: "routing-policy-and-response-token-usage",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 6,
        name: "routing-usage-interval-index",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 7,
        name: "classified-routing-operations",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 8,
        name: "account-issue-diagnostics",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 9,
        name: "account-subscription-metadata",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 10,
        name: "account-credential-source",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 11,
        name: "model-aware-automatic-routing",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 12,
        name: "bounded-retry-budgets",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
    ]);
  });

  it("migrates the legacy retry default to bounded request and account budgets", async () => {
    const database = await open({ targetVersion: 11 });
    expect(database.schemaVersion).toBe(11);

    database.migrateTo(12);

    expect(
      getConnection(database)
        .prepare(
          "SELECT max_retry_attempts, max_retry_attempts_per_account FROM automatic_routing_policy WHERE singleton_id = 1",
        )
        .get(),
    ).toEqual({ max_retry_attempts: 20, max_retry_attempts_per_account: 3 });
  });

  it("enforces foreign-key integrity for metadata writes", async () => {
    const database = await open();
    const connection = getConnection(database);

    expect(() =>
      connection
        .prepare(
          `INSERT INTO quota_snapshots
            (account_id, windows_json, captured_at, stale_after)
           VALUES (?, '[]', ?, ?)`,
        )
        .run(
          "018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e31",
          "2026-07-21T00:00:00.000Z",
          "2026-07-21T01:00:00.000Z",
        ),
    ).toThrow();
  });

  it("rolls back to version zero and can upgrade again", async () => {
    const database = await open();

    database.migrateTo(0);
    expect(database.schemaVersion).toBe(0);
    expect(tableNames(database)).toEqual(["schema_migrations"]);

    database.migrateTo(6);
    expect(database.schemaVersion).toBe(6);
    expect(tableNames(database)).toContain("accounts");
  });

  it("rolls back a failed migration step without partial schema or history", () => {
    const migrations: readonly SchemaMigration[] = [
      {
        version: 1,
        name: "failing-step",
        up(connection) {
          connection.exec("CREATE TABLE partial_state (id INTEGER PRIMARY KEY) STRICT");
          connection.exec("THIS IS NOT VALID SQL");
        },
        down(connection) {
          connection.exec("DROP TABLE IF EXISTS partial_state");
        },
      },
    ];

    const connection = new DatabaseSync(":memory:");
    const database = new MetadataDatabase(connection, migrations, () => "2026-07-21T00:00:00.000Z");
    databases.add(database);

    expect(() => database.migrateTo(1)).toThrow(MigrationError);
    expect(
      connection.prepare("SELECT name FROM sqlite_schema WHERE name = 'partial_state'").get(),
    ).toBeUndefined();
    expect(connection.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get()).toEqual({
      count: 0,
    });
  });

  it("fails closed when migration history is newer than this application", () => {
    const connection = new DatabaseSync(":memory:");
    connection.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      ) STRICT;
      INSERT INTO schema_migrations VALUES (99, 'future', '2026-07-21T00:00:00.000Z');
    `);

    try {
      const database = new MetadataDatabase(connection, [], () => "2026-07-21T00:00:00.000Z");
      databases.add(database);
      expect(() => database.migrateTo(0)).toThrow(
        expect.objectContaining({ code: "DATABASE_TOO_NEW" }),
      );
    } catch (error) {
      connection.close();
      throw error;
    }
  });

  it("rejects non-contiguous migration plans before applying them", async () => {
    const invalidPlan: readonly SchemaMigration[] = [
      {
        version: 2,
        name: "skipped-version",
        up() {},
        down() {},
      },
    ];

    await expect(open({ migrations: invalidPlan, targetVersion: 0 })).rejects.toEqual(
      expect.objectContaining({ code: "INVALID_MIGRATION_PLAN" }),
    );
  });
});
