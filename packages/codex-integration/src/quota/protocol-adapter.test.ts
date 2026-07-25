import { accountId } from "@codex-switcher/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createCodexQuotaProbeHttpClient,
  parseQuotaHeaders,
  probeQuota,
  type QuotaProbeHttpClient,
} from "./protocol-adapter.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000021");
const OBSERVED = new Date("2026-07-22T00:00:00.000Z");

function quotaHeaders(overrides: Record<string, string> = {}): Headers {
  return new Headers({
    "x-codex-primary-used-percent": "32",
    "x-codex-primary-window-minutes": "300",
    "x-codex-primary-reset-after-seconds": "120",
    "x-codex-secondary-used-percent": "64",
    "x-codex-secondary-window-minutes": "10080",
    "x-codex-secondary-reset-at": "2026-07-29T00:00:00.000Z",
    ...overrides,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("quota protocol adapter", () => {
  it("builds the bounded Codex Responses probe with an ephemeral credential", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 200,
        headers: quotaHeaders(),
      }),
    );
    const client = createCodexQuotaProbeHttpClient({
      fetch: fetchMock,
      providerAccountId: "provider-account-a",
    });
    const response = await client.request({
      accessToken: "fixture-access-secret",
      model: "gpt-5.6-sol",
      signal: new AbortController().signal,
    });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe("https://chatgpt.com/backend-api/codex/responses");
    const init = call?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer fixture-access-secret");
    expect(headers.get("chatgpt-account-id")).toBe("provider-account-a");
    expect(headers.get("openai-beta")).toBe("responses=experimental");
    expect(headers.get("originator")).toBe("codex_cli_rs");
    if (typeof init?.body !== "string") throw new Error("Probe body was not serialized");
    const body: unknown = JSON.parse(init.body);
    expect(body).toMatchObject({
      model: "gpt-5.6-sol",
      store: false,
      stream: true,
    });
    expect(JSON.stringify(response)).not.toContain("fixture-access-secret");
  });

  it("normalizes independent primary and secondary windows without raw headers", () => {
    const parsed = parseQuotaHeaders({
      accountId: ACCOUNT_ID,
      headers: quotaHeaders(),
      modelFamily: "gpt-5.6-sol",
      observedAt: OBSERVED,
      status: 429,
    });
    expect(parsed).toMatchObject({
      httpStatus: 429,
      snapshot: {
        accountId: ACCOUNT_ID,
        modelFamily: "gpt-5.6-sol",
        capturedAt: "2026-07-22T00:00:00.000Z",
        staleAfter: "2026-07-22T00:05:00.000Z",
        windows: [
          {
            kind: "short",
            usedPercent: 32,
            remainingPercent: 68,
            resetsAt: "2026-07-22T00:02:00.000Z",
            confidence: "estimated",
          },
          {
            kind: "weekly",
            usedPercent: 64,
            remainingPercent: 36,
            resetsAt: "2026-07-29T00:00:00.000Z",
            confidence: "estimated",
          },
        ],
      },
      unknownHeaders: [],
    });
    expect(JSON.stringify(parsed)).not.toMatch(/authorization|token|rawHeaders/i);
  });

  it("keeps changed window names as name-only diagnostics and never treats them as eligibility", () => {
    const parsed = parseQuotaHeaders({
      accountId: ACCOUNT_ID,
      headers: new Headers({
        "x-codex-experimental-window-used-percent": "99",
        "x-codex-primary-used-percent": "not-a-number",
      }),
      observedAt: OBSERVED,
      status: 200,
    });
    expect(parsed?.snapshot.windows).toEqual([]);
    expect(parsed?.unknownHeaders).toEqual(["x-codex-experimental-window-used-percent"]);
    expect(JSON.stringify(parsed)).not.toContain("99");
  });

  it("normalizes the observed additional quota window independently", () => {
    const parsed = parseQuotaHeaders({
      accountId: ACCOUNT_ID,
      headers: new Headers({
        "x-codex-additional-used-percent": "25",
        "x-codex-additional-window-minutes": "43200",
        "x-codex-additional-reset-after-seconds": "3600",
      }),
      observedAt: OBSERVED,
      status: 200,
    });
    expect(parsed?.snapshot.windows).toEqual([
      {
        kind: "monthly",
        usedPercent: 25,
        remainingPercent: 75,
        durationSeconds: 2_592_000,
        resetsAt: "2026-07-22T01:00:00.000Z",
        observedAt: "2026-07-22T00:00:00.000Z",
        source: "response-headers",
        confidence: "estimated",
      },
    ]);
    expect(parsed?.unknownHeaders).toEqual([]);
  });

  it("parses explicit comparable absolute capacity only when its unit is present", () => {
    const parsed = parseQuotaHeaders({
      accountId: ACCOUNT_ID,
      headers: quotaHeaders({
        "x-codex-primary-remaining": "15",
        "x-codex-primary-limit": "20",
        "x-codex-primary-unit": "requests",
        "x-codex-primary-comparability-key": "responses-standard",
      }),
      observedAt: OBSERVED,
      status: 200,
    });
    expect(parsed?.snapshot.windows[0]?.absolute).toEqual({
      remaining: 15,
      capacity: 20,
      unit: "requests",
      comparabilityKey: "responses-standard",
    });

    const missingUnit = parseQuotaHeaders({
      accountId: ACCOUNT_ID,
      headers: quotaHeaders({
        "x-codex-primary-remaining": "15",
        "x-codex-primary-limit": "20",
      }),
      observedAt: OBSERVED,
      status: 200,
    });
    expect(missingUnit?.snapshot.windows[0]?.absolute).toBeUndefined();
  });

  it("tries models sequentially, accepts quota headers on 429, and returns no credential", async () => {
    const request = vi
      .fn<QuotaProbeHttpClient["request"]>()
      .mockResolvedValueOnce({ status: 400, headers: new Headers() })
      .mockResolvedValueOnce({ status: 429, headers: quotaHeaders() });
    const result = await probeQuota(
      { request },
      {
        accountId: ACCOUNT_ID,
        accessToken: "fixture-access-secret",
        model: "unsupported-model",
        fallbackModels: ["supported-model"],
        now: () => OBSERVED,
      },
    );
    expect(result).toMatchObject({ model: "supported-model", status: 429 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([input]) => input.model)).toEqual([
      "unsupported-model",
      "supported-model",
    ]);
    expect(JSON.stringify(result)).not.toContain("fixture-access-secret");
  });

  it("maps authentication rejection and a stalled request to typed, redacted failures", async () => {
    const rejected = vi.fn<QuotaProbeHttpClient["request"]>().mockResolvedValue({
      status: 401,
      headers: new Headers(),
    });
    await expect(
      probeQuota(
        { request: rejected },
        {
          accountId: ACCOUNT_ID,
          accessToken: "fixture-access-secret",
          model: "test-model",
          fallbackModels: [],
        },
      ),
    ).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
      message: "Quota probe requires authentication",
    });

    vi.useFakeTimers();
    const stalled = vi.fn<QuotaProbeHttpClient["request"]>(() => new Promise(() => undefined));
    const pending = probeQuota(
      { request: stalled },
      {
        accountId: ACCOUNT_ID,
        accessToken: "fixture-access-secret",
        model: "test-model",
        fallbackModels: [],
        timeoutMs: 1_000,
      },
    );
    const assertion = expect(pending).rejects.toMatchObject({
      code: "TIMED_OUT",
      message: "Quota probe timed out",
    });
    await vi.advanceTimersByTimeAsync(1_001);
    await assertion;
  });
});
