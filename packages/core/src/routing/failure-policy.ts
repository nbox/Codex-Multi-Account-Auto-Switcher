import type { ReplayBarrier } from "../domain/routing.js";
import type { RequestLifecycle } from "../state/request-lifecycle.js";
import { isAutomaticReplayEligible } from "../state/request-lifecycle.js";

const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

export type HttpFailureKind =
  | "authentication"
  | "cancelled"
  | "client"
  | "empty-response"
  | "network"
  | "rate-limit"
  | "server"
  | "timeout"
  | "unknown";

export interface HttpFailure {
  readonly kind: HttpFailureKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
}

export type HttpFailoverDecision =
  | {
      readonly action: "retry-next-account";
      readonly reason: "pre-visible-retryable-failure";
      readonly cooldownMs: number | null;
      readonly markRateLimited: boolean;
      readonly recordCircuitFailure: boolean;
    }
  | {
      readonly action: "stop";
      readonly reason:
        | "attempt-budget-exhausted"
        | "failure-not-retryable"
        | "no-alternate-account"
        | "replay-blocked"
        | "request-cancelled";
      readonly cooldownMs: number | null;
      readonly markRateLimited: boolean;
      readonly recordCircuitFailure: boolean;
    };

function retryAfter(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_RETRY_AFTER_MS ? value : null;
}

export function classifyHttpFailure(
  status: number,
  retryAfterMs?: number | null,
): HttpFailure | null {
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return { kind: "unknown", status: null, retryAfterMs: null };
  }
  if (status < 400) return null;
  const kind: HttpFailureKind =
    status === 401 || status === 403
      ? "authentication"
      : status === 408 || status === 504
        ? "timeout"
        : status === 429
          ? "rate-limit"
          : status >= 500
            ? "server"
            : "client";
  return { kind, status, retryAfterMs: retryAfter(retryAfterMs) };
}

export function classifyTransportFailure(
  kind: "cancelled" | "connection" | "empty-response" | "timeout" | "unknown",
): HttpFailure {
  const normalized: HttpFailureKind = kind === "connection" ? "network" : kind;
  return { kind: normalized, status: null, retryAfterMs: null };
}

/** Pure retry policy; exception messages and response bodies are never control inputs. */
export function evaluateHttpFailover(input: {
  readonly failure: HttpFailure;
  readonly lifecycle: RequestLifecycle;
  readonly replayBarriers: readonly ReplayBarrier[];
  readonly attemptsUsed: number;
  readonly maxAttempts: number;
  readonly hasAlternateAccount: boolean;
  readonly ambiguousState?: boolean;
  readonly allowAuthenticationReplay?: boolean;
}): HttpFailoverDecision {
  const markRateLimited = input.failure.kind === "rate-limit";
  const recordCircuitFailure = ["network", "server", "timeout"].includes(input.failure.kind);
  const cooldownMs = input.failure.retryAfterMs;
  const stop = (
    reason: Extract<HttpFailoverDecision, { action: "stop" }>["reason"],
  ): HttpFailoverDecision => ({
    action: "stop",
    reason,
    cooldownMs,
    markRateLimited,
    recordCircuitFailure,
  });

  if (input.failure.kind === "cancelled") return stop("request-cancelled");
  if (input.ambiguousState === true) return stop("replay-blocked");
  if (!isAutomaticReplayEligible(input.lifecycle, input.replayBarriers))
    return stop("replay-blocked");
  if (
    !Number.isSafeInteger(input.maxAttempts) ||
    input.maxAttempts < 1 ||
    input.attemptsUsed >= input.maxAttempts
  ) {
    return stop("attempt-budget-exhausted");
  }
  const retryable =
    ["empty-response", "network", "rate-limit", "server", "timeout"].includes(input.failure.kind) ||
    (input.allowAuthenticationReplay === true && input.failure.kind === "authentication");
  if (!retryable) return stop("failure-not-retryable");
  if (!input.hasAlternateAccount) return stop("no-alternate-account");
  return {
    action: "retry-next-account",
    reason: "pre-visible-retryable-failure",
    cooldownMs,
    markRateLimited,
    recordCircuitFailure,
  };
}
