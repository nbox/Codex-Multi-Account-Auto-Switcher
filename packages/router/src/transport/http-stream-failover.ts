import {
  buildStreamFailoverCandidateOrder,
  classifyTransportFailure,
  evaluateHttpFailover,
  type AccountId,
  type HttpFailure,
  type HttpFailoverDecision,
  type ReplayBarrier,
  type RequestLifecycle,
} from "@codex-switcher/core";

export type HttpStreamAttemptResult<T> =
  | { readonly kind: "success"; readonly value: T }
  | {
      readonly kind: "failure";
      readonly failure: HttpFailure;
      readonly lifecycle: RequestLifecycle;
      readonly replayBarriers: readonly ReplayBarrier[];
      readonly ambiguousState?: boolean;
    };

export interface HttpStreamAttemptRecord {
  readonly accountId: AccountId;
  readonly outcome: "failure" | "success";
  readonly failureKind: HttpFailure["kind"] | null;
}

export type HttpStreamFailoverResult<T> =
  | {
      readonly kind: "success";
      readonly accountId: AccountId;
      readonly value: T;
      readonly attempts: readonly HttpStreamAttemptRecord[];
    }
  | {
      readonly kind: "failed";
      readonly accountId: AccountId;
      readonly failure: HttpFailure;
      readonly decision: Extract<HttpFailoverDecision, { action: "stop" }>;
      readonly attempts: readonly HttpStreamAttemptRecord[];
    };

/** Executes a primary plus at most one alternate through the pure replay policy. */
export async function runHttpStreamFailover<T>(options: {
  readonly primaryAccountId: AccountId;
  readonly candidateAccountIds: readonly AccountId[];
  readonly maxAttempts: number;
  readonly signal: AbortSignal;
  readonly attempt: (
    accountId: AccountId,
    attemptNumber: number,
  ) => Promise<HttpStreamAttemptResult<T>>;
  readonly onDecision?: (
    accountId: AccountId,
    failure: HttpFailure,
    decision: HttpFailoverDecision,
  ) => void;
}): Promise<HttpStreamFailoverResult<T>> {
  const order = buildStreamFailoverCandidateOrder(
    options.primaryAccountId,
    options.candidateAccountIds,
  );
  const attempts: HttpStreamAttemptRecord[] = [];

  for (const [index, accountId] of order.entries()) {
    let result: HttpStreamAttemptResult<T>;
    if (options.signal.aborted) {
      result = {
        kind: "failure",
        failure: classifyTransportFailure("cancelled"),
        lifecycle: "cancelled",
        replayBarriers: [],
      };
    } else {
      try {
        result = await options.attempt(accountId, attempts.length + 1);
      } catch {
        result = {
          kind: "failure",
          failure: classifyTransportFailure("unknown"),
          lifecycle: "upstream-pending",
          replayBarriers: [],
        };
      }
    }
    if (result.kind === "success") {
      attempts.push({ accountId, outcome: "success", failureKind: null });
      return { kind: "success", accountId, value: result.value, attempts };
    }

    attempts.push({ accountId, outcome: "failure", failureKind: result.failure.kind });
    const decision = evaluateHttpFailover({
      failure: result.failure,
      lifecycle: result.lifecycle,
      replayBarriers: result.replayBarriers,
      ...(result.ambiguousState === undefined ? {} : { ambiguousState: result.ambiguousState }),
      attemptsUsed: attempts.length,
      maxAttempts: options.maxAttempts,
      hasAlternateAccount: index + 1 < order.length,
    });
    options.onDecision?.(accountId, result.failure, decision);
    if (decision.action === "retry-next-account") continue;
    if (decision.action === "retry-pool") {
      return {
        kind: "failed",
        accountId,
        failure: result.failure,
        decision: {
          action: "stop",
          reason: "no-alternate-account",
          cooldownMs: decision.cooldownMs,
          markRateLimited: decision.markRateLimited,
          recordCircuitFailure: decision.recordCircuitFailure,
        },
        attempts,
      };
    }
    if (decision.action === "retry-same-account") {
      return {
        kind: "failed",
        accountId,
        failure: result.failure,
        decision: {
          action: "stop",
          reason: "failure-not-retryable",
          cooldownMs: decision.cooldownMs,
          markRateLimited: false,
          recordCircuitFailure: false,
        },
        attempts,
      };
    }
    return { kind: "failed", accountId, failure: result.failure, decision, attempts };
  }

  // The candidate builder always returns the primary, so this is defensive.
  const failure = classifyTransportFailure("unknown");
  return {
    kind: "failed",
    accountId: options.primaryAccountId,
    failure,
    decision: {
      action: "stop",
      reason: "no-alternate-account",
      cooldownMs: null,
      markRateLimited: false,
      recordCircuitFailure: false,
    },
    attempts,
  };
}
