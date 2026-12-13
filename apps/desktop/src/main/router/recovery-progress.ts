import { classifyUpstreamFailure } from "@codex-switcher/core";
import type { RouterProtocolTraceEvent } from "@codex-switcher/router";
import {
  ROUTER_RECOVERY_STATUS_LIMIT,
  type RouterRecoveryStatus,
  type RouterRecoveryStop,
} from "@codex-switcher/shared-ipc";

const NOTICE_TTL_MS = 5 * 60_000;

interface ObservedRequest {
  readonly startedAt: number;
  readonly kind: RouterProtocolTraceEvent["requestKind"];
  progress?: RouterRecoveryStatus;
  released?: true;
  streamFailure?: RouterRecoveryStatus["reason"];
  accountSwitches?: number;
}

function failureReason(
  event: RouterProtocolTraceEvent,
): RouterRecoveryStatus["reason"] | undefined {
  const code = event.failureCode;
  if (event.upstreamErrorCode === "server_is_overloaded") return "overload";
  const providerFailure =
    event.upstreamErrorCode === undefined
      ? undefined
      : classifyUpstreamFailure(event.upstreamStatus ?? 200, event.upstreamErrorCode)?.kind;
  if (
    code === "quota-exhausted" ||
    code === "pool-quota-exhausted" ||
    code === "continuation-account-quota" ||
    providerFailure === "quota-exhausted"
  )
    return "quota";
  if (
    event.failureCategory === "capacity" ||
    code === "model-capacity" ||
    code === "model-capacity-retry" ||
    providerFailure === "model-capacity"
  )
    return "capacity";
  if (
    event.failureCategory === "rate-limit" ||
    code === "rate-limit" ||
    providerFailure === "rate-limit"
  )
    return "rate-limit";
  if (
    event.failureCategory === "upstream-server" ||
    code === "server" ||
    providerFailure === "server"
  )
    return "server";
  if (event.failureCategory === "transport" || code?.startsWith("transport-")) return "transport";
  if (code === "pool-temporarily-unavailable" || code === "pool-unavailable-backoff")
    return "unavailable";
  return undefined;
}

function terminalReason(code: string): RouterRecoveryStop["stopReason"] {
  if (code.startsWith("no-account-available:")) return "no-account";
  switch (code) {
    case "recovery-timeout":
      return "deadline";
    case "attempt-budget-exhausted":
      return "attempts";
    case "no-account-available":
    case "no-alternate-account":
      return "no-account";
    case "continuation-account-quota":
      return "bound-quota";
    case "replay-blocked":
    case "stale-anchor-retry-delegated":
    case "anchor-owner-unknown":
    case "anchor-account-mismatch":
    case "stream-interrupted":
    case "stream-failed":
    case "stream-closed-before-terminal":
      return "unsafe-replay";
    case "reauth-required":
      return "sign-in";
    case "recovery-capacity":
      return "busy";
    case "request-cancelled":
    case "downstream-http-request-aborted":
    case "downstream-http-connection-closed":
    case "downstream-websocket-close":
    case "downstream-websocket-transport-closed":
    case "downstream-websocket-transport-error":
      return "cancelled";
    case "router-websocket-shutdown":
    case "router-stopping":
      return "router-stopping";
    default:
      return "other";
  }
}

/** Ephemeral UI projection of existing trace events. It never schedules or retries work. */
export class RecoveryProgress {
  readonly #requests = new Map<string, ObservedRequest>();
  #lastStop: RouterRecoveryStop | undefined;

  public constructor(private readonly now: () => number = Date.now) {}

