import { describe, expect, it, vi } from "vitest";

import {
  CodexAccountInsightsError,
  probeCodexAccountInsights,
} from "./account-insights-adapter.js";

describe("Codex account insights adapter", () => {
  it("normalizes account access and aggregate profile statistics", async () => {
    const request = vi.fn<typeof fetch>((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/accounts/check")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              accounts: [
                {
                  id: "provider-account",
                  role: "account-owner",
                  structure: "personal",
                  plan_type: "plus",
                  is_zdr: false,
                  is_internal: false,
                  can_access_with_session: true,
                  enable_account_switching: true,
                  is_deactivated: false,
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            profile: { username: "owner", display_name: "Owner" },
            stats: {
              lifetime_tokens: 12_345,
              peak_daily_tokens: 2_345,
              current_streak: 4,
              longest_streak: 9,
              total_threads: 87,
              longest_running_turn_sec: 321,
              fast_mode_usage_percentage: 22.5,
              total_skills_used: 19,
              unique_skills_used: 7,
              most_used_reasoning_effort: "high",
              most_used_reasoning_effort_percentage: 68,
              stats_as_of: "2026-09-03T12:00:00Z",
              top_invocations: [{ name: "shell", type: "tool", usage_count: 44 }],
            },
            generated_at: "2026-09-03T12:01:00Z",
          }),
          { status: 200 },
        ),
      );
    });

    await expect(
      probeCodexAccountInsights({
        accessToken: "access-secret",
        providerAccountId: "provider-account",
        fetch: request,
      }),
    ).resolves.toEqual({
      access: {
        accountSwitchingEnabled: true,
        canAccessWithSession: true,
        deactivated: false,
        internal: false,
        plan: "plus",
        role: "account-owner",
        structure: "personal",
        zeroDataRetention: false,
      },
      profile: {
        currentStreakDays: 4,
        displayName: "Owner",
        fastModeUsagePercent: 22.5,
        generatedAt: "2026-09-03T12:01:00.000Z",
        lifetimeTokens: 12_345,
        longestRunningTurnSeconds: 321,
        longestStreakDays: 9,
        peakDailyTokens: 2_345,
        reasoningEffort: "high",
        reasoningEffortPercent: 68,
        statsAsOf: "2026-09-03T12:00:00.000Z",
        topInvocations: [{ count: 44, kind: "tool", name: "shell" }],
        totalSkillsUsed: 19,
        totalThreads: 87,
        uniqueSkillsUsed: 7,
        username: "owner",
      },
    });
    expect(request).toHaveBeenCalledTimes(2);
    for (const call of request.mock.calls) {
      const headers = call[1]?.headers as Headers;
      expect(headers.get("authorization")).toBe("Bearer access-secret");
      expect(headers.get("chatgpt-account-id")).toBe("provider-account");
      expect(call[1]?.method).toBe("GET");
    }
  });

  it("normalizes canonical daily token buckets and profile metadata", async () => {
    const request = vi.fn<typeof fetch>((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/accounts/check")) {
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            profile: { username: "owner" },
            stats: { peak_daily_tokens: 3_000 },
            lifetime_tokens: 12_345,
            daily_usage_buckets: [
              { start_date: "2026-09-03", tokens: 300 },
              { startDate: "2026-09-01", tokens: 100 },
              { start_date: "2026-09-03", tokens: 250 },
              { start_date: "2026-09-02", tokens: 200 },
              { start_date: "2026-02-31", tokens: 999 },
              { start_date: "2026-09-04", tokens: -1 },
              { start_date: "2026-09-05", tokens: 1.5 },
            ],
            metadata: {
              stats_as_of: "2026-09-03",
              generated_at: "2026-09-04T10:30:00Z",
            },
          }),
          { status: 200 },
        ),
      );
    });

    await expect(
      probeCodexAccountInsights({
        accessToken: "access-secret",
        providerAccountId: "provider-account",
        fetch: request,
      }),
    ).resolves.toMatchObject({
      profile: {
        dailyUsageBuckets: [
          { startDate: "2026-09-01", tokens: 100 },
          { startDate: "2026-09-02", tokens: 200 },
          { startDate: "2026-09-03", tokens: 300 },
        ],
        generatedAt: "2026-09-04T10:30:00.000Z",
        lifetimeTokens: 12_345,
        peakDailyTokens: 3_000,
        statsAsOf: "2026-09-03T00:00:00.000Z",
      },
    });
  });

  it.each([
    { statsKey: "stats", bucketsKey: "daily_usage_buckets" },
    { statsKey: "stats", bucketsKey: "dailyUsageBuckets" },
    { statsKey: "statistics", bucketsKey: "daily_usage_buckets" },
  ])("reads $bucketsKey from $statsKey", async ({ statsKey, bucketsKey }) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({})))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            profile: { username: "owner" },
            [statsKey]: {
              lifetime_tokens: 12_345,
              [bucketsKey]: [
                { start_date: "2026-09-03", tokens: 300 },
                { start_date: "2026-09-01", tokens: 100 },
              ],
              cumulative_daily_usage_buckets: [{ start_date: "2026-09-03", tokens: 12_345 }],
              weekly_usage_buckets: [{ start_date: "2026-09-01", tokens: 9_000 }],
            },
            daily_usage_buckets: [{ start_date: "2026-09-01", tokens: 999 }],
            metadata: { stats_as_of: "2026-09-03", generated_at: "2026-09-04T10:30:00Z" },
          }),
        ),
      );

    await expect(
      probeCodexAccountInsights({
        accessToken: "access-secret",
        providerAccountId: "provider-account",
        fetch: request,
      }),
    ).resolves.toMatchObject({
      profile: {
        lifetimeTokens: 12_345,
        dailyUsageBuckets: [
          { startDate: "2026-09-01", tokens: 100 },
          { startDate: "2026-09-03", tokens: 300 },
        ],
        statsAsOf: "2026-09-03T00:00:00.000Z",
        generatedAt: "2026-09-04T10:30:00.000Z",
      },
    });
  });

  it.each([
    { nested: [], expected: [] },
    { nested: null, expected: [{ startDate: "2026-09-01", tokens: 100 }] },
  ])(
    "preserves empty daily statistics and falls back for null ($nested)",
    async ({ nested, expected }) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(JSON.stringify({})))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              stats: { daily_usage_buckets: nested },
              daily_usage_buckets: [{ start_date: "2026-09-01", tokens: 100 }],
            }),
          ),
        );

      await expect(
        probeCodexAccountInsights({
          accessToken: "access-secret",
          providerAccountId: "provider-account",
          fetch: request,
        }),
      ).resolves.toMatchObject({ profile: { dailyUsageBuckets: expected } });
    },
  );

  it("does not substitute cumulative or weekly statistics for missing daily usage", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({})))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            stats: {
              lifetime_tokens: 12_345,
              cumulative_daily_usage_buckets: [{ start_date: "2026-09-03", tokens: 12_345 }],
              weekly_usage_buckets: [{ start_date: "2026-09-01", tokens: 9_000 }],
            },
          }),
        ),
      );

    await expect(
      probeCodexAccountInsights({
        accessToken: "access-secret",
        providerAccountId: "provider-account",
        fetch: request,
      }),
    ).resolves.toEqual({ profile: { lifetimeTokens: 12_345 } });
  });

  it("keeps partial data when one private endpoint is unavailable", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ stats: { total_threads: 3 } }), { status: 200 }),
      );

    await expect(
      probeCodexAccountInsights({
        accessToken: "access-secret",
        providerAccountId: "provider-account",
        fetch: request,
      }),
    ).resolves.toEqual({ profile: { totalThreads: 3 } });
  });

  it("reports authentication failure without exposing response bodies", async () => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("sensitive-provider-body", { status: 401 })),
    );

    const error = await probeCodexAccountInsights({
      accessToken: "access-secret",
      providerAccountId: "provider-account",
      fetch: request,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CodexAccountInsightsError);
    expect((error as CodexAccountInsightsError).code).toBe("AUTH_REQUIRED");
    expect((error as Error).message).not.toContain("sensitive-provider-body");
  });
});
