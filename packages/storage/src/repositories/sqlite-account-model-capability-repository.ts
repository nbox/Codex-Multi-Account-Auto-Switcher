import {
  accountId,
  type AccountId,
  type AccountModelCapability,
  type AccountModelCapabilityRepository,
  type AsyncMutex,
} from "@codex-switcher/core";
import { createAsyncMutex } from "@codex-switcher/core";
import type { DatabaseSync } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function decode(row: Record<string, unknown>): AccountModelCapability {
  const account = row["account_id"];
  const model = row["model"];
  const state = row["state"];
  const source = row["source"];
  const observedAt = row["observed_at"];
  const expiresAt = row["expires_at"];
  const providerCode = row["provider_code"];
  if (
    typeof account !== "string" ||
    typeof model !== "string" ||
    model.length === 0 ||
    model.length > 256 ||
    (state !== "supported" && state !== "unsupported") ||
    (source !== "live-catalog" && source !== "observed-rejection") ||
    !validTimestamp(observedAt) ||
    !validTimestamp(expiresAt) ||
    (providerCode !== null && typeof providerCode !== "string")
  ) {
    throw new TypeError("Account model capability is invalid");
  }
  return {
    accountId: accountId(account),
    model,
    state,
    source,
    observedAt,
    expiresAt,
    ...(typeof providerCode === "string" ? { providerCode } : {}),
  };
}

function validateModel(model: string): string {
  if (
    model.length === 0 ||
    model.length > 256 ||
    model.trim() !== model ||
    /[\u0000-\u001f\u007f]/u.test(model)
  ) {
    throw new TypeError("Model identifier is invalid");
  }
  return model;
}

export class SqliteAccountModelCapabilityRepository implements AccountModelCapabilityRepository {
  readonly #connection: DatabaseSync;

  public constructor(
    database: MetadataDatabase,
    private readonly mutex: AsyncMutex = createAsyncMutex(),
  ) {
    this.#connection = getConnection(database);
  }

  public find(account: AccountId, model: string): Promise<AccountModelCapability | null> {
    const row = this.#connection
      .prepare(
        `SELECT account_id, model, state, source, observed_at, expires_at, provider_code
           FROM account_model_capabilities WHERE account_id = ? AND model = ?`,
      )
      .get(accountId(account), validateModel(model));
    return Promise.resolve(row === undefined ? null : decode(row));
  }

  public listForAccount(account: AccountId): Promise<readonly AccountModelCapability[]> {
    return Promise.resolve(
      this.#connection
        .prepare(
          `SELECT account_id, model, state, source, observed_at, expires_at, provider_code
             FROM account_model_capabilities WHERE account_id = ? ORDER BY model`,
        )
        .all(accountId(account))
        .map(decode),
    );
  }

  public replaceLiveCatalog(input: {
    readonly accountId: AccountId;
    readonly models: readonly string[];
    readonly observedAt: string;
    readonly expiresAt: string;
  }): Promise<void> {
    return this.mutex.runExclusive(() => {
      if (!validTimestamp(input.observedAt) || !validTimestamp(input.expiresAt)) {
        throw new TypeError("Capability timestamps are invalid");
      }
      const models = [...new Set(input.models.map(validateModel))];
      this.#connection.exec("BEGIN IMMEDIATE");
      try {
        const existing = this.#connection
          .prepare("SELECT model FROM account_model_capabilities WHERE account_id = ?")
          .all(accountId(input.accountId))
          .flatMap((row) => (typeof row["model"] === "string" ? [row["model"]] : []));
        const supported = new Set(models);
        const upsert = this.#connection.prepare(`
          INSERT INTO account_model_capabilities
            (account_id, model, state, source, observed_at, expires_at, provider_code)
          VALUES (?, ?, ?, 'live-catalog', ?, ?, NULL)
          ON CONFLICT(account_id, model) DO UPDATE SET
            state = excluded.state, source = excluded.source,
            observed_at = excluded.observed_at, expires_at = excluded.expires_at,
            provider_code = NULL
          WHERE account_model_capabilities.source != 'observed-rejection'
             OR account_model_capabilities.expires_at <= excluded.observed_at
        `);
        for (const model of models) {
          upsert.run(input.accountId, model, "supported", input.observedAt, input.expiresAt);
        }
        for (const model of existing) {
          if (!supported.has(model)) {
            upsert.run(input.accountId, model, "unsupported", input.observedAt, input.expiresAt);
          }
        }
        this.#connection.exec("COMMIT");
      } catch (error) {
        this.#connection.exec("ROLLBACK");
        throw error;
      }
    });
  }

  public recordRejection(capability: AccountModelCapability): Promise<void> {
    return this.mutex.runExclusive(() => {
      if (
        capability.state !== "unsupported" ||
        capability.source !== "observed-rejection" ||
        !validTimestamp(capability.observedAt) ||
        !validTimestamp(capability.expiresAt)
      ) {
        throw new TypeError("Observed model rejection is invalid");
      }
      this.#connection
        .prepare(
          `
          INSERT INTO account_model_capabilities
            (account_id, model, state, source, observed_at, expires_at, provider_code)
          VALUES (?, ?, 'unsupported', 'observed-rejection', ?, ?, ?)
          ON CONFLICT(account_id, model) DO UPDATE SET
            state = excluded.state, source = excluded.source,
            observed_at = excluded.observed_at, expires_at = excluded.expires_at,
            provider_code = excluded.provider_code
        `,
        )
        .run(
          accountId(capability.accountId),
          validateModel(capability.model),
          capability.observedAt,
          capability.expiresAt,
          capability.providerCode ?? null,
        );
    });
  }
}