  public observe(event: RouterProtocolTraceEvent): RouterRecoveryStop | undefined {
    const id = event.requestId;
    if (event.phase === "accepted") {
      if (this.#requests.size < 1024 && !this.#requests.has(id)) {
        this.#requests.set(id, { startedAt: this.now(), kind: event.requestKind });
      }
      return;
    }
    const request = this.#requests.get(id);
    if (request === undefined) return;
    // The bridge keeps WebSockets alive even during a healthy first attempt.
    if (event.eventType === "router.recovery-heartbeat") return;
    if (event.phase === "terminal") {
      if (event.eventType?.startsWith("router.downstream-error-")) return;
      if (event.failureCode !== undefined) return this.stop(id, event.failureCode, event);
      this.finish(id);
      return;
    }
    if (event.phase === "upstream-event" && event.eventType === "failure:sse-error") {
      const reason = failureReason(event);
      if (reason !== undefined) request.streamFailure = reason;
      return;
    }
    if (event.phase === "upstream-send") delete request.streamFailure;
    if (
      event.phase === "upstream-event" ||
      (event.phase === "upstream-response" &&
        event.upstreamStatus !== undefined &&
        event.upstreamStatus >= 200 &&
        event.upstreamStatus < 300 &&
        event.failureCategory === undefined &&
        (event.eventType === undefined || event.eventType.startsWith("previsible-release:")))
    ) {
      request.released = true;
      return;
    }
    if (request.released) return;
    const previous = request.progress;
    const recovering =
      event.phase === "replay" ||
      event.phase === "fallback" ||
      event.phase === "recovery-heartbeat";
    if (!recovering && (previous === undefined || event.phase !== "upstream-send")) return;
    if (event.phase === "fallback" && event.accountChanged === true) {
      request.accountSwitches = (request.accountSwitches ?? 0) + 1;
    }
    const maxAttempts = event.maxAttempts ?? previous?.maxAttempts;
    const observedReason = failureReason(event);
    const reason =
      event.phase === "fallback" && previous?.reason === "overload" && observedReason === "server"
        ? previous.reason
        : (observedReason ?? previous?.reason ?? "unknown");
    request.progress = {
      requestId: id,
      startedAt: request.startedAt,
      attempt: event.attempt ?? previous?.attempt ?? 0,
      ...(maxAttempts === undefined ? {} : { maxAttempts }),
      phase: recovering ? "waiting" : "request",
      reason,
      ...(request.accountSwitches === undefined
        ? {}
        : { accountSwitches: request.accountSwitches }),
      nextRetryAt:
        recovering && event.retryDelayMs !== undefined ? this.now() + event.retryDelayMs : null,
      deadlineAt:
        event.recoveryRemainingMs === undefined
          ? (previous?.deadlineAt ?? null)
          : this.now() + event.recoveryRemainingMs,
    };
    return undefined;
  }

  public receivedHeaders(id: string, attempt: number | undefined): void {
    const request = this.#requests.get(id);
    const current = request?.progress;
    if (request === undefined || request.released) return;
    if (current?.phase !== "request" || current.attempt !== attempt) return;
    request.progress = { ...current, phase: "response" };
  }

  public stop(
    id: string,
    code: string,
    event?: RouterProtocolTraceEvent,
  ): RouterRecoveryStop | undefined {
    const request = this.#requests.get(id);
    if (request === undefined) return;
    this.finish(id);
    const progress = request.progress;
    const reason =
      (event && failureReason(event)) ??
      (code === "stream-failed" ? request.streamFailure : undefined) ??
      progress?.reason ??
      "unknown";
    const mappedReason = terminalReason(code);
    const stopReason =
      mappedReason === "other" && event?.failureCategory === "cancelled"
        ? "cancelled"
        : mappedReason;
    // Include a first-attempt quota/capacity refusal, but not unrelated failures
    // (invalid requests, auxiliary endpoints, or background socket prewarm).
    if (
      progress === undefined &&
      (request.kind === "prewarm" ||
        !(reason === "quota" || reason === "capacity" || stopReason === "busy"))
    )
      return;
    const stoppedAt = this.now();
    const result: RouterRecoveryStop = {
      requestId: id,
      reason,
      stopReason,
      attempt: event?.attempt ?? progress?.attempt ?? 0,
      maxAttempts: event?.maxAttempts ?? progress?.maxAttempts ?? null,
      remainingMs:
        event?.recoveryRemainingMs ??
        (progress?.deadlineAt == null ? null : Math.max(0, progress.deadlineAt - stoppedAt)),
      elapsedMs: Math.max(0, stoppedAt - request.startedAt),
      stoppedAt,
    };
    if (
      stopReason !== "cancelled" &&
      stopReason !== "router-stopping" &&
      request.kind !== "prewarm"
    ) {
      this.#lastStop = result;
    }
    return result;
  }

  public finish(id: string): void {
    this.#requests.delete(id);
  }

  public snapshot(): RouterRecoveryStatus[] {
    const result: RouterRecoveryStatus[] = [];
    for (const { progress, released } of this.#requests.values()) {
      if (released || progress === undefined) continue;
      result.push({ ...progress });
      if (result.length === ROUTER_RECOVERY_STATUS_LIMIT) break;
    }
    return result;
  }

  public get lastStop(): RouterRecoveryStop | undefined {
    const stop = this.#lastStop;
    return stop !== undefined && this.now() - stop.stoppedAt < NOTICE_TTL_MS
      ? { ...stop }
      : undefined;
  }

  public clear(): void {
    this.#requests.clear();
    this.#lastStop = undefined;
  }
}
