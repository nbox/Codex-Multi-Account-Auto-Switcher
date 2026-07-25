import { accountId } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import { consumeCodexQuotaReset, probeCodexUsage } from "./usage-adapter.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000061");

describe("Codex WHAM usage adapter", () => {
  it("normalizes real weekly/5-hour/additional response shapes and reset credits", async () => {
    const request = vi.fn<typeof fetch>((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/usage")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              plan_type: "plus",
              rate_limit: {
                primary_window: {
                  used_percent: 78,
                  limit_window_seconds: 604_800,
                  reset_at: 1_785_422_586,
                },
                secondary_window: null,
              },
              additional_rate_limits: [
                {
                  limit_name: "Codex Spark",
                  metered_feature: "codex-spark",
                  rate_limit: {
                    primary_window: {
                      used_percent: 10,
                      limit_window_seconds: 18_000,
                      reset_at: 1_785_000_000,
                    },
                  },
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
            available_count: 1,
            credits: [
              {
                id: "RateLimitResetCredit_fixture",
                reset_type: "codexRateLimits",
                status: "available",
                granted_at: "2026-07-01T00:00:00.000Z",
                expires_at: "2026-07-31T00:00:00.000Z",
                title: "Full reset (Weekly + 5 hr)",
              },
            ],
          }),
          { status: 200 },
        ),
      );
    });

    const result = await probeCodexUsage({
      accountId: ACCOUNT_ID,
      providerAccountId: "provider-account",
      accessToken: "access-secret",
      now: () => new Date("2026-07-23T20:00:00.000Z"),
      fetch: request,
    });

    expect(result.snapshot.windows).toMatchObject([
      { kind: "weekly", usedPercent: 78, limitId: "codex" },
      { kind: "short", usedPercent: 10, limitId: "codex-spark", limitName: "Codex Spark" },
    ]);
    expect(result.snapshot.resetCredits).toMatchObject({ availableCount: 1 });
    expect(request).toHaveBeenCalledTimes(2);
    const firstCall = request.mock.calls[0];
    expect(firstCall?.[0]).toBeDefined();
    const firstUrl =
      typeof firstCall?.[0] === "string"
        ? firstCall[0]
        : firstCall?.[0] instanceof URL
          ? firstCall[0].toString()
          : firstCall?.[0]?.url;
    expect(firstUrl).toContain("/wham/usage");
    expect(firstCall?.[1]).toMatchObject({ method: "GET" });
    expect(firstCall?.[1]?.headers).toBeInstanceOf(Headers);
  });

  it("consumes a reset with an idempotency key and account-scoped headers", async () => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(JSON.stringify({ outcome: "reset" }), { status: 200 })),
    );
    await expect(
      consumeCodexQuotaReset({
        providerAccountId: "provider-account",
        accessToken: "access-secret",
        idempotencyKey: "fixture-idempotency-key",
        creditId: "RateLimitResetCredit_fixture",
        fetch: request,
      }),
    ).resolves.toBe("reset");
    const options = request.mock.calls[0]?.[1];
    expect(options).toMatchObject({ method: "POST" });
    const body = options?.body;
    expect(typeof body).toBe("string");
    if (typeof body !== "string") throw new Error("Expected a JSON request body");
    expect(JSON.parse(body) as unknown).toEqual({
      redeem_request_id: "fixture-idempotency-key",
      credit_id: "RateLimitResetCredit_fixture",
    });
    const headers = options?.headers as Headers;
    expect(headers.get("chatgpt-account-id")).toBe("provider-account");
  });
});
