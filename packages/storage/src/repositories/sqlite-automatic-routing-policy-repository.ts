import {
  accountId,
  DomainError,
  type AutomaticRoutingPolicy,
  type AutomaticRoutingPolicyRepository,
  type AutomaticAccountPoolMode,
  type AutomaticRoutingStrategy,
  type AsyncMutex,
  DEFAULT_RECOVERY_TIMEOUT_MS,
  DEFAULT_RETRY_INTERVAL_MS,
  DEFAULT_POOL_RETRY_INTERVAL_MS,
  boundedPoolRetryInterval,
  MAX_RECOVERY_TIMEOUT_MS,
  MAX_RETRY_ATTEMPTS,
  MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  createAsyncMutex,
} from "@codex-switcher/core";
import type { DatabaseSync } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

const STRATEGIES = new Set<AutomaticRoutingStrategy>([
  "active-first",
  "quota-aware",
  "round-robin",
]);
const POOL_MODES = new Set<AutomaticAccountPoolMode>([
  "compatible",
  "paid",
  "free",
  "free-first",
  "custom",
]);
const DEFAULT_RETRY_ATTEMPTS = 100;
const DEFAULT_RETRY_ATTEMPTS_PER_ACCOUNT = 5;

function decodeAccountIds(value: unknown): readonly ReturnType<typeof accountId>[] {
  if (typeof value !== "string") throw new TypeError("Custom account IDs are invalid");
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed) || parsed.length > 1_024) {
    throw new TypeError("Custom account IDs are invalid");
  }
  const entries: readonly unknown[] = parsed;
  return [
    ...new Set(
      entries.map((entry) => {
        if (typeof entry !== "string") throw new TypeError("Custom account IDs are invalid");
        return accountId(entry);
      }),
    ),
  ];
}

function canonicalTimestamp(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function decode(row: Record<string, unknown> | undefined): AutomaticRoutingPolicy {
  if (row === undefined) throw new TypeError("Automatic routing policy is missing");
  const strategy = row["strategy"];
  const active = row["active_account_id"];
  const cursor = row["round_robin_cursor_account_id"];
  const updatedAt = row["updated_at"];
  const poolMode = row["account_pool_mode"];
  const requireCompatibility = row["require_model_compatibility"];
  const retryTransient = row["retry_transient_errors"];
  const retryCapacity = row["retry_capacity_errors"];
  const maxRetryAttempts = row["max_retry_attempts"];
  const maxRetryAttemptsPerAccount = row["max_retry_attempts_per_account"];
  const recoveryTimeoutMs = row["recovery_timeout_ms"];
  const retryIntervalMs = row["retry_interval_ms"];
  const poolRetryIntervalMs = row["pool_retry_interval_ms"] ?? DEFAULT_POOL_RETRY_INTERVAL_MS;
  if (
    typeof strategy !== "string" ||
    !STRATEGIES.has(strategy as AutomaticRoutingStrategy) ||
    (active !== null && typeof active !== "string") ||
    (cursor !== null && typeof cursor !== "string") ||
    typeof updatedAt !== "string" ||
    typeof poolMode !== "string" ||
    !POOL_MODES.has(poolMode as AutomaticAccountPoolMode) ||
    (requireCompatibility !== 0 && requireCompatibility !== 1) ||
    (retryTransient !== 0 && retryTransient !== 1) ||
    (retryCapacity !== 0 && retryCapacity !== 1) ||
    typeof maxRetryAttempts !== "number" ||
    !Number.isSafeInteger(maxRetryAttempts) ||
    maxRetryAttempts < 1 ||
    maxRetryAttempts > MAX_RETRY_ATTEMPTS ||
    typeof maxRetryAttemptsPerAccount !== "number" ||
    !Number.isSafeInteger(maxRetryAttemptsPerAccount) ||
    maxRetryAttemptsPerAccount < 1 ||
    maxRetryAttemptsPerAccount > MAX_RETRY_ATTEMPTS_PER_ACCOUNT ||
    typeof recoveryTimeoutMs !== "number" ||
    !Number.isSafeInteger(recoveryTimeoutMs) ||
    recoveryTimeoutMs < 30_000 ||
    recoveryTimeoutMs > MAX_RECOVERY_TIMEOUT_MS ||
    typeof retryIntervalMs !== "number" ||
    !Number.isSafeInteger(retryIntervalMs) ||
    retryIntervalMs < 1_000 ||
    retryIntervalMs > 15_000 ||
    typeof poolRetryIntervalMs !== "number" ||
    !Number.isSafeInteger(poolRetryIntervalMs) ||
    poolRetryIntervalMs < 20_000 ||
    poolRetryIntervalMs > 300_000 ||
    !canonicalTimestamp(updatedAt)
  ) {
    throw new TypeError("Automatic routing policy is invalid");
  }
  return {
    strategy: strategy as AutomaticRoutingStrategy,
    activeAccountId: active === null ? null : accountId(active),
    roundRobinCursorAccountId: cursor === null ? null : accountId(cursor),
    accountPoolMode: poolMode as AutomaticAccountPoolMode,
    customAccountIds: decodeAccountIds(row["custom_account_ids_json"]),
    requireModelCompatibility: requireCompatibility === 1,
    retryTransientErrors: retryTransient === 1,
    retryCapacityErrors: retryCapacity === 1,
    maxRetryAttempts,
    maxRetryAttemptsPerAccount,
    recoveryTimeoutMs,
    retryIntervalMs,
    poolRetryIntervalMs,
    updatedAt,
  };
}

function validate(policy: AutomaticRoutingPolicy): Required<AutomaticRoutingPolicy> {
  const poolMode = policy.accountPoolMode ?? "compatible";
  const customAccountIds = [...new Set((policy.customAccountIds ?? []).map(accountId))];
  const maxRetryAttempts = policy.maxRetryAttempts ?? DEFAULT_RETRY_ATTEMPTS;
  const maxRetryAttemptsPerAccount =
    policy.maxRetryAttemptsPerAccount ?? DEFAULT_RETRY_ATTEMPTS_PER_ACCOUNT;
  const recoveryTimeoutMs = policy.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS;
  const retryIntervalMs = policy.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
  const poolRetryIntervalMs = boundedPoolRetryInterval(policy.poolRetryIntervalMs);
  if (
    !STRATEGIES.has(policy.strategy) ||
    !canonicalTimestamp(policy.updatedAt) ||
    !POOL_MODES.has(poolMode) ||
    customAccountIds.length > 1_024 ||
    !Number.isSafeInteger(maxRetryAttempts) ||
    maxRetryAttempts < 1 ||
    maxRetryAttempts > MAX_RETRY_ATTEMPTS ||
    !Number.isSafeInteger(maxRetryAttemptsPerAccount) ||
    maxRetryAttemptsPerAccount < 1 ||
    maxRetryAttemptsPerAccount > MAX_RETRY_ATTEMPTS_PER_ACCOUNT ||
    !Number.isSafeInteger(recoveryTimeoutMs) ||
    recoveryTimeoutMs < 30_000 ||
    recoveryTimeoutMs > MAX_RECOVERY_TIMEOUT_MS ||
    !Number.isSafeInteger(retryIntervalMs) ||
    retryIntervalMs < 1_000 ||
    retryIntervalMs > 15_000
  ) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Automatic routing policy is invalid");
  }
  return {
    strategy: policy.strategy,
    activeAccountId: policy.activeAccountId === null ? null : accountId(policy.activeAccountId),
    roundRobinCursorAccountId:
      policy.roundRobinCursorAccountId === null
        ? null
        : accountId(policy.roundRobinCursorAccountId),
    accountPoolMode: poolMode,
    customAccountIds,
    requireModelCompatibility: policy.requireModelCompatibility ?? true,
    retryTransientErrors: policy.retryTransientErrors ?? true,
    retryCapacityErrors: policy.retryCapacityErrors ?? true,
    maxRetryAttempts,
    maxRetryAttemptsPerAccount,
    recoveryTimeoutMs,
    retryIntervalMs,
    poolRetryIntervalMs,
    updatedAt: policy.updatedAt,
  };
}

