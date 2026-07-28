import { accountId, requestId, type RoutingEvent } from "@codex-switcher/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openMetadataDatabase, type MetadataDatabase } from "../database/metadata-database.js";
import { SqliteAccountRepository } from "./sqlite-account-repository.js";
import { SqliteRoutingHistoryRepository } from "./sqlite-routing-history-repository.js";
import { SqliteRoutingUsageRepository } from "./sqlite-routing-usage-repository.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000071");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000072");
const REQUEST_A = requestId("00000000-0000-4000-8000-000000000073");
const REQUEST_B = requestId("00000000-0000-4000-8000-000000000074");
const REQUEST_C = requestId("00000000-0000-4000-8000-000000000075");

describe("SqliteRoutingUsageRepository", () => {
  let database: MetadataDatabase;
  let history: SqliteRoutingHistoryRepository;
  let usage: SqliteRoutingUsageRepository;

  beforeEach(async () => {
    database = await openMetadataDatabase(":memory:");
    const accounts = new SqliteAccountRepository(database);
    for (const [id, email] of [
      [ACCOUNT_A, "a@example.com"],
      [ACCOUNT_B, "b@example.com"],
    ] as const) {
      await accounts.create({
        id,
        email,
        normalizedEmail: email,
        status: "ready",
        enabled: true,
        manuallyPinned: false,
        createdAt: "2026-07-26T00:00:00.000Z",
        updatedAt: "2026-07-26T00:00:00.000Z",
      });
    }
    history = new SqliteRoutingHistoryRepository(database);
    usage = new SqliteRoutingUsageRepository(database);
  });

  afterEach(() => database.close());

  async function append(
    request: typeof REQUEST_A,
    kind: RoutingEvent["kind"],
    occurredAt: string,
    account?: typeof ACCOUNT_A,
    operationKind?: RoutingEvent["operationKind"],
  ): Promise<void> {
    await history.appendEvent({
      requestId: request,
      kind,
      occurredAt,
      ...(account === undefined ? {} : { accountId: account }),
      ...(operationKind === undefined ? {} : { operationKind }),
    });
  }

  it("aggregates complete request lifecycles by accepted time without a recent-event cap", async () => {
    await append(
      REQUEST_A,
      "request-accepted",
      "2026-07-26T00:00:00.000Z",
      undefined,
      "user-generation",
    );
    await append(REQUEST_A, "account-selected", "2026-07-26T00:00:01.000Z", ACCOUNT_A);
    await append(REQUEST_A, "request-completed", "2026-07-27T00:00:00.000Z", ACCOUNT_A);
    await append(
      REQUEST_B,
      "request-accepted",
      "2026-07-26T01:00:00.000Z",
      undefined,
      "user-generation",
    );
    await append(REQUEST_B, "account-selected", "2026-07-26T01:00:01.000Z", ACCOUNT_A);
    await append(REQUEST_B, "account-selected", "2026-07-26T01:00:02.000Z", ACCOUNT_B);
    await append(REQUEST_B, "active-account-changed", "2026-07-26T01:00:03.000Z", ACCOUNT_B);
    await append(REQUEST_B, "request-failed", "2026-07-26T01:00:04.000Z", ACCOUNT_B);

    await expect(
      usage.summarize("2026-07-26T00:00:00.000Z", "2026-07-27T00:00:00.000Z"),
    ).resolves.toEqual({
      observedEventCount: 8,
      requestCount: 2,
      completedCount: 1,
      failedCount: 1,
      switchedRequestCount: 1,
      activeAccountSwitchCount: 1,
      accounts: [
        { accountId: ACCOUNT_A, requestCount: 1, completedCount: 1, failedCount: 0 },
        { accountId: ACCOUNT_B, requestCount: 1, completedCount: 0, failedCount: 1 },
      ],
      days: [
        {
          date: "2026-07-26",
          requestCount: 2,
          completedCount: 1,
          failedCount: 1,
          switchedRequestCount: 1,
          activeAccountSwitchCount: 1,
        },
      ],
    });
  });

  it("excludes compact, prewarm and legacy-unclassified operations from user metrics", async () => {
    await append(
      REQUEST_A,
      "request-accepted",
      "2026-07-26T00:00:00.000Z",
      undefined,
      "user-generation",
    );
    await append(REQUEST_A, "request-completed", "2026-07-26T00:00:01.000Z", ACCOUNT_A);
    await append(
      REQUEST_B,
      "request-accepted",
      "2026-07-26T00:01:00.000Z",
      undefined,
      "service-compact",
    );
    await append(REQUEST_B, "request-failed", "2026-07-26T00:01:01.000Z", ACCOUNT_A);
    await append(
      REQUEST_C as typeof REQUEST_A,
      "request-accepted",
      "2026-07-26T00:02:00.000Z",
      undefined,
      "service-prewarm",
    );
    await append(
      REQUEST_C as typeof REQUEST_A,
      "request-completed",
      "2026-07-26T00:02:01.000Z",
      ACCOUNT_A,
    );

    await expect(
      usage.summarize("2026-07-26T00:00:00.000Z", "2026-07-27T00:00:00.000Z"),
    ).resolves.toMatchObject({
      observedEventCount: 2,
      requestCount: 1,
      completedCount: 1,
      failedCount: 0,
    });

    const legacyRequest = requestId("00000000-0000-4000-8000-000000000076");
    await history.appendEvent({
      requestId: legacyRequest,
      kind: "request-accepted",
      occurredAt: "2026-07-26T00:03:00.000Z",
    });
    await expect(
      usage.summarize("2026-07-26T00:00:00.000Z", "2026-07-27T00:00:00.000Z"),
    ).resolves.toMatchObject({ requestCount: 1 });
  });

  it("rejects invalid intervals and ignores requests accepted outside the range", async () => {
    await append(REQUEST_A, "request-accepted", "2026-07-25T23:59:59.000Z");
    await append(REQUEST_A, "request-completed", "2026-07-26T00:00:01.000Z", ACCOUNT_A);

    await expect(
      usage.summarize("2026-07-26T00:00:00.000Z", "2026-07-27T00:00:00.000Z"),
    ).resolves.toMatchObject({ requestCount: 0, observedEventCount: 0 });
    await expect(usage.summarize("invalid", "2026-07-27T00:00:00.000Z")).rejects.toThrow(
      "Routing usage interval is invalid",
    );
  });
});
