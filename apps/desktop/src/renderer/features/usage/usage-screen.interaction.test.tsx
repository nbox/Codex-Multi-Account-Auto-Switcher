// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RendererApi, UsageSummaryResponse } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../../test/install-renderer-api.js";
import { UsageScreen } from "./usage-screen.js";

function summary(requestCount: number): UsageSummaryResponse {
  return {
    accounts: [],
    activeAccountSwitchCount: 0,
    apiVersion: 1,
    completedCount: requestCount,
    coverage: "automatic-router-only",
    endAt: "2026-07-28T00:00:00.000Z",
    failedCount: 0,
    observedEventCount: requestCount,
    requestCount,
    startAt: "2026-07-21T00:00:00.000Z",
    switchedRequestCount: 0,
    timeline: [],
    tokenUsage: {
      accounts: [],
      days: [],
      models: [],
      totals: {
        cachedInputTokens: 0,
        inputTokens: requestCount * 10,
        outputTokens: requestCount * 5,
        reasoningOutputTokens: 0,
        responseCount: requestCount,
        totalTokens: requestCount * 15,
      },
    },
  };
}

describe("UsageScreen interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("refreshes visible statistics after a debounced local usage event", async () => {
    let usageListener: (() => void) | undefined;
    const getUsageSummary = vi
      .fn<RendererApi["getUsageSummary"]>()
      .mockResolvedValueOnce(summary(1))
      .mockResolvedValue(summary(2));
    const unsubscribe = vi.fn();
    const onUsageChanged = vi.fn<RendererApi["onUsageChanged"]>((listener) => {
      usageListener = listener;
      return unsubscribe;
    });
    installRendererApi({
      getUsageSummary,
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
      onUsageChanged,
    });

    const { unmount } = render(<UsageScreen />);

    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledTimes(1));
    const firstRequestCard = (await screen.findByText("Requests")).closest("article");
    expect(firstRequestCard?.textContent).toContain("1");

    if (usageListener === undefined) throw new Error("Usage listener was not registered");
    act(() => usageListener?.());

    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.getByText("Requests").closest("article")?.textContent).toContain("2");
    });

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
