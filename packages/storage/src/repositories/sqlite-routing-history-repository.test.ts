import {
  accountId,
  requestId,
  runtimeSessionId,
  type RoutingDecision,
  type RoutingEvent,
} from "@codex-switcher/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getConnection,
  openMetadataDatabase,
  type MetadataDatabase,
} from "../database/metadata-database.js";
import { SqliteAccountRepository } from "./sqlite-account-repository.js";
import { SqliteRoutingHistoryRepository } from "./sqlite-routing-history-repository.js";

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000071");
const SESSION = runtimeSessionId("00000000-0000-4000-8000-000000000072");
const REQUEST = requestId("00000000-0000-4000-8000-000000000073");
const TIMESTAMP = "2026-07-22T00:00:00.000Z";

describe("SqliteRoutingHistoryRepository", () => {
  let database: MetadataDatabase;
  let repository: SqliteRoutingHistoryRepository;

  beforeEach(async () => {
    database = await openMetadataDatabase(":memory:", { now: () => TIMESTAMP });
    const accounts = new SqliteAccountRepository(database);
    await accounts.create({
      id: ACCOUNT,
      email: "routing@example.com",
      normalizedEmail: "routing@example.com",
      status: "ready",
      enabled: true,
      manuallyPinned: false,
      routingPriority: 3,
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
    });
    getConnection(database)
      .prepare(
        `INSERT INTO runtime_sessions
          (id, client_kind, account_id, replay_barriers_json, created_at, last_activity_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(SESSION, "cli", ACCOUNT, "[]", TIMESTAMP, TIMESTAMP);
    repository = new SqliteRoutingHistoryRepository(database);
  });

  afterEach(() => database.close());

  it("stores decisions and preserves ordered, typed request events", async () => {
    const decision: RoutingDecision = {
      accountId: ACCOUNT,
      strategy: "manual",
      reason: "manual-pin",
      alternativesConsidered: [],
      decidedAt: TIMESTAMP,
    };
    const accepted: RoutingEvent = {
      requestId: REQUEST,
      sessionId: SESSION,
      accountId: ACCOUNT,
      kind: "request-accepted",
      occurredAt: TIMESTAMP,
      operationKind: "user-generation",
      reasonCode: "accepted",
    };
    const completed: RoutingEvent = {
      ...accepted,
      kind: "request-completed",
      reasonCode: "success",
    };
    await repository.appendDecision(REQUEST, decision);
    await repository.appendEvent(accepted);
    await repository.appendEvent(completed);

    await expect(repository.listEvents(REQUEST)).resolves.toEqual([accepted, completed]);
  });

  it("lists a bounded recent event window in chronological order", async () => {
    const first: RoutingEvent = {
      requestId: REQUEST,
      sessionId: SESSION,
      accountId: ACCOUNT,
      kind: "request-accepted",
      occurredAt: TIMESTAMP,
      reasonCode: "accepted",
    };
    const second: RoutingEvent = { ...first, kind: "request-completed", reasonCode: "success" };
    await repository.appendEvent(first);
    await repository.appendEvent(second);

    await expect(repository.listRecentEvents(10)).resolves.toEqual([first, second]);
    await expect(repository.listRecentEvents(1)).resolves.toEqual([second]);
    await expect(repository.listRecentEvents(0)).rejects.toMatchObject({
      code: "INVALID_DOMAIN_VALUE",
    });
  });

  it("keeps routing history secret-free and bounded", async () => {
    const result = await repository.listEvents(REQUEST);
    expect(result).toEqual([]);
    await expect(
      repository.appendEvent({
        requestId: REQUEST,
        kind: "request-failed",
        occurredAt: TIMESTAMP,
        reasonCode: "contains space",
      }),
    ).rejects.toMatchObject({ code: "INVALID_DOMAIN_VALUE" });
    await expect(
      repository.appendEvent({
        requestId: REQUEST,
        kind: "request-accepted",
        occurredAt: TIMESTAMP,
        operationKind: "unsupported" as NonNullable<RoutingEvent["operationKind"]>,
      }),
    ).rejects.toMatchObject({ code: "INVALID_DOMAIN_VALUE" });
    await expect(
      repository.appendDecision(REQUEST, {
        accountId: ACCOUNT,
        strategy: "manual",
        reason: "x".repeat(257),
        alternativesConsidered: [],
        decidedAt: TIMESTAMP,
      }),
    ).rejects.toMatchObject({ code: "INVALID_DOMAIN_VALUE" });
  });

  it("rejects invalid IDs, timestamps, strategies and duplicate alternatives", async () => {
    await expect(
      repository.appendEvent({
        requestId: REQUEST,
        kind: "request-accepted",
        occurredAt: "not-a-timestamp",
      }),
    ).rejects.toMatchObject({ code: "INVALID_DOMAIN_VALUE" });
    await expect(
      repository.appendDecision(REQUEST, {
        accountId: ACCOUNT,
        strategy: "unsupported" as RoutingDecision["strategy"],
        reason: "test",
        alternativesConsidered: [ACCOUNT, ACCOUNT],
        decidedAt: TIMESTAMP,
      }),
    ).rejects.toMatchObject({ code: "INVALID_DOMAIN_VALUE" });
  });
});
