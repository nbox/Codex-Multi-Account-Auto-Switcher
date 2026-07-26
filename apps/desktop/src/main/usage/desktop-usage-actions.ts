import type {
  AccountId,
  RoutingEvent,
  RoutingHistoryRepository,
  TokenUsageRepository,
} from "@codex-switcher/core";
import {
  IPC_API_VERSION,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
} from "@codex-switcher/shared-ipc";

import type { UsageActions } from "./ipc-usage-service.js";

const USAGE_EVENT_LIMIT = 10_000;

interface RequestSummary {
  readonly accountIds: Set<AccountId>;
  finalAccountId: AccountId | null;
  occurredAt: string;
  completed: boolean;
  failed: boolean;
}

function requestSummary(): RequestSummary {
  return {
    accountIds: new Set<AccountId>(),
    finalAccountId: null,
    occurredAt: "",
    completed: false,
    failed: false,
  };
}

function applyEvent(summary: RequestSummary, event: RoutingEvent): void {
  summary.occurredAt = event.occurredAt;
  if (event.accountId !== undefined) {
    summary.accountIds.add(event.accountId);
    summary.finalAccountId = event.accountId;
  }
  if (event.kind === "request-completed") summary.completed = true;
  if (
    event.kind === "request-failed" ||
    event.kind === "request-cancelled" ||
    event.kind === "request-interrupted"
  ) {
    summary.failed = true;
  }
}

export class DesktopUsageActions implements UsageActions {
  public constructor(
    private readonly history: RoutingHistoryRepository,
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
    const [recentEvents, tokenUsage] = await Promise.all([
      this.history.listRecentEvents(USAGE_EVENT_LIMIT),
      this.tokenUsage?.summarize(request.startAt, request.endAt) ??
        Promise.resolve(emptyTokenUsage),
    ]);
    const events = recentEvents.filter(
      (event) => event.occurredAt >= request.startAt && event.occurredAt < request.endAt,
    );
    const requests = new Map<string, RequestSummary>();
    for (const event of events) {
      const summary = requests.get(event.requestId) ?? requestSummary();
      applyEvent(summary, event);
      requests.set(event.requestId, summary);
    }

    const accounts = new Map<
      AccountId,
      { requestCount: number; completedCount: number; failedCount: number }
    >();
    let completedCount = 0;
    let failedCount = 0;
    let switchedRequestCount = 0;
    const timeline = new Map<
      string,
      {
        requestCount: number;
        completedCount: number;
        failedCount: number;
        switchedRequestCount: number;
      }
    >();
    for (const summary of requests.values()) {
      if (summary.completed) completedCount += 1;
      if (summary.failed) failedCount += 1;
      if (summary.accountIds.size > 1) switchedRequestCount += 1;
      const date = summary.occurredAt.slice(0, 10);
      const point = timeline.get(date) ?? {
        requestCount: 0,
        completedCount: 0,
        failedCount: 0,
        switchedRequestCount: 0,
      };
      point.requestCount += 1;
      if (summary.completed) point.completedCount += 1;
      if (summary.failed) point.failedCount += 1;
      if (summary.accountIds.size > 1) point.switchedRequestCount += 1;
      timeline.set(date, point);
      if (summary.finalAccountId === null) continue;
      const account = accounts.get(summary.finalAccountId) ?? {
        requestCount: 0,
        completedCount: 0,
        failedCount: 0,
      };
      account.requestCount += 1;
      if (summary.completed) account.completedCount += 1;
      if (summary.failed) account.failedCount += 1;
      accounts.set(summary.finalAccountId, account);
    }

    return {
      apiVersion: IPC_API_VERSION,
      startAt: request.startAt,
      endAt: request.endAt,
      coverage: "automatic-router-only",
      observedEventCount: events.length,
      requestCount: requests.size,
      completedCount,
      failedCount,
      switchedRequestCount,
      accounts: [...accounts.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([accountId, summary]) => ({ accountId, ...summary })),
      timeline: [...timeline.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([date, point]) => ({ date, ...point })),
      tokenUsage: {
        totals: tokenUsage.totals,
        accounts: [...tokenUsage.accounts],
        models: [...tokenUsage.models],
        days: [...tokenUsage.days],
      },
    };
  }
}
