import { IPC_API_VERSION, ipcChannels, type UsageHistoryStorage } from "@codex-switcher/shared-ipc";
import { describe, expect, it, vi } from "vitest";

import type { InvokeHandler, IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import { IpcUsageService } from "./ipc-usage-service.js";

const STORAGE: UsageHistoryStorage = {
  budgetBytes: 100 * 1024 * 1024,
  usedBytes: 1_048_576,
  oldestRetainedAt: "2026-07-28T00:00:00.000Z",
  eventCount: 4,
  requestCount: 1,
  tokenRecordCount: 1,
};

class TestEndpoint implements IpcEndpoint {
  readonly handlers = new Map<string, InvokeHandler>();

  public register(channel: string, handler: InvokeHandler): void {
    this.handlers.set(channel, handler);
  }

  public unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcUsageService", () => {
  it("validates, delegates, and unregisters summary, budget, and clear actions", async () => {
    const summary = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      startAt: "2026-07-28T00:00:00.000Z",
      endAt: "2026-07-29T00:00:00.000Z",
      coverage: "automatic-router-only",
      observedEventCount: 4,
      requestCount: 1,
      completedCount: 1,
      failedCount: 0,
      switchedRequestCount: 0,
      activeAccountSwitchCount: 0,
      accounts: [],
      timeline: [],
      storage: STORAGE,
      tokenUsage: {
        totals: {
          responseCount: 1,
          inputTokens: 10,
          cachedInputTokens: 0,
          outputTokens: 5,
          reasoningOutputTokens: 0,
          totalTokens: 15,
        },
        accounts: [],
        models: [],
        days: [],
      },
    });
    const setHistoryBudget = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      storage: { ...STORAGE, budgetBytes: 50 * 1024 * 1024 },
    });
    const historyStatus = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      storage: STORAGE,
    });
    const clearHistory = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      deletedRequestCount: 1,
      deletedEventCount: 4,
      deletedDecisionCount: 0,
      deletedTokenRecordCount: 1,
      storage: {
        ...STORAGE,
        usedBytes: 0,
        oldestRetainedAt: null,
        eventCount: 0,
        requestCount: 0,
        tokenRecordCount: 0,
      },
    });
    const endpoint = new TestEndpoint();
    const service = new IpcUsageService(endpoint, {
      summary,
      historyStatus,
      setHistoryBudget,
      clearHistory,
    });
    service.start();

    await expect(
      endpoint.handlers.get(ipcChannels.getUsageSummary)?.({
        apiVersion: 1,
        startAt: "2026-07-28T00:00:00.000Z",
        endAt: "2026-07-29T00:00:00.000Z",
      }),
    ).resolves.toMatchObject({ requestCount: 1 });
    await expect(
      endpoint.handlers.get(ipcChannels.getUsageHistoryStatus)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ storage: STORAGE });
    await expect(
      endpoint.handlers.get(ipcChannels.setUsageHistoryBudget)?.({
        apiVersion: 1,
        budgetBytes: 50 * 1024 * 1024,
      }),
    ).resolves.toMatchObject({ storage: { budgetBytes: 50 * 1024 * 1024 } });
    await expect(
      endpoint.handlers.get(ipcChannels.clearUsageHistory)?.({
        apiVersion: 1,
        confirmed: true,
      }),
    ).resolves.toMatchObject({ deletedEventCount: 4 });
    await expect(
      endpoint.handlers.get(ipcChannels.setUsageHistoryBudget)?.({
        apiVersion: 1,
        budgetBytes: 123,
      }),
    ).rejects.toThrow();

    expect(setHistoryBudget).toHaveBeenCalledWith(50 * 1024 * 1024);
    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
