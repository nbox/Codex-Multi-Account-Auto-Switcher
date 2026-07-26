import type { AccountId, RequestId } from "./ids.js";

export interface ResponseTokenUsage {
  readonly requestId: RequestId;
  readonly accountId: AccountId;
  readonly model: string;
  readonly capturedAt: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly totalTokens: number;
}

export interface TokenUsageTotals {
  readonly responseCount: number;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly totalTokens: number;
}

export interface TokenUsageAccountAggregate extends TokenUsageTotals {
  readonly accountId: AccountId;
}

export interface TokenUsageModelAggregate extends TokenUsageTotals {
  readonly model: string;
}

export interface TokenUsageDayAggregate extends TokenUsageTotals {
  readonly date: string;
}

export interface TokenUsageAggregate {
  readonly totals: TokenUsageTotals;
  readonly accounts: readonly TokenUsageAccountAggregate[];
  readonly models: readonly TokenUsageModelAggregate[];
  readonly days: readonly TokenUsageDayAggregate[];
}
