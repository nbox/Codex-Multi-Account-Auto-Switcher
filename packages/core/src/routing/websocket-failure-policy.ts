import type { ReplayBarrier } from "../domain/routing.js";
import type { RequestLifecycle } from "../state/request-lifecycle.js";
import { isAutomaticReplayEligible } from "../state/request-lifecycle.js";

const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;
const STALE_ANCHOR_CODES = new Set([
  "previous_response_not_found",
  "codex_previous_response_stale",
]);

export type WebSocketFailureKind =
  | "authentication"
  | "cancelled"
  | "client"
  | "connection"
  | "protocol"
  | "rate-limit"
  | "server"
  | "stale-anchor"
  | "timeout"
  | "unknown";

export interface WebSocketFailure {
  readonly kind: WebSocketFailureKind;
  readonly status: number | null;
  readonly closeCode: number | null;
  readonly retryAfterMs: number | null;
}

export type WebSocketFallbackDecision =
  | {
      readonly action: "retry-next-account" | "retry-same-account";
      readonly reason: "pre-visible-retryable-failure" | "continuity-owner-reconnect";
      readonly cooldownMs: number | null;
      readonly markRateLimited: boolean;
      readonly recordCircuitFailure: boolean;
    }
  | {
      readonly action: "stop";
      readonly reason:
        | "attempt-budget-exhausted"
        | "continuity-owner-unavailable"
        | "failure-not-retryable"
        | "no-retry-candidate"
        | "replay-blocked"
        | "request-cancelled"
        | "stale-anchor-recovery-required";
      readonly cooldownMs: number | null;
      readonly markRateLimited: boolean;
      readonly recordCircuitFailure: boolean;
    };

function retryAfter(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_RETRY_AFTER_MS ? value : null;
}

function failure(
  kind: WebSocketFailureKind,
  options: {
    readonly status?: number | null;
    readonly closeCode?: number | null;
    readonly retryAfterMs?: number | null;
  } = {},
): WebSocketFailure {
  return {
    kind,
    status: options.status ?? null,
    closeCode: options.closeCode ?? null,
    retryAfterMs: retryAfter(options.retryAfterMs),
  };
}

export function classifyWebSocketUpgradeFailure(
  status: number,
  retryAfterMs?: number | null,
): WebSocketFailure | null {
  if (!Number.isInteger(status) || status < 100 || status > 599) return failure("unknown");
  if (status < 400) return null;
  const kind: WebSocketFailureKind =
    status === 401 || status === 403
      ? "authentication"
      : status === 408 || status === 504
        ? "timeout"
        : status === 429
          ? "rate-limit"
          : status >= 500
            ? "server"
            : "client";
  return failure(kind, {
    status,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}

export function classifyWebSocketClose(closeCode: number): WebSocketFailure | null {
  if (!Number.isInteger(closeCode) || closeCode < 1000 || closeCode > 4999) {
    return failure("unknown");
  }
  if (closeCode === 1000) return null;
  if (closeCode === 1001 || closeCode === 1006) {
    return failure("connection", { closeCode });
  }
  if ([1011, 1012, 1013, 1014].includes(closeCode)) {
    return failure("server", { closeCode });
  }
  if ([1002, 1003, 1007, 1009].includes(closeCode)) {
    return failure("protocol", { closeCode });
  }
  if (closeCode === 1008) return failure("client", { closeCode });
  return failure("unknown", { closeCode });
}

export function classifyWebSocketTransportFailure(
  kind:
    "cancelled" | "connect" | "idle-timeout" | "keepalive-timeout" | "prepare-timeout" | "unknown",
): WebSocketFailure {
  if (kind === "cancelled") return failure("cancelled");
  if (kind === "connect") return failure("connection");
  if (kind === "unknown") return failure("unknown");
  return failure("timeout");
}

export function classifyWebSocketApplicationFailure(
  code: string,
  parameter?: string,
): WebSocketFailure {
  if (
    STALE_ANCHOR_CODES.has(code) &&
    (parameter === undefined || parameter === "previous_response_id")
  ) {
    return failure("stale-anchor");
  }
  return failure("unknown");
}

/** Pure WS fallback policy; body text and exception messages are never control inputs. */
export function evaluateWebSocketFallback(input: {
  readonly failure: WebSocketFailure;
  readonly lifecycle: RequestLifecycle;
  readonly replayBarriers: readonly ReplayBarrier[];
  readonly ambiguousState?: boolean;
  readonly attemptsUsed: number;
  readonly maxAttempts: number;
  readonly continuityAccountRequired: boolean;
  readonly canRetrySameAccount: boolean;
  readonly hasAlternateAccount: boolean;
}): WebSocketFallbackDecision {
  const markRateLimited = input.failure.kind === "rate-limit";
  const recordCircuitFailure = ["connection", "server", "timeout"].includes(input.failure.kind);
  const cooldownMs = input.failure.retryAfterMs;
  const stop = (
    reason: Extract<WebSocketFallbackDecision, { readonly action: "stop" }>["reason"],
  ): WebSocketFallbackDecision => ({
    action: "stop",
    reason,
    cooldownMs,
    markRateLimited,
    recordCircuitFailure,
  });

  if (input.failure.kind === "cancelled") return stop("request-cancelled");
  if (input.failure.kind === "stale-anchor") return stop("stale-anchor-recovery-required");
  if (
    input.ambiguousState === true ||
    !isAutomaticReplayEligible(input.lifecycle, input.replayBarriers)
  ) {
    return stop("replay-blocked");
  }
  if (
    !Number.isSafeInteger(input.maxAttempts) ||
    input.maxAttempts < 1 ||
    !Number.isSafeInteger(input.attemptsUsed) ||
    input.attemptsUsed < 0 ||
    input.attemptsUsed >= input.maxAttempts
  ) {
    return stop("attempt-budget-exhausted");
  }
  if (!["connection", "rate-limit", "server", "timeout"].includes(input.failure.kind)) {
    return stop("failure-not-retryable");
  }
  if (input.continuityAccountRequired) {
    return input.canRetrySameAccount
      ? {
          action: "retry-same-account",
          reason: "continuity-owner-reconnect",
          cooldownMs,
          markRateLimited,
          recordCircuitFailure,
        }
      : stop("continuity-owner-unavailable");
  }
  if (input.hasAlternateAccount) {
    return {
      action: "retry-next-account",
      reason: "pre-visible-retryable-failure",
      cooldownMs,
      markRateLimited,
      recordCircuitFailure,
    };
  }
  if (input.canRetrySameAccount) {
    return {
      action: "retry-same-account",
      reason: "pre-visible-retryable-failure",
      cooldownMs,
      markRateLimited,
      recordCircuitFailure,
    };
  }
  return stop("no-retry-candidate");
}
