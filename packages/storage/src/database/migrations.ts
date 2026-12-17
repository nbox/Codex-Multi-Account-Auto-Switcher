import type { DatabaseSync } from "node:sqlite";

export interface SchemaMigration {
  readonly version: number;
  readonly name: string;
  up(database: DatabaseSync): void;
  down(database: DatabaseSync): void;
}

// SQLite cannot alter an existing CHECK constraint in place. Both directions
// preserve the policy row and its account references; downgrade clamps only
// values the previous schema cannot store.
function rebuildRecoveryPolicyV20(database: DatabaseSync, expanding: boolean): void {
  const maxAttempts = expanding ? 10_000 : 5_000;
  const maxTimeoutMs = expanding ? 43_200_000 : 28_800_000;
  database.exec(`
    ALTER TABLE automatic_routing_policy RENAME TO automatic_routing_policy_old_bounds;
    CREATE TABLE automatic_routing_policy (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
      active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL,
      account_pool_mode TEXT NOT NULL DEFAULT 'compatible'
        CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'free-first', 'custom')),
      custom_account_ids_json TEXT NOT NULL DEFAULT '[]',
      require_model_compatibility INTEGER NOT NULL DEFAULT 1 CHECK (require_model_compatibility IN (0, 1)),
      retry_transient_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_transient_errors IN (0, 1)),
      retry_capacity_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1)),
      max_retry_attempts INTEGER NOT NULL DEFAULT 100 CHECK (max_retry_attempts BETWEEN 1 AND ${maxAttempts}),
      max_retry_attempts_per_account INTEGER NOT NULL DEFAULT 5
        CHECK (max_retry_attempts_per_account BETWEEN 1 AND 10),
      recovery_timeout_ms INTEGER NOT NULL DEFAULT 600000
        CHECK (recovery_timeout_ms BETWEEN 30000 AND ${maxTimeoutMs}),
      retry_interval_ms INTEGER NOT NULL DEFAULT 5000
        CHECK (retry_interval_ms BETWEEN 1000 AND 15000)
    ) STRICT;
    INSERT INTO automatic_routing_policy
      (singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
       account_pool_mode, custom_account_ids_json, require_model_compatibility,
       retry_transient_errors, retry_capacity_errors, max_retry_attempts,
       max_retry_attempts_per_account, recovery_timeout_ms, retry_interval_ms)
    SELECT singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
           account_pool_mode, custom_account_ids_json, require_model_compatibility,
           retry_transient_errors, retry_capacity_errors, MIN(max_retry_attempts, ${maxAttempts}),
           max_retry_attempts_per_account, MIN(recovery_timeout_ms, ${maxTimeoutMs}), retry_interval_ms
      FROM automatic_routing_policy_old_bounds;
    DROP TABLE automatic_routing_policy_old_bounds;
  `);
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
  {
    version: 5,
    name: "routing-policy-and-response-token-usage",
    up(database) {
      database.exec(`
        CREATE TABLE automatic_routing_policy (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
          active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        INSERT INTO automatic_routing_policy
          (singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at)
        VALUES (1, 'active-first', NULL, NULL, '1970-01-01T00:00:00.000Z');

        CREATE TABLE response_token_usage (
          request_id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          captured_at TEXT NOT NULL,
          input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
          cached_input_tokens INTEGER NOT NULL CHECK (
            cached_input_tokens >= 0 AND cached_input_tokens <= input_tokens
          ),
          output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
          reasoning_output_tokens INTEGER NOT NULL CHECK (
            reasoning_output_tokens >= 0 AND reasoning_output_tokens <= output_tokens
          ),
          total_tokens INTEGER NOT NULL CHECK (
            total_tokens >= input_tokens + output_tokens
          )
        ) STRICT;
        CREATE INDEX response_token_usage_time
          ON response_token_usage(captured_at, request_id);
        CREATE INDEX response_token_usage_account_time
          ON response_token_usage(account_id, captured_at);
      `);
    },
    down(database) {
      database.exec(`
        DROP TABLE IF EXISTS response_token_usage;
        DROP TABLE IF EXISTS automatic_routing_policy;
      `);
    },
  },
  {
    version: 6,
    name: "routing-usage-interval-index",
    up(database) {
      database.exec(`
        CREATE INDEX request_events_kind_time_request
          ON request_events(kind, occurred_at, request_id);
      `);
    },
    down(database) {
      database.exec("DROP INDEX IF EXISTS request_events_kind_time_request");
    },
  },
  {
    version: 7,
    name: "classified-routing-operations",
    up(database) {
      database.exec(`
        ALTER TABLE request_events ADD COLUMN operation_kind TEXT
          CHECK (
            operation_kind IS NULL OR operation_kind IN (
              'user-generation',
              'service-compact',
              'service-prewarm',
              'unknown'
            )
          );
        CREATE INDEX request_events_operation_time_request
          ON request_events(operation_kind, kind, occurred_at, request_id);
      `);
    },
    down(database) {
      database.exec(`
        DROP INDEX IF EXISTS request_events_operation_time_request;
        ALTER TABLE request_events DROP COLUMN operation_kind;
      `);
    },
  },
  {
    version: 8,
    name: "account-issue-diagnostics",
    up(database) {
      database.exec("ALTER TABLE accounts ADD COLUMN issue_json TEXT");
    },
    down(database) {
      database.exec("ALTER TABLE accounts DROP COLUMN issue_json");
    },
  },
  {
    version: 9,
    name: "account-subscription-metadata",
    up(database) {
      database.exec(`
        ALTER TABLE accounts ADD COLUMN auth_provider TEXT;
        ALTER TABLE accounts ADD COLUMN email_verified INTEGER
          CHECK (email_verified IS NULL OR email_verified IN (0, 1));
        ALTER TABLE accounts ADD COLUMN mfa_required INTEGER
          CHECK (mfa_required IS NULL OR mfa_required IN (0, 1));
        ALTER TABLE accounts ADD COLUMN subscription_started_at TEXT;
        ALTER TABLE accounts ADD COLUMN subscription_active_until TEXT;
        ALTER TABLE accounts ADD COLUMN subscription_last_checked_at TEXT;
        ALTER TABLE accounts ADD COLUMN workspace_role TEXT;
      `);
    },
    down(database) {
      database.exec(`
        ALTER TABLE accounts DROP COLUMN workspace_role;
        ALTER TABLE accounts DROP COLUMN subscription_last_checked_at;
        ALTER TABLE accounts DROP COLUMN subscription_active_until;
        ALTER TABLE accounts DROP COLUMN subscription_started_at;
        ALTER TABLE accounts DROP COLUMN mfa_required;
        ALTER TABLE accounts DROP COLUMN email_verified;
        ALTER TABLE accounts DROP COLUMN auth_provider;
      `);
    },
  },
  {
    version: 10,
    name: "account-credential-source",
    up(database) {
      database.exec(`
        ALTER TABLE accounts ADD COLUMN credential_source TEXT
          CHECK (credential_source IS NULL OR credential_source IN ('codex-auth-file', 'sub2api-oauth'));
      `);
    },
    down(database) {
      database.exec("ALTER TABLE accounts DROP COLUMN credential_source");
    },
  },
  {
    version: 11,
    name: "model-aware-automatic-routing",
    up(database) {
      database.exec(`
        ALTER TABLE automatic_routing_policy ADD COLUMN account_pool_mode TEXT NOT NULL
          DEFAULT 'compatible'
          CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'custom'));
        ALTER TABLE automatic_routing_policy ADD COLUMN custom_account_ids_json TEXT NOT NULL
          DEFAULT '[]';
        ALTER TABLE automatic_routing_policy ADD COLUMN require_model_compatibility INTEGER NOT NULL
          DEFAULT 1 CHECK (require_model_compatibility IN (0, 1));
        ALTER TABLE automatic_routing_policy ADD COLUMN retry_transient_errors INTEGER NOT NULL
          DEFAULT 1 CHECK (retry_transient_errors IN (0, 1));
        ALTER TABLE automatic_routing_policy ADD COLUMN retry_capacity_errors INTEGER NOT NULL
          DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1));
        ALTER TABLE automatic_routing_policy ADD COLUMN max_retry_attempts INTEGER NOT NULL
          DEFAULT 6 CHECK (max_retry_attempts BETWEEN 1 AND 6);

        CREATE TABLE account_model_capabilities (
          account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('supported', 'unsupported')),
          source TEXT NOT NULL CHECK (source IN ('live-catalog', 'observed-rejection')),
          observed_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          provider_code TEXT,
          PRIMARY KEY (account_id, model)
        ) STRICT;
        CREATE INDEX account_model_capabilities_expiry
          ON account_model_capabilities(expires_at);
      `);
    },
    down(database) {
      database.exec(`
        DROP INDEX IF EXISTS account_model_capabilities_expiry;
        DROP TABLE IF EXISTS account_model_capabilities;
        ALTER TABLE automatic_routing_policy DROP COLUMN max_retry_attempts;
        ALTER TABLE automatic_routing_policy DROP COLUMN retry_capacity_errors;
        ALTER TABLE automatic_routing_policy DROP COLUMN retry_transient_errors;
        ALTER TABLE automatic_routing_policy DROP COLUMN require_model_compatibility;
        ALTER TABLE automatic_routing_policy DROP COLUMN custom_account_ids_json;
        ALTER TABLE automatic_routing_policy DROP COLUMN account_pool_mode;
      `);
    },
  },
  {
    version: 12,
    name: "bounded-retry-budgets",
    up(database) {
      database.exec(`
        ALTER TABLE automatic_routing_policy RENAME TO automatic_routing_policy_legacy;
        CREATE TABLE automatic_routing_policy (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
          active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL,
          account_pool_mode TEXT NOT NULL DEFAULT 'compatible'
            CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'custom')),
          custom_account_ids_json TEXT NOT NULL DEFAULT '[]',
          require_model_compatibility INTEGER NOT NULL DEFAULT 1 CHECK (require_model_compatibility IN (0, 1)),
          retry_transient_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_transient_errors IN (0, 1)),
          retry_capacity_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1)),
          max_retry_attempts INTEGER NOT NULL DEFAULT 20 CHECK (max_retry_attempts BETWEEN 1 AND 50),
          max_retry_attempts_per_account INTEGER NOT NULL DEFAULT 3
            CHECK (max_retry_attempts_per_account BETWEEN 1 AND 5)
        ) STRICT;
        INSERT INTO automatic_routing_policy
          (singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
           account_pool_mode, custom_account_ids_json, require_model_compatibility,
           retry_transient_errors, retry_capacity_errors, max_retry_attempts,
           max_retry_attempts_per_account)
        SELECT singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
               account_pool_mode, custom_account_ids_json, require_model_compatibility,
               retry_transient_errors, retry_capacity_errors,
               CASE
                 WHEN max_retry_attempts = 6 THEN 20
                 WHEN max_retry_attempts BETWEEN 1 AND 5 THEN max_retry_attempts
                 ELSE 20
               END,
               3
          FROM automatic_routing_policy_legacy;
        DROP TABLE automatic_routing_policy_legacy;
      `);
    },
    down(database) {
      database.exec(`
        ALTER TABLE automatic_routing_policy RENAME TO automatic_routing_policy_bounded;
        CREATE TABLE automatic_routing_policy (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
          active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL,
          account_pool_mode TEXT NOT NULL DEFAULT 'compatible'
          CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'custom')),
          custom_account_ids_json TEXT NOT NULL DEFAULT '[]',
          require_model_compatibility INTEGER NOT NULL DEFAULT 1 CHECK (require_model_compatibility IN (0, 1)),
          retry_transient_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_transient_errors IN (0, 1)),
          retry_capacity_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1)),
          max_retry_attempts INTEGER NOT NULL DEFAULT 6 CHECK (max_retry_attempts BETWEEN 1 AND 6)
        ) STRICT;
        INSERT INTO automatic_routing_policy
          (singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
           account_pool_mode, custom_account_ids_json, require_model_compatibility,
           retry_transient_errors, retry_capacity_errors, max_retry_attempts)
        SELECT singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
               account_pool_mode, custom_account_ids_json, require_model_compatibility,
               retry_transient_errors, retry_capacity_errors,
               CASE WHEN max_retry_attempts BETWEEN 1 AND 6 THEN max_retry_attempts ELSE 6 END
          FROM automatic_routing_policy_bounded;
        DROP TABLE automatic_routing_policy_bounded;
      `);
    },
  },
  {
    version: 13,
    name: "account-routing-priority",
    up(database) {
      database.exec(`
        ALTER TABLE accounts ADD COLUMN routing_priority INTEGER NOT NULL
          DEFAULT 3 CHECK (routing_priority BETWEEN 1 AND 5);
      `);
    },
    down(database) {
      database.exec("ALTER TABLE accounts DROP COLUMN routing_priority");
    },
  },
  {
    version: 14,
    name: "workspace-scoped-accounts-and-free-first-routing",
    up(database) {
      // SQLite cannot remove the column-level UNIQUE constraint in place. Rebuild
      // the metadata tables in one transaction so existing foreign-key data and
      // routing state remain intact while the account identity becomes
      // (normalized email, workspace scope).
      database.exec(`
        DROP INDEX IF EXISTS accounts_legacy_email_unique;
        CREATE TEMP TABLE _accounts_backup AS SELECT * FROM accounts;
        CREATE TEMP TABLE _quota_snapshots_backup AS SELECT * FROM quota_snapshots;
        CREATE TEMP TABLE _runtime_sessions_backup AS SELECT * FROM runtime_sessions;
        CREATE TEMP TABLE _routing_decisions_backup AS SELECT * FROM routing_decisions;
        CREATE TEMP TABLE _request_events_backup AS SELECT * FROM request_events;
        CREATE TEMP TABLE _response_token_usage_backup AS SELECT * FROM response_token_usage;
        CREATE TEMP TABLE _account_model_capabilities_backup AS SELECT * FROM account_model_capabilities;
        CREATE TEMP TABLE _automatic_routing_policy_backup AS SELECT * FROM automatic_routing_policy;

        DROP TABLE account_model_capabilities;
        DROP TABLE response_token_usage;
        DROP TABLE request_events;
        DROP TABLE routing_decisions;
        DROP TABLE runtime_sessions;
        DROP TABLE quota_snapshots;
        DROP TABLE automatic_routing_policy;
        DROP TABLE accounts;

        CREATE TABLE accounts (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          normalized_email TEXT NOT NULL COLLATE NOCASE,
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
          revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
          issue_json TEXT,
          auth_provider TEXT,
          email_verified INTEGER CHECK (email_verified IS NULL OR email_verified IN (0, 1)),
          mfa_required INTEGER CHECK (mfa_required IS NULL OR mfa_required IN (0, 1)),
          subscription_started_at TEXT,
          subscription_active_until TEXT,
          subscription_last_checked_at TEXT,
          workspace_role TEXT,
          credential_source TEXT CHECK (
            credential_source IS NULL OR credential_source IN ('codex-auth-file', 'sub2api-oauth')
          ),
          routing_priority INTEGER NOT NULL DEFAULT 3 CHECK (routing_priority BETWEEN 1 AND 5)
        ) STRICT;
        INSERT INTO accounts SELECT * FROM _accounts_backup;
        CREATE UNIQUE INDEX accounts_identity_scope
          ON accounts(normalized_email COLLATE NOCASE, IFNULL(workspace_id, ''));
        CREATE UNIQUE INDEX accounts_single_manual_pin
          ON accounts(manually_pinned) WHERE manually_pinned = 1;

        CREATE TABLE quota_snapshots (
          id INTEGER PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          model_family TEXT,
          windows_json TEXT NOT NULL,
          captured_at TEXT NOT NULL,
          stale_after TEXT NOT NULL,
          reset_credits_json TEXT
        ) STRICT;
        INSERT INTO quota_snapshots SELECT * FROM _quota_snapshots_backup;
        CREATE INDEX quota_snapshots_account_time ON quota_snapshots(account_id, captured_at DESC);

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
        INSERT INTO runtime_sessions SELECT * FROM _runtime_sessions_backup;
        CREATE UNIQUE INDEX runtime_sessions_previous_response
          ON runtime_sessions(previous_response_id) WHERE previous_response_id IS NOT NULL;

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
        INSERT INTO routing_decisions SELECT * FROM _routing_decisions_backup;
        CREATE INDEX routing_decisions_request ON routing_decisions(request_id, id);

        CREATE TABLE request_events (
          id INTEGER PRIMARY KEY,
          request_id TEXT NOT NULL,
          session_id TEXT REFERENCES runtime_sessions(id) ON DELETE SET NULL,
          account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          kind TEXT NOT NULL,
          occurred_at TEXT NOT NULL,
          reason_code TEXT,
          operation_kind TEXT CHECK (operation_kind IS NULL OR operation_kind IN (
            'user-generation', 'service-compact', 'service-prewarm', 'unknown'
          ))
        ) STRICT;
        INSERT INTO request_events SELECT * FROM _request_events_backup;
        CREATE INDEX request_events_request ON request_events(request_id, id);
        CREATE INDEX request_events_kind_time_request
          ON request_events(kind, occurred_at, request_id);
        CREATE INDEX request_events_operation_time_request
          ON request_events(operation_kind, kind, occurred_at, request_id);

        CREATE TABLE response_token_usage (
          request_id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          captured_at TEXT NOT NULL,
          input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
          cached_input_tokens INTEGER NOT NULL CHECK (
            cached_input_tokens >= 0 AND cached_input_tokens <= input_tokens
          ),
          output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
          reasoning_output_tokens INTEGER NOT NULL CHECK (
            reasoning_output_tokens >= 0 AND reasoning_output_tokens <= output_tokens
          ),
          total_tokens INTEGER NOT NULL CHECK (total_tokens >= input_tokens + output_tokens)
        ) STRICT;
        INSERT INTO response_token_usage SELECT * FROM _response_token_usage_backup;
        CREATE INDEX response_token_usage_time ON response_token_usage(captured_at, request_id);
        CREATE INDEX response_token_usage_account_time
          ON response_token_usage(account_id, captured_at);

        CREATE TABLE account_model_capabilities (
          account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('supported', 'unsupported')),
          source TEXT NOT NULL CHECK (source IN ('live-catalog', 'observed-rejection')),
          observed_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          provider_code TEXT,
          PRIMARY KEY (account_id, model)
        ) STRICT;
        INSERT INTO account_model_capabilities SELECT * FROM _account_model_capabilities_backup;
        CREATE INDEX account_model_capabilities_expiry ON account_model_capabilities(expires_at);

        CREATE TABLE automatic_routing_policy (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
          active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL,
          account_pool_mode TEXT NOT NULL DEFAULT 'compatible'
            CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'free-first', 'custom')),
          custom_account_ids_json TEXT NOT NULL DEFAULT '[]',
          require_model_compatibility INTEGER NOT NULL DEFAULT 1 CHECK (require_model_compatibility IN (0, 1)),
          retry_transient_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_transient_errors IN (0, 1)),
          retry_capacity_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1)),
          max_retry_attempts INTEGER NOT NULL DEFAULT 20 CHECK (max_retry_attempts BETWEEN 1 AND 50),
          max_retry_attempts_per_account INTEGER NOT NULL DEFAULT 3
            CHECK (max_retry_attempts_per_account BETWEEN 1 AND 5)
        ) STRICT;
        INSERT INTO automatic_routing_policy SELECT * FROM _automatic_routing_policy_backup;

        DROP TABLE _accounts_backup;
        DROP TABLE _quota_snapshots_backup;
        DROP TABLE _runtime_sessions_backup;
        DROP TABLE _routing_decisions_backup;
        DROP TABLE _request_events_backup;
        DROP TABLE _response_token_usage_backup;
        DROP TABLE _account_model_capabilities_backup;
        DROP TABLE _automatic_routing_policy_backup;
      `);
    },
    down(database) {
      // The physical table layout is compatible with version 13; restoring its
      // legacy identity rule is sufficient for a rollback. A subsequent upgrade
      // removes this index before installing the workspace-scoped key again.
      const duplicate = database
        .prepare(
          `SELECT normalized_email
             FROM accounts
            GROUP BY normalized_email COLLATE NOCASE
           HAVING COUNT(*) > 1
            LIMIT 1`,
        )
        .get();
      if (duplicate !== undefined) {
        throw new Error(
          "Cannot downgrade account schema while multiple workspace-scoped accounts share an email",
        );
      }
      database.exec(`
        DROP INDEX IF EXISTS accounts_identity_scope;
        CREATE UNIQUE INDEX accounts_legacy_email_unique
          ON accounts(normalized_email COLLATE NOCASE);
        UPDATE automatic_routing_policy
           SET account_pool_mode = 'compatible'
         WHERE account_pool_mode = 'free-first';
      `);
    },
  },
  {
    version: 15,
    name: "long-lived-recovery-policy",
    up(database) {
      database.exec(`
        ALTER TABLE automatic_routing_policy RENAME TO automatic_routing_policy_legacy;
        CREATE TABLE automatic_routing_policy (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
          active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL,
          account_pool_mode TEXT NOT NULL DEFAULT 'compatible'
            CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'free-first', 'custom')),
          custom_account_ids_json TEXT NOT NULL DEFAULT '[]',
          require_model_compatibility INTEGER NOT NULL DEFAULT 1 CHECK (require_model_compatibility IN (0, 1)),
          retry_transient_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_transient_errors IN (0, 1)),
          retry_capacity_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1)),
          max_retry_attempts INTEGER NOT NULL DEFAULT 100 CHECK (max_retry_attempts BETWEEN 1 AND 200),
          max_retry_attempts_per_account INTEGER NOT NULL DEFAULT 5
            CHECK (max_retry_attempts_per_account BETWEEN 1 AND 10),
          recovery_timeout_ms INTEGER NOT NULL DEFAULT 600000
            CHECK (recovery_timeout_ms BETWEEN 30000 AND 1800000),
          retry_interval_ms INTEGER NOT NULL DEFAULT 5000
            CHECK (retry_interval_ms BETWEEN 1000 AND 15000)
        ) STRICT;
        INSERT INTO automatic_routing_policy
          (singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
           account_pool_mode, custom_account_ids_json, require_model_compatibility,
           retry_transient_errors, retry_capacity_errors, max_retry_attempts,
           max_retry_attempts_per_account, recovery_timeout_ms, retry_interval_ms)
        SELECT singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
               account_pool_mode, custom_account_ids_json, require_model_compatibility,
               retry_transient_errors, retry_capacity_errors,
               CASE
                 WHEN max_retry_attempts IN (20, 50) THEN 100
                 ELSE max_retry_attempts
               END,
               CASE
                 WHEN max_retry_attempts_per_account IN (3, 5) THEN 5
                 ELSE max_retry_attempts_per_account
               END,
               600000, 5000
          FROM automatic_routing_policy_legacy;
        DROP TABLE automatic_routing_policy_legacy;
      `);
    },
    down(database) {
      database.exec(`
        ALTER TABLE automatic_routing_policy RENAME TO automatic_routing_policy_long_lived;
        CREATE TABLE automatic_routing_policy (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
          active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL,
          account_pool_mode TEXT NOT NULL DEFAULT 'compatible'
            CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'free-first', 'custom')),
          custom_account_ids_json TEXT NOT NULL DEFAULT '[]',
          require_model_compatibility INTEGER NOT NULL DEFAULT 1 CHECK (require_model_compatibility IN (0, 1)),
          retry_transient_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_transient_errors IN (0, 1)),
          retry_capacity_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1)),
          max_retry_attempts INTEGER NOT NULL DEFAULT 20 CHECK (max_retry_attempts BETWEEN 1 AND 50),
          max_retry_attempts_per_account INTEGER NOT NULL DEFAULT 3
            CHECK (max_retry_attempts_per_account BETWEEN 1 AND 5)
        ) STRICT;
        INSERT INTO automatic_routing_policy
          (singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
           account_pool_mode, custom_account_ids_json, require_model_compatibility,
           retry_transient_errors, retry_capacity_errors, max_retry_attempts,
           max_retry_attempts_per_account)
        SELECT singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
               account_pool_mode, custom_account_ids_json, require_model_compatibility,
               retry_transient_errors, retry_capacity_errors,
               CASE WHEN max_retry_attempts > 50 THEN 50 ELSE max_retry_attempts END,
               CASE WHEN max_retry_attempts_per_account > 5 THEN 5 ELSE max_retry_attempts_per_account END
          FROM automatic_routing_policy_long_lived;
        DROP TABLE automatic_routing_policy_long_lived;
      `);
    },
  },
  {
    version: 16,
    name: "provider-scoped-account-identity",
    up(database) {
      database.exec(`
        ALTER TABLE accounts ADD COLUMN provider_account_id TEXT;
        DROP INDEX IF EXISTS accounts_identity_scope;
        CREATE UNIQUE INDEX accounts_identity_scope
          ON accounts(
            normalized_email COLLATE NOCASE,
            IFNULL(provider_account_id, IFNULL(workspace_id, ''))
          );
      `);
    },
    down(database) {
      database.exec(`
        DROP INDEX IF EXISTS accounts_identity_scope;
        ALTER TABLE accounts DROP COLUMN provider_account_id;
        CREATE UNIQUE INDEX accounts_identity_scope
          ON accounts(normalized_email COLLATE NOCASE, IFNULL(workspace_id, ''));
      `);
    },
  },
  {
    version: 17,
    name: "expanded-long-lived-recovery-bounds",
    up(database) {
      database.exec(`
        ALTER TABLE automatic_routing_policy RENAME TO automatic_routing_policy_recovery_bounds;
        CREATE TABLE automatic_routing_policy (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
          active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL,
          account_pool_mode TEXT NOT NULL DEFAULT 'compatible'
            CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'free-first', 'custom')),
          custom_account_ids_json TEXT NOT NULL DEFAULT '[]',
          require_model_compatibility INTEGER NOT NULL DEFAULT 1 CHECK (require_model_compatibility IN (0, 1)),
          retry_transient_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_transient_errors IN (0, 1)),
          retry_capacity_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1)),
          max_retry_attempts INTEGER NOT NULL DEFAULT 100 CHECK (max_retry_attempts BETWEEN 1 AND 5000),
          max_retry_attempts_per_account INTEGER NOT NULL DEFAULT 5
            CHECK (max_retry_attempts_per_account BETWEEN 1 AND 10),
          recovery_timeout_ms INTEGER NOT NULL DEFAULT 600000
            CHECK (recovery_timeout_ms BETWEEN 30000 AND 28800000),
          retry_interval_ms INTEGER NOT NULL DEFAULT 5000
            CHECK (retry_interval_ms BETWEEN 1000 AND 15000)
        ) STRICT;
        INSERT INTO automatic_routing_policy
          (singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
           account_pool_mode, custom_account_ids_json, require_model_compatibility,
           retry_transient_errors, retry_capacity_errors, max_retry_attempts,
           max_retry_attempts_per_account, recovery_timeout_ms, retry_interval_ms)
        SELECT singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
               account_pool_mode, custom_account_ids_json, require_model_compatibility,
               retry_transient_errors, retry_capacity_errors, max_retry_attempts,
               max_retry_attempts_per_account, recovery_timeout_ms, retry_interval_ms
          FROM automatic_routing_policy_recovery_bounds;
        DROP TABLE automatic_routing_policy_recovery_bounds;
      `);
    },
    down(database) {
      database.exec(`
        ALTER TABLE automatic_routing_policy RENAME TO automatic_routing_policy_expanded_bounds;
        CREATE TABLE automatic_routing_policy (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          strategy TEXT NOT NULL CHECK (strategy IN ('active-first', 'quota-aware', 'round-robin')),
          active_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          round_robin_cursor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL,
          account_pool_mode TEXT NOT NULL DEFAULT 'compatible'
            CHECK (account_pool_mode IN ('compatible', 'paid', 'free', 'free-first', 'custom')),
          custom_account_ids_json TEXT NOT NULL DEFAULT '[]',
          require_model_compatibility INTEGER NOT NULL DEFAULT 1 CHECK (require_model_compatibility IN (0, 1)),
          retry_transient_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_transient_errors IN (0, 1)),
          retry_capacity_errors INTEGER NOT NULL DEFAULT 1 CHECK (retry_capacity_errors IN (0, 1)),
          max_retry_attempts INTEGER NOT NULL DEFAULT 100 CHECK (max_retry_attempts BETWEEN 1 AND 200),
          max_retry_attempts_per_account INTEGER NOT NULL DEFAULT 5
            CHECK (max_retry_attempts_per_account BETWEEN 1 AND 10),
          recovery_timeout_ms INTEGER NOT NULL DEFAULT 600000
            CHECK (recovery_timeout_ms BETWEEN 30000 AND 1800000),
          retry_interval_ms INTEGER NOT NULL DEFAULT 5000
            CHECK (retry_interval_ms BETWEEN 1000 AND 15000)
        ) STRICT;
        INSERT INTO automatic_routing_policy
          (singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
           account_pool_mode, custom_account_ids_json, require_model_compatibility,
           retry_transient_errors, retry_capacity_errors, max_retry_attempts,
           max_retry_attempts_per_account, recovery_timeout_ms, retry_interval_ms)
        SELECT singleton_id, strategy, active_account_id, round_robin_cursor_account_id, updated_at,
               account_pool_mode, custom_account_ids_json, require_model_compatibility,
               retry_transient_errors, retry_capacity_errors,
               CASE WHEN max_retry_attempts > 200 THEN 200 ELSE max_retry_attempts END,
               max_retry_attempts_per_account,
               CASE WHEN recovery_timeout_ms > 1800000 THEN 1800000 ELSE recovery_timeout_ms END,
               retry_interval_ms
          FROM automatic_routing_policy_expanded_bounds;
        DROP TABLE automatic_routing_policy_expanded_bounds;
      `);
    },
  },
  {
    version: 18,
    name: "continuation-rebuild-deny-fences",
    up(database) {
      database.exec(`
        CREATE TABLE continuation_deny_fences (
          scope_hash TEXT PRIMARY KEY CHECK (
            length(scope_hash) = 64 AND scope_hash NOT GLOB '*[^0-9a-f]*'
          ),
          runtime_epoch TEXT NOT NULL CHECK (length(runtime_epoch) = 36),
          created_at_ms INTEGER NOT NULL CHECK (
            created_at_ms BETWEEN 0 AND 9007199254740991
          )
        ) STRICT;
      `);
    },
    down(database) {
      const row = database.prepare("SELECT COUNT(*) AS count FROM continuation_deny_fences").get();
      if (row?.["count"] !== 0) {
        // An old capability can still submit a late rebuild. Downgrade must not
        // remove its protection just because the original deadline has passed.
        throw new Error("Cannot downgrade while continuation deny fences exist");
      }
      database.exec("DROP TABLE continuation_deny_fences");
    },
  },
  {
    version: 19,
    name: "eight-hour-default-recovery",
    up(database) {
      // The sentinel identifies the initial policy, never an explicitly saved preference.
      database.exec(`UPDATE automatic_routing_policy SET recovery_timeout_ms = 28800000
        WHERE updated_at = '1970-01-01T00:00:00.000Z' AND recovery_timeout_ms = 600000`);
    },
    down(database) {
      database.exec(`UPDATE automatic_routing_policy SET recovery_timeout_ms = 600000
        WHERE updated_at = '1970-01-01T00:00:00.000Z' AND recovery_timeout_ms = 28800000`);
    },
  },
  {
    version: 20,
    name: "twelve-hour-recovery-bounds",
    up(database) {
      rebuildRecoveryPolicyV20(database, true);
    },
    down(database) {
      rebuildRecoveryPolicyV20(database, false);
    },
  },
  {
    version: 21,
    name: "pool-retry-interval",
    up(database) {
      database.exec(`
        ALTER TABLE automatic_routing_policy ADD COLUMN pool_retry_interval_ms INTEGER NOT NULL
          DEFAULT 60000 CHECK (pool_retry_interval_ms BETWEEN 20000 AND 300000)
      `);
    },
    down(database) {
      database.exec("ALTER TABLE automatic_routing_policy DROP COLUMN pool_retry_interval_ms");
    },
  },
];
