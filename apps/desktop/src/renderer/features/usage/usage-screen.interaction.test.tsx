// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  AccountTokenUsageResponse,
  RendererApi,
  UsageSummaryResponse,
} from "@codex-switcher/shared-ipc";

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

function accountTokenUsage(): AccountTokenUsageResponse {
  return {
    accountCount: 0,
    accounts: [],
    apiVersion: 1,
    availableAccountCount: 0,
    coverage: "upstream-account-profile",
    days: [],
    endDate: "2026-07-28",
    fetchedAt: "2026-07-28T12:00:00.000Z",
    lifetimeCoverageCount: 0,
    lifetimeTokens: null,
    periodCoverageCount: 0,
    periodTokens: null,
    startDate: "2026-07-21",
    unavailableAccountCount: 0,
  };
}

describe("UsageScreen interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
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
      getAccountTokenUsage: vi.fn().mockResolvedValue(accountTokenUsage()),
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

    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledTimes(2), { timeout: 3_000 });
    await waitFor(() => {
      expect(screen.getByText("Requests").closest("article")?.textContent).toContain("2");
    });

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("ends stalled account loading, permits retry and ignores the late old response", async () => {
    vi.useFakeTimers();
    let lateResolve!: (value: AccountTokenUsageResponse) => void;
    const getAccountTokenUsage = vi
      .fn<RendererApi["getAccountTokenUsage"]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            lateResolve = resolve;
          }),
      )
      .mockResolvedValue({
        ...accountTokenUsage(),
        lifetimeTokens: 42,
        lifetimeCoverageCount: 1,
        availableAccountCount: 1,
        accountCount: 1,
        accounts: [
          {
            accountId: "00000000-0000-4000-8000-000000000081",
            status: "available",
            periodTokens: null,
            lifetimeTokens: 42,
            peakDailyTokens: null,
            statsAsOf: null,
            generatedAt: null,
          },
        ],
      });
    installRendererApi({
      getAccountTokenUsage,
      getUsageSummary: vi.fn().mockResolvedValue(summary(102711)),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });
    await act(async () => {
      render(<UsageScreen />);
      await Promise.resolve();
    });
    expect(screen.getByText("Loading account token activity…")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(screen.queryByText("Loading account token activity…")).toBeNull();
    const retry = screen.getByRole("button", { name: "Retry account activity" });
    await act(async () => {
      retry.click();
      await Promise.resolve();
    });
    expect(getAccountTokenUsage).toHaveBeenCalledTimes(2);
    expect(getAccountTokenUsage.mock.calls[1]?.[2]).toBe(true);
    await act(async () => {
      lateResolve(accountTokenUsage());
      await Promise.resolve();
    });
    expect(
      screen.getByText("Lifetime reported", { selector: ".summary-card__label" }).closest("article")
        ?.textContent,
    ).toContain("42");
  });

  it("offers retry for partial account data while preserving the available totals", async () => {
    const partial: AccountTokenUsageResponse = {
      ...accountTokenUsage(),
      accountCount: 1,
      unavailableAccountCount: 1,
      accounts: [
        {
          accountId: "00000000-0000-4000-8000-000000000081",
          status: "unavailable",
          reason: "timeout",
        },
      ],
    };
    installRendererApi({
      getAccountTokenUsage: vi.fn().mockResolvedValue(partial),
      getUsageSummary: vi.fn().mockResolvedValue(summary(1)),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });
    render(<UsageScreen />);
    expect(await screen.findByRole("button", { name: "Retry account activity" })).toBeTruthy();
    expect(screen.getByText(/Some account reads exceeded/)).toBeTruthy();
  });

  it("ignores a late account response after selecting a different date range", async () => {
    let oldResolve!: (response: AccountTokenUsageResponse) => void;
    const getAccountTokenUsage = vi
      .fn<RendererApi["getAccountTokenUsage"]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            oldResolve = resolve;
          }),
      )
      .mockResolvedValue({
        ...accountTokenUsage(),
        lifetimeTokens: 99,
        lifetimeCoverageCount: 1,
        availableAccountCount: 1,
        accountCount: 1,
        accounts: [
          {
            accountId: "00000000-0000-4000-8000-000000000081",
            status: "available",
            periodTokens: null,
            lifetimeTokens: 99,
            peakDailyTokens: null,
            statsAsOf: null,
            generatedAt: null,
          },
        ],
      });
    installRendererApi({
      getAccountTokenUsage,
      getUsageSummary: vi.fn().mockResolvedValue(summary(1)),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });
    render(<UsageScreen />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(getAccountTokenUsage).toHaveBeenCalledTimes(2));
    await act(async () => {
      oldResolve(accountTokenUsage());
      await Promise.resolve();
    });
    expect(
      screen.getByText("Lifetime reported", { selector: ".summary-card__label" }).closest("article")
        ?.textContent,
    ).toContain("99");
    expect(screen.queryByText("Loading account token activity…")).toBeNull();
  });

  it("throttles bursts of usage invalidations", async () => {
    vi.useFakeTimers();
    let notify: (() => void) | undefined;
    const getUsageSummary = vi.fn().mockResolvedValue(summary(1));
    installRendererApi({
      getUsageSummary,
      getAccountTokenUsage: vi.fn().mockResolvedValue(accountTokenUsage()),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
      onUsageChanged: (listener) => {
        notify = listener;
        return () => undefined;
      },
    });
    await act(async () => {
      render(<UsageScreen />);
      await Promise.resolve();
    });
    act(() => {
      for (let i = 0; i < 100; i++) notify?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(getUsageSummary).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getUsageSummary).toHaveBeenCalledTimes(2);
  });

  it("waits between completed slow local summaries instead of running them continuously", async () => {
    vi.useFakeTimers();
    let notify: (() => void) | undefined;
    let finish!: (value: UsageSummaryResponse) => void;
    const getUsageSummary = vi
      .fn<RendererApi["getUsageSummary"]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(summary(2));
    installRendererApi({
      getUsageSummary,
      getAccountTokenUsage: vi.fn().mockResolvedValue(accountTokenUsage()),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
      onUsageChanged: (listener) => {
        notify = listener;
        return () => undefined;
      },
    });
    await act(async () => {
      render(<UsageScreen />);
      await Promise.resolve();
    });
    act(() => notify?.());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      finish(summary(1));
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(getUsageSummary).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getUsageSummary).toHaveBeenCalledTimes(2);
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
      getAccountTokenUsage: vi.fn().mockResolvedValue(accountTokenUsage()),
      getIntegrationMode,
      getUsageSummary: vi.fn().mockResolvedValue(summary(1)),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });

    render(<UsageScreen />);
    await waitFor(() => expect(getIntegrationMode).toHaveBeenCalledOnce());
    expect(
      screen.queryByText("Detailed local collection is paused in native manual mode"),
    ).toBeNull();

    act(() => notifyAppSummaryChanged());

    expect(
      await screen.findByText("Detailed local collection is paused in native manual mode"),
    ).toBeTruthy();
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
      getAccountTokenUsage: vi.fn().mockResolvedValue(accountTokenUsage()),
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

  it("loads the selected all-account range and retries it without the cache", async () => {
    const getAccountTokenUsage = vi
      .fn<RendererApi["getAccountTokenUsage"]>()
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValue(accountTokenUsage());
    installRendererApi({
      getAccountTokenUsage,
      getIntegrationMode: vi.fn().mockResolvedValue({
        apiVersion: 1,
        mode: "native-manual",
        activeAccountId: null,
        available: true,
        errorCode: null,
      }),
      getUsageSummary: vi.fn().mockResolvedValue(summary(1)),
      listAccounts: vi.fn().mockResolvedValue({ apiVersion: 1, accounts: [] }),
    });

    render(<UsageScreen />);
    const user = userEvent.setup();

    await waitFor(() => expect(getAccountTokenUsage).toHaveBeenCalledTimes(1));
    expect(getAccountTokenUsage.mock.calls[0]?.[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(getAccountTokenUsage.mock.calls[0]?.[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(getAccountTokenUsage.mock.calls[0]?.[2]).toBe(false);

    await user.click(await screen.findByRole("button", { name: "Retry account activity" }));
    await waitFor(() => expect(getAccountTokenUsage).toHaveBeenCalledTimes(2));
    expect(getAccountTokenUsage.mock.calls[1]?.[2]).toBe(true);

    await user.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(getAccountTokenUsage).toHaveBeenCalledTimes(3));
    expect(getAccountTokenUsage.mock.calls[2]?.[0]).toBe(getAccountTokenUsage.mock.calls[2]?.[1]);
    expect(getAccountTokenUsage.mock.calls[2]?.[2]).toBe(false);
  });
});
