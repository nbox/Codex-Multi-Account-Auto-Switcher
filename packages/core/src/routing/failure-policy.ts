import type { ReplayBarrier } from "../domain/routing.js";
import type { RequestLifecycle } from "../state/request-lifecycle.js";
import { isAutomaticReplayEligible } from "../state/request-lifecycle.js";

const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

export type HttpFailureKind =
  | "authentication"
  | "cancelled"
  | "client"
  | "empty-response"
  | "model-capacity"
  | "model-unsupported"
  | "network"
  | "quota-exhausted"
  | "rate-limit"
  | "server"
  | "timeout"
  | "unknown";

export interface HttpFailure {
  readonly kind: HttpFailureKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
}

/**
 * Capacity/overload hints are advisory for automatic recovery. The desktop
 * retry policy controls when to send the next safe replay; keep the provider
 * value available for diagnostics without turning it into a hidden cooldown.
 */
export function isProviderRetryAfterDiagnosticOnly(
  failure: HttpFailure,
  providerCode?: string | null,
): boolean {
  return (
    failure.kind === "model-capacity" ||
    providerCode?.trim().toLowerCase() === "server_is_overloaded"
  );
}

const CAPACITY_CODES = new Set([
  "model_at_capacity",
  "model_capacity",
  "server_overloaded",
  "capacity_exceeded",
  "engine_overloaded",
]);
const MODEL_UNSUPPORTED_CODES = new Set([
  "model_not_found",
  "model_not_available",
  "unsupported_model",
  "model_unsupported",
  "model_access_denied",
]);
const QUOTA_CODES = new Set([
  "usage_limit_reached",
  "usage_limit_exceeded",
  "insufficient_quota",
  "quota_exceeded",
]);
const RATE_LIMIT_CODES = new Set(["rate_limit_exceeded"]);
const SERVER_CODES = new Set([
  "internal_error",
  "internal_server_error",
  "server_error",
  // Responses can surface this transient overload envelope with HTTP 200
  // (SSE) or HTTP 400 (the websocket bridge).  Classification must be
  // independent of the transport status so the retry policy can fail over.
  "server_is_overloaded",
  "service_unavailable",
  "temporarily_unavailable",
  "upstream_error",
]);
const TIMEOUT_CODES = new Set(["request_timeout", "timeout"]);

/** Refines status classification using only bounded structured provider codes. */
export function classifyUpstreamFailure(
  status: number,
  providerCode?: string | null,
  retryAfterMs?: number | null,
): HttpFailure | null {
  const normalized = providerCode?.trim().toLowerCase();
  if (normalized !== undefined && CAPACITY_CODES.has(normalized)) {
    return { kind: "model-capacity", status, retryAfterMs: retryAfter(retryAfterMs) };
  }
  if (normalized !== undefined && MODEL_UNSUPPORTED_CODES.has(normalized)) {
    return { kind: "model-unsupported", status, retryAfterMs: null };
  }
  if (normalized !== undefined && QUOTA_CODES.has(normalized)) {
    return { kind: "quota-exhausted", status, retryAfterMs: retryAfter(retryAfterMs) };
  }
  if (normalized !== undefined && RATE_LIMIT_CODES.has(normalized)) {
    return { kind: "rate-limit", status, retryAfterMs: retryAfter(retryAfterMs) };
  }
  // Streaming failures use an HTTP 200 SSE envelope, so a structured
  // provider code can be the only indication that a pre-visible failure is
  // transient and safe to retry.
  if (normalized !== undefined && SERVER_CODES.has(normalized)) {
    return { kind: "server", status, retryAfterMs: retryAfter(retryAfterMs) };
  }
  if (normalized !== undefined && TIMEOUT_CODES.has(normalized)) {
    return { kind: "timeout", status, retryAfterMs: retryAfter(retryAfterMs) };
  }
  return classifyHttpFailure(status, retryAfterMs);
}

export type HttpFailoverDecision =
  | {
      readonly action: "retry-same-account";
      readonly reason: "pre-visible-model-capacity" | "pre-visible-transient-failure";
      readonly cooldownMs: number | null;
      readonly markRateLimited: false;
      readonly recordCircuitFailure: false;
    }
  | {
      readonly action: "retry-next-account";
      readonly reason: "pre-visible-retryable-failure";
      readonly cooldownMs: number | null;
      readonly markRateLimited: boolean;
      readonly recordCircuitFailure: boolean;
    }
  | {
      /** All currently eligible accounts were tried; wait and start a fresh pool cycle. */
      readonly action: "retry-pool";
      readonly reason: "pool-exhausted";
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
  /** Allows bounded transient/capacity recovery after the current pool cycle is exhausted. */
  readonly allowPoolRetry?: boolean;
  readonly ambiguousState?: boolean;
  readonly allowAuthenticationReplay?: boolean;
  readonly sameAccountRetriesUsed?: number;
  readonly maxSameAccountRetries?: number;
  readonly retryTransientErrors?: boolean;
  readonly retryCapacityErrors?: boolean;
  /** When enabled, transient failures consume the current account budget first. */
  readonly retryTransientOnSameAccount?: boolean;
  /** Structured provider code used to distinguish advisory overload hints. */
  readonly providerCode?: string | null;
}): HttpFailoverDecision {
  const markRateLimited =
    input.failure.kind === "rate-limit" || input.failure.kind === "quota-exhausted";
  const recordCircuitFailure = ["network", "server", "timeout"].includes(input.failure.kind);
  const cooldownMs = isProviderRetryAfterDiagnosticOnly(input.failure, input.providerCode)
    ? null
    : input.failure.retryAfterMs;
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
  if (input.failure.kind === "model-capacity") {
    if (input.retryCapacityErrors === false) return stop("failure-not-retryable");
    const used = input.sameAccountRetriesUsed ?? 0;
    const maximum = input.maxSameAccountRetries ?? 2;
    if (used < maximum) {
      return {
        action: "retry-same-account",
        reason: "pre-visible-model-capacity",
        cooldownMs,
        markRateLimited: false,
        recordCircuitFailure: false,
      };
    }
  }
  const retryable =
    (input.retryTransientErrors !== false &&
      ["empty-response", "network", "server", "timeout"].includes(input.failure.kind)) ||
    input.failure.kind === "rate-limit" ||
    input.failure.kind === "quota-exhausted" ||
    input.failure.kind === "model-unsupported" ||
    input.failure.kind === "model-capacity" ||
    input.failure.kind === "authentication";
  if (!retryable) return stop("failure-not-retryable");
  if (
    input.retryTransientOnSameAccount === true &&
    ["empty-response", "network", "server", "timeout"].includes(input.failure.kind)
  ) {
    const used = input.sameAccountRetriesUsed ?? 0;
    const maximum = input.maxSameAccountRetries ?? 0;
    if (used < maximum) {
      return {
        action: "retry-same-account",
        reason: "pre-visible-transient-failure",
        cooldownMs,
        markRateLimited: false,
        recordCircuitFailure: false,
      };
    }
  }
  if (!input.hasAlternateAccount) {
    const poolRetryable = [
      "empty-response",
      "network",
      "server",
      "timeout",
      "model-capacity",
      "rate-limit",
    ].includes(input.failure.kind);
    if (input.allowPoolRetry === true && poolRetryable) {
      return {
        action: "retry-pool",
        reason: "pool-exhausted",
        cooldownMs,
        markRateLimited,
        recordCircuitFailure,
      };
    }
    return stop("no-alternate-account");
  }
  return {
    action: "retry-next-account",
    reason: "pre-visible-retryable-failure",
    cooldownMs,
    markRateLimited,
    recordCircuitFailure,
  };
}
