import type { RoutingUsageRepository, TokenUsageRepository } from "@codex-switcher/core";
import {
  IPC_API_VERSION,
  type ClearUsageHistoryResponse,
  type SetUsageHistoryBudgetResponse,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
  type UsageHistoryStatusResponse,
} from "@codex-switcher/shared-ipc";

import type { UsageActions } from "./ipc-usage-service.js";
import type { UsageHistoryController } from "./usage-history-controller.js";

export class DesktopUsageActions implements UsageActions {
  public constructor(
    private readonly routingUsage: RoutingUsageRepository,
    private readonly tokenUsage?: TokenUsageRepository,
    private readonly history?: UsageHistoryController,
  ) {}

  public async summary(
    request: UsageSummaryRequest = {
      apiVersion: IPC_API_VERSION,
      startAt: "1970-01-01T00:00:00.000Z",
      endAt: "9999-12-31T23:59:59.999Z",
    },
  ): Promise<UsageSummaryResponse> {
    const emptyTokenUsage = {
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
    };
    const [routingUsage, tokenUsage, storage] = await Promise.all([
      this.routingUsage.summarize(request.startAt, request.endAt),
      this.tokenUsage?.summarize(request.startAt, request.endAt) ??
        Promise.resolve(emptyTokenUsage),
      this.history?.inspect() ??
        Promise.resolve({
          budgetBytes: 100 * 1024 * 1024,
          usedBytes: 0,
          oldestRetainedAt: null,
          eventCount: 0,
          requestCount: 0,
          tokenRecordCount: 0,
        }),
    ]);

    return {
      apiVersion: IPC_API_VERSION,
      startAt: request.startAt,
      endAt: request.endAt,
      coverage: "automatic-router-only",
      observedEventCount: routingUsage.observedEventCount,
      requestCount: routingUsage.requestCount,
      completedCount: routingUsage.completedCount,
      failedCount: routingUsage.failedCount,
      switchedRequestCount: routingUsage.switchedRequestCount,
      activeAccountSwitchCount: routingUsage.activeAccountSwitchCount,
      accounts: [...routingUsage.accounts],
      timeline: [...routingUsage.days],
      storage,
      tokenUsage: {
        totals: tokenUsage.totals,
        accounts: [...tokenUsage.accounts],
        models: [...tokenUsage.models],
        days: [...tokenUsage.days],
      },
    };
  }

  public async setHistoryBudget(budgetBytes: number): Promise<SetUsageHistoryBudgetResponse> {
    if (this.history === undefined) throw new Error("Usage history maintenance is unavailable");
    return {
      apiVersion: IPC_API_VERSION,
      storage: await this.history.setBudgetBytes(budgetBytes),
    };
  }

  public async historyStatus(): Promise<UsageHistoryStatusResponse> {
    if (this.history === undefined) throw new Error("Usage history maintenance is unavailable");
    return {
      apiVersion: IPC_API_VERSION,
      storage: await this.history.inspect(),
    };
  }

  public async clearHistory(): Promise<ClearUsageHistoryResponse> {
    if (this.history === undefined) throw new Error("Usage history maintenance is unavailable");
    const result = await this.history.clear();
    return {
      apiVersion: IPC_API_VERSION,
      deletedRequestCount: result.deletedRequestCount,
      deletedEventCount: result.deletedEventCount,
      deletedDecisionCount: result.deletedDecisionCount,
      deletedTokenRecordCount: result.deletedTokenRecordCount,
      storage: result.after,
    };
  }
}
