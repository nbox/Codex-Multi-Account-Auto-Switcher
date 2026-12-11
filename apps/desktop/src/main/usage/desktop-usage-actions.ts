import type {
  AccountRepository,
  Clock,
  RoutingUsageRepository,
  TokenUsageRepository,
} from "@codex-switcher/core";
import {
  IPC_API_VERSION,
  type AccountTokenUsageRequest,
  type AccountTokenUsageResponse,
  type ClearUsageHistoryResponse,
  type SetUsageHistoryBudgetResponse,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
  type UsageHistoryStatusResponse,
} from "@codex-switcher/shared-ipc";

import type { UsageActions } from "./ipc-usage-service.js";
import type { UsageHistoryController } from "./usage-history-controller.js";
import type {
  AccountInsightsCoordinatorPort,
  AccountInsightsSnapshot,
} from "../accounts/account-insights-coordinator.js";
import { AccountInsightsTimeoutError } from "../accounts/account-insights-coordinator.js";
import type {
  LocalUsageReadRequest,
  LocalUsageReadSnapshot,
  LocalUsageStorageSnapshot,
} from "./usage-summary-read-worker-protocol.js";

const MAX_ACCOUNTS = 1_024;
const ACCOUNT_INSIGHTS_CONCURRENCY = 3;
const ACCOUNT_USAGE_TIMEOUT_MS = 15_000;

export interface CrossAccountTokenUsageOptions {
  readonly accounts: Pick<AccountRepository, "list">;
  readonly insights: AccountInsightsCoordinatorPort;
  readonly clock: Clock;
  readonly timeoutMs?: number;
}

async function mapConcurrent<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<readonly R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(values[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()));
  return results;
}

function upstreamAccountRow(
  snapshot: AccountInsightsSnapshot,
  startDate: string,
  endDate: string,
): AccountTokenUsageResponse["accounts"][number] {
  const profile = snapshot.profile;
  const daily = profile?.dailyUsageBuckets;
  const hasUsage =
    daily !== undefined ||
    profile?.lifetimeTokens !== undefined ||
    profile?.peakDailyTokens !== undefined;
  if (!hasUsage) return { accountId: snapshot.accountId, status: "unavailable" };
  return {
    accountId: snapshot.accountId,
    status: "available",
    periodTokens:
      daily === undefined
        ? null
        : daily
            .filter(({ startDate: date }) => date >= startDate && date <= endDate)
            .reduce((sum, { tokens }) => sum + tokens, 0),
    lifetimeTokens: profile?.lifetimeTokens ?? null,
    peakDailyTokens: profile?.peakDailyTokens ?? null,
    statsAsOf: profile?.statsAsOf ?? null,
    generatedAt: profile?.generatedAt ?? null,
  };
}

interface AccountTokenUsageRead {
  readonly row: AccountTokenUsageResponse["accounts"][number];
  readonly buckets: readonly { readonly startDate: string; readonly tokens: number }[];
}

function beforeDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new AccountInsightsTimeoutError());
    if (signal.aborted) {
      abort();
      void promise.catch(() => undefined);
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export class DesktopUsageActions implements UsageActions {
  public constructor(
    private readonly routingUsage: RoutingUsageRepository,
    private readonly tokenUsage?: TokenUsageRepository,
    private readonly history?: UsageHistoryController,
    private readonly crossAccount?: CrossAccountTokenUsageOptions,
    private readonly localReader?: {
      read(request: LocalUsageReadRequest): Promise<LocalUsageReadSnapshot>;
      readStorage(budgetBytes: number): Promise<LocalUsageStorageSnapshot>;
    },
  ) {}

  public async accountTokenUsage(
    request: AccountTokenUsageRequest,
  ): Promise<AccountTokenUsageResponse> {
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(),
      this.crossAccount?.timeoutMs ?? ACCOUNT_USAGE_TIMEOUT_MS,
    );
    let reads: readonly AccountTokenUsageRead[];
    try {
      const records = (
        await beforeDeadline(
          this.crossAccount?.accounts.list() ?? Promise.resolve([]),
          deadline.signal,
        )
      ).slice(0, MAX_ACCOUNTS);
      reads = await mapConcurrent(
        records,
        ACCOUNT_INSIGHTS_CONCURRENCY,
        async ({ entity }): Promise<AccountTokenUsageRead> => {
          try {
            if (deadline.signal.aborted) throw new AccountInsightsTimeoutError();
            const pending = this.crossAccount?.insights.get(entity.id, {
              bypassCache: request.bypassCache === true,
            });
            const snapshot =
              pending === undefined ? undefined : await beforeDeadline(pending, deadline.signal);
            if (snapshot === undefined) {
              return { row: { accountId: entity.id, status: "unavailable" }, buckets: [] };
            }
            return {
              row: upstreamAccountRow(snapshot, request.startDate, request.endDate),
              buckets: snapshot.profile?.dailyUsageBuckets ?? [],
            };
          } catch (error) {
            return {
              row: {
                accountId: entity.id,
                status: "unavailable",
                ...(error instanceof AccountInsightsTimeoutError
                  ? { reason: "timeout" as const }
                  : {}),
              },
              buckets: [],
            };
          }
        },
      );
    } finally {
      clearTimeout(timer);
    }
    const rows = reads.map(({ row }) => row);
    const available = rows.filter(
      (row): row is Extract<(typeof rows)[number], { status: "available" }> =>
        row.status === "available",
    );
    const periodRows = available.filter(
      (row): row is typeof row & { periodTokens: number } => row.periodTokens !== null,
    );
    const lifetimeRows = available.filter(
      (row): row is typeof row & { lifetimeTokens: number } => row.lifetimeTokens !== null,
    );
    const days = new Map<string, number>();
    for (const { buckets } of reads) {
      for (const bucket of buckets) {
        if (bucket.startDate < request.startDate || bucket.startDate > request.endDate) continue;
        days.set(bucket.startDate, (days.get(bucket.startDate) ?? 0) + bucket.tokens);
      }
    }
    return {
      apiVersion: IPC_API_VERSION,
      coverage: "upstream-account-profile",
      startDate: request.startDate,
      endDate: request.endDate,
      fetchedAt: (this.crossAccount?.clock.now() ?? new Date()).toISOString(),
      accountCount: rows.length,
      availableAccountCount: available.length,
      unavailableAccountCount: rows.length - available.length,
      periodCoverageCount: periodRows.length,
      lifetimeCoverageCount: lifetimeRows.length,
      periodTokens:
        periodRows.length === 0 ? null : periodRows.reduce((sum, row) => sum + row.periodTokens, 0),
      lifetimeTokens:
        lifetimeRows.length === 0
          ? null
          : lifetimeRows.reduce((sum, row) => sum + row.lifetimeTokens, 0),
      days: [...days]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([date, tokens]) => ({ date, tokens })),
      accounts: rows,
    };
  }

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
    const snapshot =
      this.localReader === undefined
        ? undefined
        : await this.localReader.read({
            startAt: request.startAt,
            endAt: request.endAt,
            budgetBytes: this.history?.budgetBytes() ?? 100 * 1024 * 1024,
          });
    const [routingUsage, tokenUsage, storage] =
      snapshot === undefined
        ? await Promise.all([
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
          ])
        : [snapshot.routingUsage, snapshot.tokenUsage, snapshot.storage];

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
    const snapshot = await this.localReader?.readStorage(this.history.budgetBytes());
    return {
      apiVersion: IPC_API_VERSION,
      storage: snapshot?.storage ?? (await this.history.inspect()),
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
