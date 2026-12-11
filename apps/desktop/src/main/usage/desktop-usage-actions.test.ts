import { probeCodexAccountInsights } from "@codex-switcher/codex-integration";
import {
  accountId,
  type AccountId,
  type ManagedAccount,
  type RoutingUsageRepository,
  type VersionedEntity,
} from "@codex-switcher/core";
import { accountTokenUsageResponseSchema } from "@codex-switcher/shared-ipc";
import { describe, expect, it, vi } from "vitest";

import {
  AccountInsightsCoordinator,
  type AccountInsightsCoordinatorPort,
} from "../accounts/account-insights-coordinator.js";
import { DesktopUsageActions } from "./desktop-usage-actions.js";
import type { LocalUsageReadSnapshot } from "./usage-summary-read-worker-protocol.js";

const ACCOUNT_A = accountId("11111111-1111-4111-8111-111111111111");
const ACCOUNT_B = accountId("22222222-2222-4222-8222-222222222222");

function accountRecord(id: AccountId, email: string): VersionedEntity<ManagedAccount> {
  return {
    entity: {
      id,
      email,
      normalizedEmail: email,
      status: "ready",
      enabled: true,
      manuallyPinned: false,
      routingPriority: 3,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    },
    revision: 1,
  };
}

const EMPTY_ROUTING_USAGE: RoutingUsageRepository = {
  summarize: () =>
    Promise.resolve({
      observedEventCount: 0,
      requestCount: 0,
      completedCount: 0,
      failedCount: 0,
      switchedRequestCount: 0,
      activeAccountSwitchCount: 0,
      accounts: [],
      days: [],
    }),
};

