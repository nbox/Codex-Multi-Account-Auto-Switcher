// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RendererApi, UsageSummaryResponse } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../../test/install-renderer-api.js";
import { notifyAppSummaryChanged } from "../../app-summary-events.js";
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
    storage: {
      budgetBytes: 100 * 1024 * 1024,
      usedBytes: 1_048_576,
      oldestRetainedAt: "2026-07-21T00:00:00.000Z",
      eventCount: requestCount,
      requestCount,
      tokenRecordCount: requestCount,
    },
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
      getIntegrationMode: vi.fn().mockResolvedValue({
        apiVersion: 1,
        mode: "automatic-router",
        activeAccountId: null,
        available: true,
        errorCode: null,
      }),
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

  it("updates the collection notice when integration mode changes", async () => {
    const getIntegrationMode = vi
      .fn<RendererApi["getIntegrationMode"]>()
      .mockResolvedValueOnce({
        apiVersion: 1,
        mode: "automatic-router",
        activeAccountId: null,
        available: true,
        errorCode: null,
      })
      .mockResolvedValue({
        apiVersion: 1,
        mode: "native-manual",
        activeAccountId: "00000000-0000-4000-8000-000000000081",
        available: true,
        errorCode: null,
      });
    installRendererApi({
      getIntegrationMode,
      getUsageSummary: vi.fn().mockResolvedValue(summary(1)),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });

    render(<UsageScreen />);
    await waitFor(() => expect(getIntegrationMode).toHaveBeenCalledOnce());
    expect(screen.queryByText("Collection paused in native manual mode")).toBeNull();

    act(() => notifyAppSummaryChanged());

    expect(await screen.findByText("Collection paused in native manual mode")).toBeTruthy();
    expect(getIntegrationMode).toHaveBeenCalledTimes(2);
  });

  it("clears local usage statistics only after explicit confirmation", async () => {
    const clearUsageHistory = vi.fn<RendererApi["clearUsageHistory"]>().mockResolvedValue({
      apiVersion: 1,
      deletedDecisionCount: 1,
      deletedEventCount: 4,
      deletedRequestCount: 1,
      deletedTokenRecordCount: 1,
      storage: {
        budgetBytes: 100 * 1024 * 1024,
        eventCount: 0,
        oldestRetainedAt: null,
        requestCount: 0,
        tokenRecordCount: 0,
        usedBytes: 0,
      },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    installRendererApi({
      clearUsageHistory,
      getIntegrationMode: vi.fn().mockResolvedValue({
        apiVersion: 1,
        mode: "automatic-router",
        activeAccountId: null,
        available: true,
        errorCode: null,
      }),
      getUsageSummary: vi.fn().mockResolvedValue(summary(1)),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });

    render(<UsageScreen />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Clear statistics" }));

    expect(confirm).toHaveBeenCalledOnce();
    await waitFor(() => expect(clearUsageHistory).toHaveBeenCalledOnce());
    expect(clearUsageHistory).toHaveBeenCalledWith();
    expect(await screen.findByText("Statistics cleared. Request groups removed: 1.")).toBeTruthy();
  });
});
