import { createAsyncMutex, type AsyncMutex } from "@codex-switcher/core";
import type { DatabaseSync, StatementResultingChanges } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

const TERMINAL_EVENT_KINDS = [
  "request-completed",
  "request-cancelled",
  "request-interrupted",
  "request-failed",
] as const;
const DEFAULT_BATCH_SIZE = 512;
const DEFAULT_LOW_WATERMARK = 0.9;
const DEFAULT_STALE_INCOMPLETE_AGE_MS = 24 * 60 * 60_000;
const MINIMUM_BUDGET_BYTES = 4 * 1024;
const MAXIMUM_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;

export const DEFAULT_USAGE_HISTORY_BUDGET_BYTES = 100 * 1024 * 1024;
export const USAGE_HISTORY_BUDGET_PRESETS = [
  50 * 1024 * 1024,
  DEFAULT_USAGE_HISTORY_BUDGET_BYTES,
  250 * 1024 * 1024,
  500 * 1024 * 1024,
] as const;

export interface UsageHistoryStorageStatus {
  readonly budgetBytes: number;
  readonly usedBytes: number;
  readonly oldestRetainedAt: string | null;
  readonly eventCount: number;
  readonly requestCount: number;
  readonly tokenRecordCount: number;
}

export interface UsageHistoryMaintenanceResult {
  readonly before: UsageHistoryStorageStatus;
  readonly after: UsageHistoryStorageStatus;
  readonly deletedRequestCount: number;
  readonly deletedEventCount: number;
  readonly deletedDecisionCount: number;
  readonly deletedTokenRecordCount: number;
}

export interface UsageHistoryMaintenanceOptions {
  readonly batchSize?: number;
  readonly lowWatermark?: number;
  readonly staleIncompleteAgeMs?: number;
  readonly now?: () => Date;
  readonly mutex?: AsyncMutex;
}

interface DeletionCounts {
  requestCount: number;
  eventCount: number;
  decisionCount: number;
  tokenRecordCount: number;
}

function countChanges(result: StatementResultingChanges): number {
  return typeof result.changes === "bigint" ? Number(result.changes) : result.changes;
}

