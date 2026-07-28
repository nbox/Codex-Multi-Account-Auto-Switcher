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

    expect(markup).toContain("Collection paused in native manual mode");
    expect(markup).toContain("previously recorded through automatic integration");
  });
});
