import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { UsagePanel } from "./usage-screen.js";

describe("UsagePanel", () => {
  it("renders bounded local statistics and account activity without payload data", () => {
    const markup = renderToStaticMarkup(
      <UsagePanel
        error={null}
        summary={{
          apiVersion: 1,
          startAt: "2026-07-23T00:00:00.000Z",
          endAt: "2026-07-24T00:00:00.000Z",
          coverage: "automatic-router-only",
          observedEventCount: 5,
          requestCount: 2,
          completedCount: 1,
          failedCount: 1,
          switchedRequestCount: 1,
          activeAccountSwitchCount: 1,
          accounts: [
            {
              accountId: "00000000-0000-4000-8000-000000000081",
              requestCount: 2,
              completedCount: 1,
              failedCount: 1,
            },
          ],
          storage: {
            budgetBytes: 100 * 1024 * 1024,
            usedBytes: 1_048_576,
            oldestRetainedAt: "2026-07-23T00:00:00.000Z",
            eventCount: 5,
            requestCount: 2,
            tokenRecordCount: 1,
          },
          timeline: [
            {
              date: "2026-07-23",
              requestCount: 2,
              completedCount: 1,
              failedCount: 1,
              switchedRequestCount: 1,
              activeAccountSwitchCount: 1,
            },
          ],
          tokenUsage: {
            totals: {
              responseCount: 1,
              inputTokens: 100,
              cachedInputTokens: 20,
              outputTokens: 50,
              reasoningOutputTokens: 10,
              totalTokens: 150,
            },
            accounts: [
              {
                accountId: "00000000-0000-4000-8000-000000000081",
                responseCount: 1,
                inputTokens: 100,
                cachedInputTokens: 20,
                outputTokens: 50,
                reasoningOutputTokens: 10,
                totalTokens: 150,
              },
            ],
            models: [
              {
                model: "gpt-5",
                responseCount: 1,
                inputTokens: 100,
                cachedInputTokens: 20,
                outputTokens: 50,
                reasoningOutputTokens: 10,
                totalTokens: 150,
              },
            ],
            days: [
              {
                date: "2026-07-23",
                responseCount: 1,
                inputTokens: 100,
                cachedInputTokens: 20,
                outputTokens: 50,
                reasoningOutputTokens: 10,
                totalTokens: 150,
              },
            ],
          },
        }}
      />,
    );
    expect(markup).toContain("Request usage");
    expect(markup).toContain("Usage history storage");
    expect(markup).toContain("1 of 100 MiB used.");
    expect(markup).toContain("Clear statistics");
    expect(markup).not.toContain("Routing: complete selected interval");
    expect(markup.match(/type="date"/gu)).toHaveLength(2);
    expect(markup).toContain("Token usage by account");
    expect(markup).toContain("Token usage by model");
    expect(markup).toContain("Token usage by day");
    expect(markup).toContain("Active account changes");
    expect(markup).toContain("gpt-5");
    expect(markup).toContain("Account activity");
    expect(markup).not.toContain("accessToken");
    expect(markup).not.toContain("authorization");
  });

  it("explains the empty state", () => {
    const markup = renderToStaticMarkup(
      <UsagePanel
        error={null}
        summary={{
          apiVersion: 1,
          startAt: "2026-07-23T00:00:00.000Z",
          endAt: "2026-07-24T00:00:00.000Z",
          coverage: "automatic-router-only",
          observedEventCount: 0,
          requestCount: 0,
          completedCount: 0,
          failedCount: 0,
          switchedRequestCount: 0,
          activeAccountSwitchCount: 0,
          accounts: [],
          storage: {
            budgetBytes: 100 * 1024 * 1024,
            usedBytes: 0,
            oldestRetainedAt: null,
            eventCount: 0,
            requestCount: 0,
            tokenRecordCount: 0,
          },
          timeline: [],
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
        }}
      />,
    );
    expect(markup).toContain("No routing events have been recorded yet.");
    expect(markup).toContain("No usage statistics are stored yet.");
  });

  it("keeps historical data visible while explaining that native collection is paused", () => {
    const markup = renderToStaticMarkup(
      <UsagePanel collectionPaused error={null} summary={null} />,
    );

    expect(markup).toContain("Detailed local collection is paused in native manual mode");
    expect(markup).toContain("Account-wide token activity is still available above.");
  });

  it("renders partial upstream token activity without replacing unavailable values with zero", () => {
    const markup = renderToStaticMarkup(
      <UsagePanel
        accountLabels={{
          "00000000-0000-4000-8000-000000000081": "Available account",
          "00000000-0000-4000-8000-000000000082": "Unavailable account",
        }}
        accountTokenUsage={{
          apiVersion: 1,
          coverage: "upstream-account-profile",
          startDate: "2026-07-21",
          endDate: "2026-07-28",
          fetchedAt: "2026-07-28T12:00:00.000Z",
          accountCount: 2,
          availableAccountCount: 1,
          unavailableAccountCount: 1,
          periodCoverageCount: 1,
          lifetimeCoverageCount: 0,
          periodTokens: 1_250,
          lifetimeTokens: null,
          days: [
            { date: "2026-07-27", tokens: 500 },
            { date: "2026-07-28", tokens: 750 },
          ],
          accounts: [
            {
              accountId: "00000000-0000-4000-8000-000000000081",
              status: "available",
              periodTokens: 1_250,
              lifetimeTokens: null,
              peakDailyTokens: 750,
              statsAsOf: "2026-07-28T10:00:00.000Z",
              generatedAt: null,
            },
            {
              accountId: "00000000-0000-4000-8000-000000000082",
              status: "unavailable",
            },
          ],
        }}
        error={null}
        summary={null}
      />,
    );

    expect(markup).toContain("All-account token activity");
    expect(markup).toContain("1,250");
    expect(markup).toContain("Available account");
    expect(markup).toContain("Unavailable account");
    expect(markup).toContain("1 of 2 accounts returned token activity");
    expect(markup).toContain("Not reported");
    expect(markup).not.toContain(">0<");
  });

  it("keeps local history visible when upstream token activity fails", () => {
    const markup = renderToStaticMarkup(
      <UsagePanel
        accountTokenUsageError="Account token activity is temporarily unavailable."
        error={null}
        summary={{
          apiVersion: 1,
          startAt: "2026-07-23T00:00:00.000Z",
          endAt: "2026-07-24T00:00:00.000Z",
          coverage: "automatic-router-only",
          observedEventCount: 0,
          requestCount: 0,
          completedCount: 0,
          failedCount: 0,
          switchedRequestCount: 0,
          activeAccountSwitchCount: 0,
          accounts: [],
          storage: {
            budgetBytes: 100 * 1024 * 1024,
            usedBytes: 0,
            oldestRetainedAt: null,
            eventCount: 0,
            requestCount: 0,
            tokenRecordCount: 0,
          },
          timeline: [],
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
        }}
      />,
    );

    expect(markup).toContain("Account token activity is temporarily unavailable.");
    expect(markup).toContain("Usage history storage");
    expect(markup).toContain("Request usage");
  });
});
