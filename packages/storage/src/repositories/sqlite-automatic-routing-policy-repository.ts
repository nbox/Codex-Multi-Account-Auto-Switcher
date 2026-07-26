import {
  accountId,
  DomainError,
  type AutomaticRoutingPolicy,
  type AutomaticRoutingPolicyRepository,
  type AutomaticRoutingStrategy,
  type AsyncMutex,
} from "@codex-switcher/core";
import { createAsyncMutex } from "@codex-switcher/core";
import type { DatabaseSync } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

const STRATEGIES = new Set<AutomaticRoutingStrategy>([
  "active-first",
  "quota-aware",
  "round-robin",
]);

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
  if (
    typeof strategy !== "string" ||
    !STRATEGIES.has(strategy as AutomaticRoutingStrategy) ||
    (active !== null && typeof active !== "string") ||
    (cursor !== null && typeof cursor !== "string") ||
    typeof updatedAt !== "string" ||
    !canonicalTimestamp(updatedAt)
  ) {
    throw new TypeError("Automatic routing policy is invalid");
  }
  return {
    strategy: strategy as AutomaticRoutingStrategy,
    activeAccountId: active === null ? null : accountId(active),
    roundRobinCursorAccountId: cursor === null ? null : accountId(cursor),
    updatedAt,
  };
}

function validate(policy: AutomaticRoutingPolicy): AutomaticRoutingPolicy {
  if (!STRATEGIES.has(policy.strategy) || !canonicalTimestamp(policy.updatedAt)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Automatic routing policy is invalid");
  }
  return {
    strategy: policy.strategy,
    activeAccountId: policy.activeAccountId === null ? null : accountId(policy.activeAccountId),
    roundRobinCursorAccountId:
      policy.roundRobinCursorAccountId === null
        ? null
        : accountId(policy.roundRobinCursorAccountId),
    updatedAt: policy.updatedAt,
  };
}

export class SqliteAutomaticRoutingPolicyRepository implements AutomaticRoutingPolicyRepository {
  readonly #connection: DatabaseSync;

  public constructor(
    database: MetadataDatabase,
    private readonly mutex: AsyncMutex = createAsyncMutex(),
  ) {
    this.#connection = getConnection(database);
  }

  public get(): Promise<AutomaticRoutingPolicy> {
    try {
      return Promise.resolve(
        decode(
          this.#connection
            .prepare(
              `SELECT strategy, active_account_id, round_robin_cursor_account_id, updated_at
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
      this.#connection
        .prepare(
          `UPDATE automatic_routing_policy
              SET strategy = ?, active_account_id = ?,
                  round_robin_cursor_account_id = ?, updated_at = ?
            WHERE singleton_id = 1`,
        )
        .run(
          value.strategy,
          value.activeAccountId,
          value.roundRobinCursorAccountId,
          value.updatedAt,
        );
    });
  }
}
