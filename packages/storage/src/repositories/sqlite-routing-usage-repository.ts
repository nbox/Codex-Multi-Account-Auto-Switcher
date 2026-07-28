import {
  accountId,
  type RoutingUsageAggregate,
  type RoutingUsageRepository,
} from "@codex-switcher/core";
import type { DatabaseSync } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

const REQUEST_ROLLUP = `
  WITH scoped_requests AS (
    SELECT request_id, MIN(occurred_at) AS started_at
      FROM request_events
     WHERE kind = 'request-accepted'
       AND operation_kind = 'user-generation'
       AND occurred_at >= ?
       AND occurred_at < ?
     GROUP BY request_id
  ),
  request_rollup AS (
    SELECT
      scoped.request_id AS request_id,
      scoped.started_at AS started_at,
      MAX(CASE WHEN events.kind = 'request-completed' THEN 1 ELSE 0 END) AS completed,
      MAX(CASE WHEN events.kind IN (
        'request-failed', 'request-cancelled', 'request-interrupted'
      ) THEN 1 ELSE 0 END) AS failed,
      MAX(CASE WHEN events.kind = 'active-account-changed' THEN 1 ELSE 0 END)
        AS active_account_changed,
      COUNT(DISTINCT events.account_id) AS account_count,
      (
        SELECT terminal.account_id
          FROM request_events AS terminal
         WHERE terminal.request_id = scoped.request_id AND terminal.account_id IS NOT NULL
         ORDER BY terminal.id DESC
         LIMIT 1
      ) AS final_account_id
    FROM scoped_requests AS scoped
    JOIN request_events AS events ON events.request_id = scoped.request_id
    GROUP BY scoped.request_id, scoped.started_at
  )
`;

function canonicalTimestamp(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function count(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Routing usage aggregate has invalid ${key}`);
  }
  return value;
}

export class SqliteRoutingUsageRepository implements RoutingUsageRepository {
  readonly #connection: DatabaseSync;

  public constructor(database: MetadataDatabase) {
    this.#connection = getConnection(database);
  }

  public summarize(startAt: string, endAt: string): Promise<RoutingUsageAggregate> {
    try {
      if (
        !canonicalTimestamp(startAt) ||
        !canonicalTimestamp(endAt) ||
        Date.parse(startAt) >= Date.parse(endAt)
      ) {
        throw new TypeError("Routing usage interval is invalid");
      }
      const parameters = [startAt, endAt] as const;
      const totals =
        (this.#connection
          .prepare(
            `${REQUEST_ROLLUP}
             SELECT
               (
                 SELECT COUNT(*)
                   FROM request_events
                  WHERE request_id IN (SELECT request_id FROM scoped_requests)
               ) AS observed_event_count,
               COUNT(*) AS request_count,
               COALESCE(SUM(completed), 0) AS completed_count,
               COALESCE(SUM(failed), 0) AS failed_count,
               COALESCE(SUM(CASE WHEN account_count > 1 THEN 1 ELSE 0 END), 0)
                 AS switched_request_count,
               COALESCE(SUM(active_account_changed), 0) AS active_account_switch_count
             FROM request_rollup`,
          )
          .get(...parameters) as Record<string, unknown> | undefined) ?? {};
      const accounts = this.#connection
        .prepare(
          `${REQUEST_ROLLUP}
           SELECT
             final_account_id,
             COUNT(*) AS request_count,
             COALESCE(SUM(completed), 0) AS completed_count,
             COALESCE(SUM(failed), 0) AS failed_count
           FROM request_rollup
           WHERE final_account_id IS NOT NULL
           GROUP BY final_account_id
           ORDER BY final_account_id ASC`,
        )
        .all(...parameters) as readonly Record<string, unknown>[];
      const days = this.#connection
        .prepare(
          `${REQUEST_ROLLUP}
           SELECT
             SUBSTR(started_at, 1, 10) AS date,
             COUNT(*) AS request_count,
             COALESCE(SUM(completed), 0) AS completed_count,
             COALESCE(SUM(failed), 0) AS failed_count,
             COALESCE(SUM(CASE WHEN account_count > 1 THEN 1 ELSE 0 END), 0)
               AS switched_request_count,
             COALESCE(SUM(active_account_changed), 0) AS active_account_switch_count
           FROM request_rollup
           GROUP BY SUBSTR(started_at, 1, 10)
           ORDER BY date ASC`,
        )
        .all(...parameters) as readonly Record<string, unknown>[];

      return Promise.resolve({
        observedEventCount: count(totals, "observed_event_count"),
        requestCount: count(totals, "request_count"),
        completedCount: count(totals, "completed_count"),
        failedCount: count(totals, "failed_count"),
        switchedRequestCount: count(totals, "switched_request_count"),
        activeAccountSwitchCount: count(totals, "active_account_switch_count"),
        accounts: accounts.map((row) => ({
          accountId: accountId(String(row["final_account_id"])),
          requestCount: count(row, "request_count"),
          completedCount: count(row, "completed_count"),
          failedCount: count(row, "failed_count"),
        })),
        days: days.map((row) => ({
          date: String(row["date"]),
          requestCount: count(row, "request_count"),
          completedCount: count(row, "completed_count"),
          failedCount: count(row, "failed_count"),
          switchedRequestCount: count(row, "switched_request_count"),
          activeAccountSwitchCount: count(row, "active_account_switch_count"),
        })),
      });
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error("Routing usage summary failed"),
      );
    }
  }
}
