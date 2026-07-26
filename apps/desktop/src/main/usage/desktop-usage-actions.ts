import type { RoutingUsageRepository, TokenUsageRepository } from "@codex-switcher/core";
import {
  IPC_API_VERSION,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
} from "@codex-switcher/shared-ipc";

import type { UsageActions } from "./ipc-usage-service.js";

export class DesktopUsageActions implements UsageActions {
  public constructor(
    private readonly routingUsage: RoutingUsageRepository,
    private readonly tokenUsage?: TokenUsageRepository,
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
    const [routingUsage, tokenUsage] = await Promise.all([
      this.routingUsage.summarize(request.startAt, request.endAt),
      this.tokenUsage?.summarize(request.startAt, request.endAt) ??
        Promise.resolve(emptyTokenUsage),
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
      tokenUsage: {
        totals: tokenUsage.totals,
        accounts: [...tokenUsage.accounts],
        models: [...tokenUsage.models],
        days: [...tokenUsage.days],
      },
    };
  }
}
