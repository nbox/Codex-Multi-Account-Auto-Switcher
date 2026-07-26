import type { AccountId } from "./ids.js";

export interface RoutingUsageTotals {
  readonly observedEventCount: number;
  readonly requestCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
  readonly switchedRequestCount: number;
  readonly activeAccountSwitchCount: number;
}

export interface RoutingUsageAccountAggregate {
  readonly accountId: AccountId;
  readonly requestCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
}

export interface RoutingUsageDayAggregate {
  readonly date: string;
  readonly requestCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
  readonly switchedRequestCount: number;
  readonly activeAccountSwitchCount: number;
}

export interface RoutingUsageAggregate extends RoutingUsageTotals {
  readonly accounts: readonly RoutingUsageAccountAggregate[];
  readonly days: readonly RoutingUsageDayAggregate[];
}