describe("DesktopUsageActions", () => {
  it("returns available account activity when another account exceeds the pool deadline", async () => {
    vi.useFakeTimers();
    try {
      const get = vi.fn<AccountInsightsCoordinatorPort["get"]>((id) =>
        id === ACCOUNT_A
          ? Promise.resolve({
              accountId: id,
              fetchedAt: new Date().toISOString(),
              profile: { lifetimeTokens: 42 },
            })
          : new Promise(() => undefined),
      );
      const actions = new DesktopUsageActions(EMPTY_ROUTING_USAGE, undefined, undefined, {
        accounts: {
          list: () =>
            Promise.resolve([
              accountRecord(ACCOUNT_A, "a@example.com"),
              accountRecord(ACCOUNT_B, "b@example.com"),
            ]),
        },
        insights: { get, invalidate: () => undefined },
        clock: { now: () => new Date() },
        timeoutMs: 100,
      });
      const pending = actions.accountTokenUsage({
        apiVersion: 1,
        startDate: "2026-09-01",
        endDate: "2026-09-04",
      });
      await vi.advanceTimersByTimeAsync(100);
      const result = accountTokenUsageResponseSchema.parse(await pending);
      expect(result.lifetimeTokens).toBe(42);
      expect(result.availableAccountCount).toBe(1);
      expect(result.accounts[1]).toEqual({
        accountId: ACCOUNT_B,
        status: "unavailable",
        reason: "timeout",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not start queued account reads after the total deadline", async () => {
    vi.useFakeTimers();
    try {
      const records = Array.from({ length: 7 }, (_, i) =>
        accountRecord(
          accountId(`00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`),
          `${i}@example.com`,
        ),
      );
      const get = vi.fn<AccountInsightsCoordinatorPort["get"]>(() => new Promise(() => undefined));
      const actions = new DesktopUsageActions(EMPTY_ROUTING_USAGE, undefined, undefined, {
        accounts: { list: () => Promise.resolve(records) },
        insights: { get, invalidate: () => undefined },
        clock: { now: () => new Date() },
        timeoutMs: 100,
      });
      const pending = actions.accountTokenUsage({
        apiVersion: 1,
        startDate: "2026-09-01",
        endDate: "2026-09-04",
      });
      await vi.advanceTimersByTimeAsync(100);
      expect((await pending).unavailableAccountCount).toBe(7);
      expect(get).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("includes account enumeration in the total deadline", async () => {
    vi.useFakeTimers();
    try {
      const actions = new DesktopUsageActions(EMPTY_ROUTING_USAGE, undefined, undefined, {
        accounts: { list: () => new Promise(() => undefined) },
        insights: { get: vi.fn(), invalidate: () => undefined },
        clock: { now: () => new Date() },
        timeoutMs: 100,
      });
      const rejected = expect(
        actions.accountTokenUsage({
          apiVersion: 1,
          startDate: "2026-09-01",
          endDate: "2026-09-04",
        }),
      ).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(100);
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the read worker without invoking main-thread SQL repositories", async () => {
    const routing = { summarize: vi.fn(() => Promise.reject(new Error("must not run"))) };
    const read = vi.fn().mockResolvedValue({
      routingUsage: await EMPTY_ROUTING_USAGE.summarize("", ""),
      tokenUsage: {
        totals: {
          responseCount: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 0,
        },
        accounts: [],
        models: [],
        days: [],
      },
      storage: {
        budgetBytes: 104857600,
        usedBytes: 0,
        oldestRetainedAt: null,
        eventCount: 0,
        requestCount: 0,
        tokenRecordCount: 0,
      },
    } satisfies LocalUsageReadSnapshot);
    const result = await new DesktopUsageActions(routing, undefined, undefined, undefined, {
      read,
      readStorage: vi.fn(),
    }).summary({
      apiVersion: 1,
      startAt: "2026-09-01T00:00:00.000Z",
      endAt: "2026-09-04T00:00:00.000Z",
    });
    expect(result.requestCount).toBe(0);
    expect(routing.summarize).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledWith({
      startAt: result.startAt,
      endAt: result.endAt,
      budgetBytes: 104857600,
    });
  });
  it("aggregates secret-free request outcomes and account switches", async () => {
    const routingUsage: RoutingUsageRepository = {
      summarize: () =>
        Promise.resolve({
          observedEventCount: 5,
          requestCount: 2,
          completedCount: 1,
          failedCount: 1,
          switchedRequestCount: 1,
          activeAccountSwitchCount: 1,
          accounts: [
            {
              accountId: ACCOUNT_A,
              requestCount: 1,
              completedCount: 1,
              failedCount: 0,
            },
            {
              accountId: ACCOUNT_B,
              requestCount: 1,
              completedCount: 0,
              failedCount: 1,
            },
          ],
          days: [
            {
              date: "2026-07-23",
              requestCount: 2,
              completedCount: 1,
              failedCount: 1,
              switchedRequestCount: 1,
              activeAccountSwitchCount: 1,
            },
          ],
        }),
    };

    const result = await new DesktopUsageActions(routingUsage).summary();
    expect(result).toMatchObject({
      requestCount: 2,
      completedCount: 1,
      failedCount: 1,
      switchedRequestCount: 1,
      activeAccountSwitchCount: 1,
    });
    expect(result.accounts).toEqual([
      { accountId: ACCOUNT_A, requestCount: 1, completedCount: 1, failedCount: 0 },
      { accountId: ACCOUNT_B, requestCount: 1, completedCount: 0, failedCount: 1 },
    ]);
    expect(result.timeline).toEqual([
      {
        date: "2026-07-23",
        requestCount: 2,
        completedCount: 1,
        failedCount: 1,
        switchedRequestCount: 1,
        activeAccountSwitchCount: 1,
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/credential|authorization/iu);
  });

  it("aggregates partial upstream token activity without treating missing data as zero", async () => {
    const ACCOUNT_C = accountId("33333333-3333-4333-8333-333333333333");
    const get = vi.fn<AccountInsightsCoordinatorPort["get"]>((id) => {
      if (id === ACCOUNT_C) return Promise.reject(new Error("unavailable"));
      if (id === ACCOUNT_A) {
        return Promise.resolve({
          accountId: id,
          fetchedAt: "2026-09-04T10:00:00.000Z",
          profile: {
            lifetimeTokens: 1_000,
            peakDailyTokens: 500,
            statsAsOf: "2026-09-03T00:00:00.000Z",
            generatedAt: "2026-09-04T09:00:00.000Z",
            dailyUsageBuckets: [
              { startDate: "2026-08-31", tokens: 50 },
              { startDate: "2026-09-01", tokens: 100 },
              { startDate: "2026-09-03", tokens: 300 },
              { startDate: "2026-09-05", tokens: 500 },
            ],
          },
        });
      }
      return Promise.resolve({
        accountId: id,
        fetchedAt: "2026-09-04T10:00:00.000Z",
        profile: {
          dailyUsageBuckets: [{ startDate: "2026-09-02", tokens: 200 }],
        },
      });
    });
    const insights: AccountInsightsCoordinatorPort = { get, invalidate: () => undefined };
    const actions = new DesktopUsageActions(EMPTY_ROUTING_USAGE, undefined, undefined, {
      accounts: {
        list: () =>
          Promise.resolve([
            accountRecord(ACCOUNT_A, "a@example.com"),
            accountRecord(ACCOUNT_B, "b@example.com"),
            accountRecord(ACCOUNT_C, "c@example.com"),
          ]),
      },
      insights,
      clock: { now: () => new Date("2026-09-04T10:30:00.000Z") },
    });

    await expect(
      actions.accountTokenUsage({
        apiVersion: 1,
        startDate: "2026-09-01",
        endDate: "2026-09-04",
        bypassCache: true,
      }),
    ).resolves.toEqual({
      apiVersion: 1,
      coverage: "upstream-account-profile",
      startDate: "2026-09-01",
      endDate: "2026-09-04",
      fetchedAt: "2026-09-04T10:30:00.000Z",
      accountCount: 3,
      availableAccountCount: 2,
      unavailableAccountCount: 1,
      periodCoverageCount: 2,
      lifetimeCoverageCount: 1,
      periodTokens: 600,
      lifetimeTokens: 1_000,
      days: [
        { date: "2026-09-01", tokens: 100 },
        { date: "2026-09-02", tokens: 200 },
        { date: "2026-09-03", tokens: 300 },
      ],
      accounts: [
        {
          accountId: ACCOUNT_A,
          status: "available",
          periodTokens: 400,
          lifetimeTokens: 1_000,
          peakDailyTokens: 500,
          statsAsOf: "2026-09-03T00:00:00.000Z",
          generatedAt: "2026-09-04T09:00:00.000Z",
        },
        {
          accountId: ACCOUNT_B,
          status: "available",
          periodTokens: 200,
          lifetimeTokens: null,
          peakDailyTokens: null,
          statsAsOf: null,
          generatedAt: null,
        },
        { accountId: ACCOUNT_C, status: "unavailable" },
      ],
    });
    expect(get).toHaveBeenCalledTimes(3);
    expect(get).toHaveBeenCalledWith(ACCOUNT_A, { bypassCache: true });
  });

  it("passes nested provider daily usage through the coordinator and IPC summary without router activity", async () => {
    const request = vi.fn<typeof fetch>((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return Promise.resolve(
        new Response(
          JSON.stringify(
            url.endsWith("/accounts/check")
              ? {}
              : {
                  profile: { username: "owner" },
                  stats: {
                    lifetime_tokens: 1_000,
                    daily_usage_buckets: [
                      { start_date: "2026-08-31", tokens: 50 },
                      { start_date: "2026-09-01", tokens: 100 },
                      { start_date: "2026-09-03", tokens: 300 },
                    ],
                    cumulative_daily_usage_buckets: [{ start_date: "2026-09-03", tokens: 1_000 }],
                  },
                  metadata: { stats_as_of: "2026-09-03" },
                },
          ),
        ),
      );
    });
    const clock = { now: () => new Date("2026-09-04T10:30:00.000Z") };
    const insights = new AccountInsightsCoordinator(
      {
        get: () =>
          probeCodexAccountInsights({
            accessToken: "access-secret",
            providerAccountId: "provider-account",
            fetch: request,
          }),
      },
      clock,
    );
    const actions = new DesktopUsageActions(EMPTY_ROUTING_USAGE, undefined, undefined, {
      accounts: { list: () => Promise.resolve([accountRecord(ACCOUNT_A, "a@example.com")]) },
      insights,
      clock,
    });

    const result = accountTokenUsageResponseSchema.parse(
      await actions.accountTokenUsage({
        apiVersion: 1,
        startDate: "2026-09-01",
        endDate: "2026-09-04",
      }),
    );

    expect(result).toMatchObject({
      accountCount: 1,
      periodCoverageCount: 1,
      periodTokens: 400,
      lifetimeTokens: 1_000,
      days: [
        { date: "2026-09-01", tokens: 100 },
        { date: "2026-09-03", tokens: 300 },
      ],
      accounts: [{ accountId: ACCOUNT_A, status: "available", periodTokens: 400 }],
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result)).not.toContain("access-secret");
  });

  it("limits concurrent upstream account reads to three", async () => {
    const ids = Array.from({ length: 7 }, (_, index) =>
      accountId(`00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`),
    );
    let active = 0;
    let maximum = 0;
    const get = vi.fn<AccountInsightsCoordinatorPort["get"]>(async (id) => {
      active += 1;
      maximum = Math.max(maximum, active);
      await Promise.resolve();
      await Promise.resolve();
      active -= 1;
      return {
        accountId: id,
        fetchedAt: "2026-09-04T10:00:00.000Z",
        profile: { lifetimeTokens: 1 },
      };
    });
    const actions = new DesktopUsageActions(EMPTY_ROUTING_USAGE, undefined, undefined, {
      accounts: {
        list: () =>
          Promise.resolve(ids.map((id, index) => accountRecord(id, `user${index}@example.com`))),
      },
      insights: { get, invalidate: () => undefined },
      clock: { now: () => new Date("2026-09-04T10:30:00.000Z") },
    });

    await actions.accountTokenUsage({
      apiVersion: 1,
      startDate: "2026-09-01",
      endDate: "2026-09-04",
    });

    expect(maximum).toBe(3);
  });
});
