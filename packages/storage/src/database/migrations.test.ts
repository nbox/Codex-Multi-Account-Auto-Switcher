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

it("sets eight hours only for the untouched initial recovery policy", async () => {
  const fresh = await open();
  expect(
    getConnection(fresh).prepare("SELECT recovery_timeout_ms FROM automatic_routing_policy").get(),
  ).toEqual({ recovery_timeout_ms: 28_800_000 });
  const saved = await open({ targetVersion: 18 });
  getConnection(saved).exec(
    "UPDATE automatic_routing_policy SET updated_at = '2026-11-12T00:00:00.000Z', recovery_timeout_ms = 600000",
  );
  saved.migrateTo(19);
  expect(
    getConnection(saved).prepare("SELECT recovery_timeout_ms FROM automatic_routing_policy").get(),
  ).toEqual({ recovery_timeout_ms: 600_000 });
});

describe("metadata migrations", () => {
  it("creates the complete current secret-free schema", async () => {
    const database = await open();

    expect(database.schemaVersion).toBe(21);
    expect(tableNames(database)).toEqual([
      "account_model_capabilities",
      "accounts",
      "automatic_routing_policy",
      "continuation_deny_fences",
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
    expect(accountColumns).toContain("routing_priority");
    expect(accountColumns).toContain("provider_account_id");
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
      {
        version: 13,
        name: "account-routing-priority",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 14,
        name: "workspace-scoped-accounts-and-free-first-routing",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 15,
        name: "long-lived-recovery-policy",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 16,
        name: "provider-scoped-account-identity",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 17,
        name: "expanded-long-lived-recovery-bounds",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 18,
        name: "continuation-rebuild-deny-fences",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 19,
        name: "eight-hour-default-recovery",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 20,
        name: "twelve-hour-recovery-bounds",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
      {
        version: 21,
        name: "pool-retry-interval",
        applied_at: "2026-07-21T00:00:00.000Z",
      },
    ]);
  });

  it("keeps legacy workspace scope as a fallback until the credential is reconciled", async () => {
    const database = await open({ targetVersion: 15 });
    const connection = getConnection(database);
    connection
      .prepare(
        `INSERT INTO accounts
          (id, email, normalized_email, workspace_id, status, enabled, manually_pinned,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ready', 1, 0, ?, ?)`,
      )
      .run(
        "00000000-0000-4000-8000-000000000016",
        "scoped@example.com",
        "scoped@example.com",
        "legacy-workspace",
        "2026-07-21T00:00:00.000Z",
        "2026-07-21T00:00:00.000Z",
      );

    database.migrateTo(16);

    expect(
      connection
        .prepare("SELECT provider_account_id FROM accounts WHERE email = ?")
        .get("scoped@example.com"),
    ).toEqual({ provider_account_id: null });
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

  it("migrates the previous default recovery budget to the long-lived defaults", async () => {
    const database = await open({ targetVersion: 14 });
    expect(database.schemaVersion).toBe(14);

    database.migrateTo(15);

    expect(
      getConnection(database)
        .prepare(
          "SELECT max_retry_attempts, max_retry_attempts_per_account, recovery_timeout_ms, retry_interval_ms FROM automatic_routing_policy WHERE singleton_id = 1",
        )
        .get(),
    ).toEqual({
      max_retry_attempts: 100,
      max_retry_attempts_per_account: 5,
      recovery_timeout_ms: 600_000,
      retry_interval_ms: 5_000,
    });
  });

  it("widens long-lived recovery bounds without changing existing policy values", async () => {
    const database = await open({ targetVersion: 16 });
    const connection = getConnection(database);
    connection
      .prepare(
        `UPDATE automatic_routing_policy
            SET max_retry_attempts = 200,
                max_retry_attempts_per_account = 10,
                recovery_timeout_ms = 1800000
          WHERE singleton_id = 1`,
      )
      .run();

    database.migrateTo(17);

    expect(
      connection
        .prepare(
          "SELECT max_retry_attempts, max_retry_attempts_per_account, recovery_timeout_ms FROM automatic_routing_policy WHERE singleton_id = 1",
        )
        .get(),
    ).toEqual({
      max_retry_attempts: 200,
      max_retry_attempts_per_account: 10,
      recovery_timeout_ms: 1_800_000,
    });
    expect(() =>
      connection
        .prepare(
          "UPDATE automatic_routing_policy SET max_retry_attempts = 5000 WHERE singleton_id = 1",
        )
        .run(),
    ).not.toThrow();
    expect(() =>
      connection
        .prepare(
          "UPDATE automatic_routing_policy SET recovery_timeout_ms = 28800000 WHERE singleton_id = 1",
        )
        .run(),
    ).not.toThrow();
  });

  it("preserves saved recovery settings and only clamps new values on downgrade", async () => {
    const database = await open({ targetVersion: 19 });
    const connection = getConnection(database);
    const update = connection.prepare(`UPDATE automatic_routing_policy
      SET max_retry_attempts = ?, recovery_timeout_ms = ?, retry_interval_ms = 15000,
          account_pool_mode = 'free-first', updated_at = '2026-12-11T00:00:00.000Z'`);
    const current = connection.prepare(
      "SELECT * FROM automatic_routing_policy WHERE singleton_id = 1",
    );
    update.run(5_000, 28_800_000);
    const before = current.get();
    database.migrateTo(20);
    expect(current.get()).toEqual(before);
    update.run(10_000, 43_200_000);
    expect(current.get()).toMatchObject({
      max_retry_attempts: 10_000,
      recovery_timeout_ms: 43_200_000,
    });
    expect(() => update.run(10_001, 43_200_000)).toThrow();
    expect(() => update.run(10_000, 43_200_001)).toThrow();
    database.migrateTo(19);
    expect(current.get()).toEqual(before);
  });

  it("adds a normal routing priority to existing accounts", async () => {
    const database = await open({ targetVersion: 12 });
    const connection = getConnection(database);
    connection
      .prepare(
        `INSERT INTO accounts
          (id, email, normalized_email, status, enabled, manually_pinned, created_at, updated_at)
         VALUES (?, ?, ?, 'ready', 1, 0, ?, ?)`,
      )
      .run(
        "00000000-0000-4000-8000-000000000013",
        "priority@example.com",
        "priority@example.com",
        "2026-07-21T00:00:00.000Z",
        "2026-07-21T00:00:00.000Z",
      );

    database.migrateTo(13);

    expect(
      connection
        .prepare("SELECT routing_priority FROM accounts WHERE email = ?")
        .get("priority@example.com"),
    ).toEqual({ routing_priority: 3 });
  });

  it("refuses to downgrade when workspace-scoped accounts share an email", async () => {
    const database = await open();
    const connection = getConnection(database);
    const timestamp = "2026-07-21T00:00:00.000Z";

    for (const [id, workspaceId] of [
      ["00000000-0000-4000-8000-000000000014", "personal"],
      ["00000000-0000-4000-8000-000000000015", "team"],
    ] as const) {
      connection
        .prepare(
          `INSERT INTO accounts
            (id, email, normalized_email, workspace_id, status, enabled, manually_pinned,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, 'ready', 1, 0, ?, ?)`,
        )
        .run(id, "shared@example.com", "shared@example.com", workspaceId, timestamp, timestamp);
    }

    let failure: unknown;
    try {
      database.migrateTo(13);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(MigrationError);
    if (!(failure instanceof MigrationError)) throw new Error("Expected migration failure");
    expect(failure.code).toBe("MIGRATION_FAILED");
    expect(failure.cause).toBeInstanceOf(Error);
    if (!(failure.cause instanceof Error)) throw new Error("Expected migration cause");
    expect(failure.cause.message).toBe(
      "Cannot downgrade account schema while multiple workspace-scoped accounts share an email",
    );
    expect(database.schemaVersion).toBe(14);
    expect(
      connection
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = ?")
        .get("accounts_identity_scope"),
    ).toBeDefined();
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