function safeCount(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Usage history ${label} is invalid`);
  }
  return value;
}

function validateBudgetBytes(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < MINIMUM_BUDGET_BYTES ||
    value > MAXIMUM_BUDGET_BYTES
  ) {
    throw new TypeError("Usage history budget is invalid");
  }
  return value;
}

function validateOptions(options: UsageHistoryMaintenanceOptions): {
  batchSize: number;
  lowWatermark: number;
  staleIncompleteAgeMs: number;
} {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const lowWatermark = options.lowWatermark ?? DEFAULT_LOW_WATERMARK;
  const staleIncompleteAgeMs = options.staleIncompleteAgeMs ?? DEFAULT_STALE_INCOMPLETE_AGE_MS;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    throw new TypeError("Usage history retention batch size is invalid");
  }
  if (!Number.isFinite(lowWatermark) || lowWatermark <= 0 || lowWatermark >= 1) {
    throw new TypeError("Usage history retention low watermark is invalid");
  }
  if (
    !Number.isSafeInteger(staleIncompleteAgeMs) ||
    staleIncompleteAgeMs < 60_000 ||
    staleIncompleteAgeMs > 30 * 24 * 60 * 60_000
  ) {
    throw new TypeError("Usage history stale-request age is invalid");
  }
  return { batchSize, lowWatermark, staleIncompleteAgeMs };
}

function usageSchemaObjects(connection: DatabaseSync): readonly string[] {
  const rows = connection
    .prepare(
      `SELECT name
         FROM sqlite_schema
        WHERE (type = 'table' AND name IN (
          'request_events', 'routing_decisions', 'response_token_usage'
        ))
           OR (type = 'index' AND tbl_name IN (
          'request_events', 'routing_decisions', 'response_token_usage'
        ))`,
    )
    .all() as readonly Record<string, unknown>[];
  return rows.flatMap((row) => (typeof row["name"] === "string" ? [row["name"]] : []));
}

function usedBytes(connection: DatabaseSync): number {
  const objects = usageSchemaObjects(connection);
  if (objects.length === 0) return 0;
  const placeholders = objects.map(() => "?").join(", ");
  const row = connection
    .prepare(`SELECT COALESCE(SUM(pgsize), 0) AS bytes FROM dbstat WHERE name IN (${placeholders})`)
    .get(...objects);
  return safeCount(row?.["bytes"] ?? 0, "storage size");
}

function status(connection: DatabaseSync, budgetBytes: number): UsageHistoryStorageStatus {
  const counts =
    connection
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM request_events) AS event_count,
          (SELECT COUNT(DISTINCT request_id) FROM request_events) AS request_count,
          (SELECT COUNT(*) FROM response_token_usage) AS token_record_count,
          (
            SELECT MIN(timestamp)
              FROM (
                SELECT MIN(occurred_at) AS timestamp FROM request_events
                UNION ALL
                SELECT MIN(captured_at) AS timestamp FROM response_token_usage
              )
             WHERE timestamp IS NOT NULL
          ) AS oldest_retained_at`,
      )
      .get() ?? {};
  const oldest = counts["oldest_retained_at"];
  return {
    budgetBytes,
    usedBytes: usedBytes(connection),
    oldestRetainedAt: typeof oldest === "string" ? oldest : null,
    eventCount: safeCount(counts["event_count"], "event count"),
    requestCount: safeCount(counts["request_count"], "request count"),
    tokenRecordCount: safeCount(counts["token_record_count"], "token record count"),
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function addCounts(target: DeletionCounts, source: DeletionCounts): void {
  target.requestCount += source.requestCount;
  target.eventCount += source.eventCount;
  target.decisionCount += source.decisionCount;
  target.tokenRecordCount += source.tokenRecordCount;
}

function deleteRequestBatch(
  connection: DatabaseSync,
  batchSize: number,
  staleBefore: string,
): DeletionCounts {
  const terminalPlaceholders = TERMINAL_EVENT_KINDS.map(() => "?").join(", ");
  const rows = connection
    .prepare(
      `SELECT request_id
         FROM request_events
        GROUP BY request_id
       HAVING MAX(CASE WHEN kind IN (${terminalPlaceholders}) THEN 1 ELSE 0 END) = 1
           OR MAX(occurred_at) < ?
        ORDER BY MIN(occurred_at) ASC, MIN(id) ASC
        LIMIT ?`,
    )
    .all(...TERMINAL_EVENT_KINDS, staleBefore, batchSize) as readonly Record<string, unknown>[];
  const requestIds = rows.flatMap((row) =>
    typeof row["request_id"] === "string" ? [row["request_id"]] : [],
  );
  if (requestIds.length === 0) {
    return { requestCount: 0, eventCount: 0, decisionCount: 0, tokenRecordCount: 0 };
  }

  const requestPlaceholders = placeholders(requestIds.length);
  connection.exec("BEGIN IMMEDIATE");
  try {
    const eventCount = countChanges(
      connection
        .prepare(`DELETE FROM request_events WHERE request_id IN (${requestPlaceholders})`)
        .run(...requestIds),
    );
    const decisionCount = countChanges(
      connection
        .prepare(`DELETE FROM routing_decisions WHERE request_id IN (${requestPlaceholders})`)
        .run(...requestIds),
    );
    const tokenRecordCount = countChanges(
      connection
        .prepare(`DELETE FROM response_token_usage WHERE request_id IN (${requestPlaceholders})`)
        .run(...requestIds),
    );
    connection.exec("COMMIT");
    return {
      requestCount: requestIds.length,
      eventCount,
      decisionCount,
      tokenRecordCount,
    };
  } catch (error) {
    try {
      connection.exec("ROLLBACK");
    } catch {
      // Preserve the original write failure.
    }
    throw error;
  }
}

function deleteOrphanBatch(connection: DatabaseSync, batchSize: number): DeletionCounts {
  connection.exec("BEGIN IMMEDIATE");
  try {
    const decisionCount = countChanges(
      connection
        .prepare(
          `DELETE FROM routing_decisions
            WHERE id IN (
              SELECT decisions.id
                FROM routing_decisions AS decisions
               WHERE NOT EXISTS (
                 SELECT 1 FROM request_events AS events
                  WHERE events.request_id = decisions.request_id
               )
               ORDER BY decisions.decided_at ASC, decisions.id ASC
               LIMIT ?
            )`,
        )
        .run(batchSize),
    );
    const tokenRecordCount = countChanges(
      connection
        .prepare(
          `DELETE FROM response_token_usage
            WHERE request_id IN (
              SELECT usage.request_id
                FROM response_token_usage AS usage
               WHERE NOT EXISTS (
                 SELECT 1 FROM request_events AS events
                  WHERE events.request_id = usage.request_id
               )
               ORDER BY usage.captured_at ASC, usage.request_id ASC
               LIMIT ?
            )`,
        )
        .run(batchSize),
    );
    connection.exec("COMMIT");
    return {
      requestCount: 0,
      eventCount: 0,
      decisionCount,
      tokenRecordCount,
    };
  } catch (error) {
    try {
      connection.exec("ROLLBACK");
    } catch {
      // Preserve the original write failure.
    }
    throw error;
  }
}

function checkpoint(connection: DatabaseSync): void {
  try {
    connection.exec("PRAGMA wal_checkpoint(PASSIVE)");
    connection.exec("PRAGMA optimize");
  } catch {
    // Retention already committed. A busy checkpoint is safe to retry later.
  }
}

export class SqliteUsageHistoryMaintenance {
  readonly #connection: DatabaseSync;
  readonly #batchSize: number;
  readonly #lowWatermark: number;
  readonly #staleIncompleteAgeMs: number;
  readonly #now: () => Date;
  readonly #mutex: AsyncMutex;

  public constructor(database: MetadataDatabase, options: UsageHistoryMaintenanceOptions = {}) {
    const validated = validateOptions(options);
    this.#connection = getConnection(database);
    this.#batchSize = validated.batchSize;
    this.#lowWatermark = validated.lowWatermark;
    this.#staleIncompleteAgeMs = validated.staleIncompleteAgeMs;
    this.#now = options.now ?? (() => new Date());
    this.#mutex = options.mutex ?? createAsyncMutex();
  }

  public inspect(budget: number): Promise<UsageHistoryStorageStatus> {
    try {
      return Promise.resolve(status(this.#connection, validateBudgetBytes(budget)));
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error("Usage history inspection failed"),
      );
    }
  }

  public enforceBudget(budget: number): Promise<UsageHistoryMaintenanceResult> {
    return this.#mutex.runExclusive(() => {
      const budgetBytes = validateBudgetBytes(budget);
      const before = status(this.#connection, budgetBytes);
      if (before.usedBytes <= budgetBytes) {
        return {
          before,
          after: before,
          deletedRequestCount: 0,
          deletedEventCount: 0,
          deletedDecisionCount: 0,
          deletedTokenRecordCount: 0,
        };
      }

      const targetBytes = Math.floor(budgetBytes * this.#lowWatermark);
      const staleBefore = new Date(
        this.#now().getTime() - this.#staleIncompleteAgeMs,
      ).toISOString();
      const deleted: DeletionCounts = {
        requestCount: 0,
        eventCount: 0,
        decisionCount: 0,
        tokenRecordCount: 0,
      };
      let current = before;

      while (current.usedBytes > targetBytes) {
        const requestDeletion = deleteRequestBatch(this.#connection, this.#batchSize, staleBefore);
        addCounts(deleted, requestDeletion);
        const orphanDeletion = deleteOrphanBatch(this.#connection, this.#batchSize);
        addCounts(deleted, orphanDeletion);
        if (
          requestDeletion.eventCount +
            requestDeletion.decisionCount +
            requestDeletion.tokenRecordCount +
            orphanDeletion.decisionCount +
            orphanDeletion.tokenRecordCount ===
          0
        ) {
          break;
        }
        current = status(this.#connection, budgetBytes);
      }
      checkpoint(this.#connection);
      return {
        before,
        after: status(this.#connection, budgetBytes),
        deletedRequestCount: deleted.requestCount,
        deletedEventCount: deleted.eventCount,
        deletedDecisionCount: deleted.decisionCount,
        deletedTokenRecordCount: deleted.tokenRecordCount,
      };
    });
  }

  public clear(budget: number): Promise<UsageHistoryMaintenanceResult> {
    return this.#mutex.runExclusive(() => {
      const budgetBytes = validateBudgetBytes(budget);
      const before = status(this.#connection, budgetBytes);
      this.#connection.exec("BEGIN IMMEDIATE");
      try {
        const deletedEventCount = countChanges(
          this.#connection.prepare("DELETE FROM request_events").run(),
        );
        const deletedDecisionCount = countChanges(
          this.#connection.prepare("DELETE FROM routing_decisions").run(),
        );
        const deletedTokenRecordCount = countChanges(
          this.#connection.prepare("DELETE FROM response_token_usage").run(),
        );
        this.#connection.exec("COMMIT");
        checkpoint(this.#connection);
        return {
          before,
          after: status(this.#connection, budgetBytes),
          deletedRequestCount: before.requestCount,
          deletedEventCount,
          deletedDecisionCount,
          deletedTokenRecordCount,
        };
      } catch (error) {
        try {
          this.#connection.exec("ROLLBACK");
        } catch {
          // Preserve the original write failure.
        }
        throw error;
      }
    });
  }
}
