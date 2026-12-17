import type { AccountId, RequestId, RuntimeSessionId } from "./ids.js";

export const replayBarrierKinds = [
  "visible-output",
  "tool-observed",
  "side-effect-observed",
] as const;

export type ReplayBarrier = (typeof replayBarrierKinds)[number];
export type RoutingStrategy = "manual" | "sticky" | "quota-aware" | "round-robin" | "active-first";
export type RoutingOperationKind =
  "user-generation" | "service-compact" | "service-prewarm" | "unknown";
export type AutomaticRoutingStrategy = Extract<
  RoutingStrategy,
  "quota-aware" | "round-robin" | "active-first"
>;

export const automaticAccountPoolModes = [
  "compatible",
  "paid",
  "free",
  "free-first",
  "custom",
] as const;
export type AutomaticAccountPoolMode = (typeof automaticAccountPoolModes)[number];

export interface AutomaticRoutingPolicy {
  readonly strategy: AutomaticRoutingStrategy;
  readonly activeAccountId: AccountId | null;
  readonly roundRobinCursorAccountId: AccountId | null;
  /** Defaults preserve compatibility with policies created before schema version 11. */
  readonly accountPoolMode?: AutomaticAccountPoolMode;
  readonly customAccountIds?: readonly AccountId[];
  readonly requireModelCompatibility?: boolean;
  readonly retryTransientErrors?: boolean;
  readonly retryCapacityErrors?: boolean;
  readonly maxRetryAttempts?: number;
  /** Maximum number of upstream replay attempts allowed for one account. */
  readonly maxRetryAttemptsPerAccount?: number;
  /** Maximum wall-clock time spent on pre-visible recovery for one request. */
  readonly recoveryTimeoutMs?: number;
  /** Fixed delay between recovery attempts (provider Retry-After may increase it). */
  readonly retryIntervalMs?: number;
  /** Delay before starting another pool round (provider Retry-After may increase it). */
  readonly poolRetryIntervalMs?: number;
  readonly updatedAt: string;
}

export interface RuntimeSession {
  readonly id: RuntimeSessionId;
  readonly clientKind: "desktop" | "cli" | "compatible-client" | "unknown";
  readonly accountId?: AccountId;
  readonly conversationKey?: string;
  readonly previousResponseId?: string;
  readonly replayBarriers: readonly ReplayBarrier[];
  readonly createdAt: string;
  readonly lastActivityAt: string;
}

export interface RoutingDecision {
  readonly accountId: AccountId;
  readonly strategy: RoutingStrategy;
  readonly reason: string;
  readonly alternativesConsidered: readonly AccountId[];
  readonly decidedAt: string;
}

export interface RoutingEvent {
  readonly requestId: RequestId;
  readonly sessionId?: RuntimeSessionId;
  readonly kind:
    | "request-accepted"
    | "account-selected"
    | "active-account-changed"
    | "upstream-started"
    | "visible-output"
    | "tool-observed"
    | "side-effect-observed"
    | "request-completed"
    | "request-cancelled"
    | "request-interrupted"
    | "request-failed";
  readonly accountId?: AccountId;
  readonly occurredAt: string;
  readonly reasonCode?: string;
  readonly operationKind?: RoutingOperationKind;
}
