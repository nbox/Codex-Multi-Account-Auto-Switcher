import { accountId, requestId } from "@codex-switcher/core";
import { afterEach, describe, expect, it } from "vitest";

import {
  getConnection,
  openMetadataDatabase,
  type MetadataDatabase,
} from "../database/metadata-database.js";
import { SqliteAccountRepository } from "../repositories/sqlite-account-repository.js";
import { SqliteRoutingHistoryRepository } from "../repositories/sqlite-routing-history-repository.js";
import { SqliteTokenUsageRepository } from "../repositories/sqlite-token-usage-repository.js";
import { SqliteUsageHistoryMaintenance } from "./usage-history-maintenance.js";

const ACCOUNT_ID = accountId("11111111-1111-4111-8111-111111111111");
const databases: MetadataDatabase[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

async function setup(options: { readonly batchSize?: number; readonly now?: () => Date } = {}) {
  const database = await openMetadataDatabase(":memory:");
  databases.push(database);
  const accounts = new SqliteAccountRepository(database);
  await accounts.create({
    id: ACCOUNT_ID,
    email: "test@example.com",
    normalizedEmail: "test@example.com",
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: "2026-07-28T00:00:00.000Z",
    updatedAt: "2026-07-28T00:00:00.000Z",
  });
  return {
    database,
    connection: getConnection(database),
    history: new SqliteRoutingHistoryRepository(database),
    tokens: new SqliteTokenUsageRepository(database),
    maintenance: new SqliteUsageHistoryMaintenance(database, {
      batchSize: options.batchSize ?? 1,
      now: options.now ?? (() => new Date("2026-07-30T00:00:00.000Z")),
    }),
  };
}

async function appendRequest(
  state: Awaited<ReturnType<typeof setup>>,
  id: string,
  occurredAt: string,
  terminal = true,
) {
  const request = requestId(id);
  await state.history.appendEvent({
    requestId: request,
    accountId: ACCOUNT_ID,
    kind: "request-accepted",
    occurredAt,
    operationKind: "user-generation",
  });
  await state.history.appendEvent({
    requestId: request,
    accountId: ACCOUNT_ID,
    kind: "upstream-started",
    occurredAt,
    operationKind: "user-generation",
  });
  if (terminal) {
    await state.history.appendEvent({
      requestId: request,
      accountId: ACCOUNT_ID,
      kind: "request-completed",
      occurredAt,
      operationKind: "user-generation",
    });
  }
  await state.tokens.record({
    requestId: request,
    accountId: ACCOUNT_ID,
    model: "gpt-test",
    capturedAt: occurredAt,
    inputTokens: 10,
    cachedInputTokens: 0,
    outputTokens: 5,
    reasoningOutputTokens: 0,
    totalTokens: 15,
  });
}

describe("SqliteUsageHistoryMaintenance", () => {
  it("reports only usage-history tables and their retained interval", async () => {
    const state = await setup();
    await appendRequest(state, "00000000-0000-4000-8000-000000000001", "2026-07-28T10:00:00.000Z");
    state.connection
      .prepare(
        `INSERT INTO quota_snapshots
          (account_id, windows_json, captured_at, stale_after)
         VALUES (?, '[]', ?, ?)`,
      )
      .run(ACCOUNT_ID, "2026-07-20T00:00:00.000Z", "2026-07-20T01:00:00.000Z");

    const status = await state.maintenance.inspect(100 * 1024 * 1024);
    expect(status).toMatchObject({
      eventCount: 3,
      requestCount: 1,
      tokenRecordCount: 1,
      oldestRetainedAt: "2026-07-28T10:00:00.000Z",
    });
    expect(status.usedBytes).toBeGreaterThan(0);
  });

  it("prunes oldest complete request groups to the low watermark", async () => {
    const state = await setup({ batchSize: 1 });
    await appendRequest(state, "00000000-0000-4000-8000-000000000001", "2026-07-27T10:00:00.000Z");
    await appendRequest(state, "00000000-0000-4000-8000-000000000002", "2026-07-28T10:00:00.000Z");
    const before = await state.maintenance.inspect(100 * 1024 * 1024);
    const result = await state.maintenance.enforceBudget(before.usedBytes - 4_096);

    expect(result.deletedRequestCount).toBeGreaterThanOrEqual(1);
    expect(
      state.connection
        .prepare("SELECT COUNT(*) AS count FROM request_events WHERE request_id = ?")
        .get("00000000-0000-4000-8000-000000000001")?.["count"],
    ).toBe(0);
    expect(
      state.connection
        .prepare("SELECT COUNT(*) AS count FROM response_token_usage WHERE request_id = ?")
        .get("00000000-0000-4000-8000-000000000001")?.["count"],
    ).toBe(0);
  });

  it("preserves a recent incomplete request while pruning stale incomplete data", async () => {
    const state = await setup({ batchSize: 1 });
    await appendRequest(
      state,
      "00000000-0000-4000-8000-000000000001",
      "2026-07-28T10:00:00.000Z",
      false,
    );
    await appendRequest(
      state,
      "00000000-0000-4000-8000-000000000002",
      "2026-07-29T23:59:00.000Z",
      false,
    );
    const before = await state.maintenance.inspect(100 * 1024 * 1024);
    await state.maintenance.enforceBudget(before.usedBytes - 4_096);

    expect(
      state.connection
        .prepare("SELECT COUNT(*) AS count FROM request_events WHERE request_id = ?")
        .get("00000000-0000-4000-8000-000000000001")?.["count"],
    ).toBe(0);
    expect(
      state.connection
        .prepare("SELECT COUNT(*) AS count FROM request_events WHERE request_id = ?")
        .get("00000000-0000-4000-8000-000000000002")?.["count"],
    ).toBe(2);
  });

  it("clears routing and token statistics without touching accounts, sessions, or quota", async () => {
    const state = await setup();
    await appendRequest(state, "00000000-0000-4000-8000-000000000001", "2026-07-28T10:00:00.000Z");
    state.connection
      .prepare(
        `INSERT INTO quota_snapshots
          (account_id, windows_json, captured_at, stale_after)
         VALUES (?, '[]', ?, ?)`,
      )
      .run(ACCOUNT_ID, "2026-07-28T10:00:00.000Z", "2026-07-28T11:00:00.000Z");
    state.connection
      .prepare(
        `INSERT INTO runtime_sessions
          (id, client_kind, account_id, replay_barriers_json, created_at, last_activity_at)
         VALUES (?, 'desktop', ?, '[]', ?, ?)`,
      )
      .run(
        "00000000-0000-4000-8000-000000000099",
        ACCOUNT_ID,
        "2026-07-28T10:00:00.000Z",
        "2026-07-28T10:00:00.000Z",
      );

    const result = await state.maintenance.clear(100 * 1024 * 1024);
    expect(result).toMatchObject({
      deletedRequestCount: 1,
      deletedEventCount: 3,
      deletedTokenRecordCount: 1,
    });
    expect(result.after).toMatchObject({
      eventCount: 0,
      requestCount: 0,
      tokenRecordCount: 0,
      oldestRetainedAt: null,
    });
    expect(
      state.connection.prepare("SELECT COUNT(*) AS count FROM accounts").get()?.["count"],
    ).toBe(1);
    expect(
      state.connection.prepare("SELECT COUNT(*) AS count FROM runtime_sessions").get()?.["count"],
    ).toBe(1);
    expect(
      state.connection.prepare("SELECT COUNT(*) AS count FROM quota_snapshots").get()?.["count"],
    ).toBe(1);
  });

  it("rejects invalid budgets before mutating data", async () => {
    const state = await setup();
    await expect(state.maintenance.enforceBudget(0)).rejects.toThrow(
      "Usage history budget is invalid",
    );
    await expect(state.maintenance.clear(Number.MAX_SAFE_INTEGER)).rejects.toThrow(
      "Usage history budget is invalid",
    );
  });
});
