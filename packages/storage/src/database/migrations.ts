import type { DatabaseSync } from "node:sqlite";

export interface SchemaMigration {
  readonly version: number;
  readonly name: string;
  up(database: DatabaseSync): void;
  down(database: DatabaseSync): void;
}

const INITIAL_SCHEMA = `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    normalized_email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT,
    plan TEXT,
    workspace_id TEXT,
    workspace_name TEXT,
    status TEXT NOT NULL CHECK (status IN (
      'unknown', 'ready', 'refreshing', 'cooldown', 'quota-exhausted',
      'reauth-required', 'disabled', 'error'
    )),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    manually_pinned INTEGER NOT NULL CHECK (manually_pinned IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_authenticated_at TEXT,
    last_successful_request_at TEXT,
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
  ) STRICT;
  CREATE TABLE quota_snapshots (
    id INTEGER PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    model_family TEXT,
    windows_json TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    stale_after TEXT NOT NULL
  ) STRICT;
  CREATE INDEX quota_snapshots_account_time
    ON quota_snapshots(account_id, captured_at DESC);

  CREATE TABLE runtime_sessions (
    id TEXT PRIMARY KEY,
    client_kind TEXT NOT NULL CHECK (client_kind IN (
      'desktop', 'cli', 'compatible-client', 'unknown'
    )),
    account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    conversation_key TEXT,
    previous_response_id TEXT,
    replay_barriers_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    last_activity_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
  ) STRICT;

  CREATE TABLE routing_decisions (
    id INTEGER PRIMARY KEY,
    request_id TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    strategy TEXT NOT NULL CHECK (strategy IN (
      'manual', 'sticky', 'quota-aware', 'round-robin', 'active-first'
    )),
    reason TEXT NOT NULL,
    alternatives_json TEXT NOT NULL,
    decided_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX routing_decisions_request ON routing_decisions(request_id, id);

  CREATE TABLE request_events (
    id INTEGER PRIMARY KEY,
    request_id TEXT NOT NULL,
    session_id TEXT REFERENCES runtime_sessions(id) ON DELETE SET NULL,
    account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    reason_code TEXT
  ) STRICT;
  CREATE INDEX request_events_request ON request_events(request_id, id);

  CREATE TABLE integration_backups (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    backup_path TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL,
    restored_at TEXT
  ) STRICT;
`;

const DROP_INITIAL_SCHEMA = `
  DROP TABLE IF EXISTS integration_backups;
  DROP TABLE IF EXISTS request_events;
  DROP TABLE IF EXISTS routing_decisions;
  DROP TABLE IF EXISTS runtime_sessions;
  DROP TABLE IF EXISTS quota_snapshots;
  DROP TABLE IF EXISTS accounts;
`;

export const metadataMigrations: readonly SchemaMigration[] = [
  {
    version: 1,
    name: "initial-secret-free-metadata",
    up(database) {
      database.exec(INITIAL_SCHEMA);
    },
    down(database) {
      database.exec(DROP_INITIAL_SCHEMA);
    },
  },
  {
    version: 2,
    name: "single-global-manual-pin",
    up(database) {
      database.exec(`
        CREATE UNIQUE INDEX accounts_single_manual_pin
          ON accounts(manually_pinned) WHERE manually_pinned = 1;
      `);
    },
    down(database) {
      database.exec("DROP INDEX IF EXISTS accounts_single_manual_pin");
    },
  },
  {
    version: 3,
    name: "quota-reset-credit-snapshots",
    up(database) {
      database.exec("ALTER TABLE quota_snapshots ADD COLUMN reset_credits_json TEXT");
    },
    down(database) {
      database.exec("ALTER TABLE quota_snapshots DROP COLUMN reset_credits_json");
    },
  },
  {
    version: 4,
    name: "unique-response-anchor-owner",
    up(database) {
      database.exec(`
        CREATE UNIQUE INDEX runtime_sessions_previous_response
          ON runtime_sessions(previous_response_id) WHERE previous_response_id IS NOT NULL;
      `);
    },
    down(database) {
      database.exec("DROP INDEX IF EXISTS runtime_sessions_previous_response");
    },
  },
];
