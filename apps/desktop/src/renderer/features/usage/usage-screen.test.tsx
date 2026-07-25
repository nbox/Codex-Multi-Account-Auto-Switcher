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
          observedEventCount: 5,
          requestCount: 2,
          completedCount: 1,
          failedCount: 1,
          switchedRequestCount: 1,
          accounts: [
            {
              accountId: "00000000-0000-4000-8000-000000000081",
              requestCount: 2,
              completedCount: 1,
              failedCount: 1,
            },
          ],
          timeline: [
            {
              date: "2026-07-23",
              requestCount: 2,
              completedCount: 1,
              failedCount: 1,
              switchedRequestCount: 1,
            },
          ],
        }}
      />,
    );
    expect(markup).toContain("Request usage");
    expect(markup).toContain("Last 10,000 events");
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
          observedEventCount: 0,
          requestCount: 0,
          completedCount: 0,
          failedCount: 0,
          switchedRequestCount: 0,
          accounts: [],
          timeline: [],
        }}
      />,
    );
    expect(markup).toContain("No routing events have been recorded yet.");
  });
});