export class SqliteAutomaticRoutingPolicyRepository implements AutomaticRoutingPolicyRepository {
  readonly #connection: DatabaseSync;
  readonly #hasPoolRetryInterval: boolean;

  public constructor(
    database: MetadataDatabase,
    private readonly mutex: AsyncMutex = createAsyncMutex(),
  ) {
    this.#connection = getConnection(database);
    this.#hasPoolRetryInterval = this.#connection
      .prepare("PRAGMA table_info(automatic_routing_policy)")
      .all()
      .some((column) => column["name"] === "pool_retry_interval_ms");
  }

  public get(): Promise<AutomaticRoutingPolicy> {
    try {
      return Promise.resolve(
        decode(
          this.#connection
            .prepare(
              `SELECT strategy, active_account_id, round_robin_cursor_account_id,
                      account_pool_mode, custom_account_ids_json,
                      require_model_compatibility, retry_transient_errors,
                      retry_capacity_errors, max_retry_attempts,
                      max_retry_attempts_per_account, recovery_timeout_ms,
                      retry_interval_ms${this.#hasPoolRetryInterval ? ", pool_retry_interval_ms" : ""}, updated_at
                 FROM automatic_routing_policy WHERE singleton_id = 1`,
            )
            .get(),
        ),
      );
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error("Automatic routing policy read failed"),
      );
    }
  }

  public save(policy: AutomaticRoutingPolicy): Promise<void> {
    return this.mutex.runExclusive(() => {
      const value = validate(policy);
      const poolColumn = this.#hasPoolRetryInterval ? ", pool_retry_interval_ms = ?" : "";
      const statement = this.#connection.prepare(
        `UPDATE automatic_routing_policy
              SET strategy = ?, active_account_id = ?,
                  round_robin_cursor_account_id = ?, account_pool_mode = ?,
                  custom_account_ids_json = ?, require_model_compatibility = ?,
                  retry_transient_errors = ?, retry_capacity_errors = ?,
                  max_retry_attempts = ?, max_retry_attempts_per_account = ?,
                  recovery_timeout_ms = ?, retry_interval_ms = ?${poolColumn}, updated_at = ?
            WHERE singleton_id = 1`,
      );
      statement.run(
        value.strategy,
        value.activeAccountId,
        value.roundRobinCursorAccountId,
        value.accountPoolMode,
        JSON.stringify(value.customAccountIds),
        value.requireModelCompatibility ? 1 : 0,
        value.retryTransientErrors ? 1 : 0,
        value.retryCapacityErrors ? 1 : 0,
        value.maxRetryAttempts,
        value.maxRetryAttemptsPerAccount,
        value.recoveryTimeoutMs,
        value.retryIntervalMs,
        ...(this.#hasPoolRetryInterval ? [value.poolRetryIntervalMs] : []),
        value.updatedAt,
      );
    });
  }
}
