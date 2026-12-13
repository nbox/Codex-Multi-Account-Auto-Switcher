import { describe, expect, it } from "vitest";
import type { RouterProtocolTraceEvent } from "@codex-switcher/router";

import { RecoveryProgress } from "./recovery-progress.js";

const base = {
  requestId: "request-a",
  transport: "http",
  requestKind: "ordinary-generation",
} as const;
describe("RecoveryProgress", () => {
  it("keeps concurrent requests separate and removes only the finished request", () => {
    let now = 1000;
    const state = new RecoveryProgress(() => now);
    const emit = (
      phase: RouterProtocolTraceEvent["phase"],
      extra: Partial<RouterProtocolTraceEvent> = {},
    ) => state.observe({ ...base, phase, ...extra });
    emit("accepted");
    emit("accepted", { requestId: "request-b" });
    expect(state.snapshot()).toEqual([]);
    now = 5000;
    emit("replay", {
      attempt: 1,
      retryDelayMs: 15000,
      recoveryRemainingMs: 28000,
      failureCategory: "upstream-server",
    });
    emit("fallback", { requestId: "request-b", attempt: 2, failureCode: "model-capacity-retry" });
    expect(state.snapshot()[0]).toMatchObject({
      startedAt: 1000,
      phase: "waiting",
      reason: "server",
      nextRetryAt: 20000,
      deadlineAt: 33000,
    });
    emit("upstream-send", { attempt: 2 });
    expect(state.snapshot()[0]).toMatchObject({
      attempt: 2,
      phase: "request",
      nextRetryAt: null,
      reason: "server",
    });
    state.receivedHeaders("request-a", 1);
    expect(state.snapshot()[0]?.phase).toBe("request");
    state.receivedHeaders("request-a", 2);
    expect(state.snapshot()[0]?.phase).toBe("response");
    emit("upstream-response", {
      upstreamStatus: 200,
      eventType: "failure:sse-error",
      failureCategory: "upstream-server",
    });
    expect(state.snapshot()).toHaveLength(2);
    emit("upstream-response", {
      upstreamStatus: 200,
      eventType: "previsible-release:response-created",
    });
    expect(state.snapshot().map((entry) => entry.requestId)).toEqual(["request-b"]);
    emit("terminal", { requestId: "request-b" });
    expect(state.snapshot()).toEqual([]);
    emit("replay");
    expect(state.snapshot()).toEqual([]);
  });

  it("clears state on shutdown and does not keep unknown failed calls", () => {
    const state = new RecoveryProgress(() => 1000);
    state.observe({ ...base, phase: "replay" });
    expect(state.snapshot()).toEqual([]);
    state.observe({ ...base, phase: "accepted" });
    state.observe({
      ...base,
      phase: "recovery-heartbeat",
      failureCode: "pool-temporarily-unavailable",
    });
    expect(state.snapshot()[0]?.reason).toBe("unavailable");
    state.clear();
    expect(state.snapshot()).toEqual([]);
  });

  it("ignores WebSocket keepalives before and during actual recovery", () => {
    const state = new RecoveryProgress(() => 1000);
    const heartbeat = {
      ...base,
      transport: "websocket-http",
      phase: "recovery-heartbeat",
      eventType: "router.recovery-heartbeat",
    } as const;
    state.observe({ ...base, transport: "websocket-http", phase: "accepted" });
    state.observe(heartbeat);
    expect(state.snapshot()).toEqual([]);
    state.observe({ ...base, phase: "replay", attempt: 2, retryDelayMs: 5000 });
    state.observe(heartbeat);
    expect(state.snapshot()[0]).toMatchObject({ attempt: 2, nextRetryAt: 6000 });
  });

  it("exposes overload cause and counts only actual account fallbacks", () => {
    const state = new RecoveryProgress(() => 1000);
    state.observe({ ...base, phase: "accepted" });
    state.observe({
      ...base,
      phase: "upstream-response",
      upstreamStatus: 200,
      upstreamErrorCode: "server_is_overloaded",
      failureCategory: "upstream-server",
      eventType: "failure:sse-error",
    });
    state.observe({
      ...base,
      phase: "replay",
      attempt: 1,
      retryDelayMs: 1_000,
      failureCode: "transient-retry",
      upstreamErrorCode: "server_is_overloaded",
      failureCategory: "upstream-server",
    });
    state.observe({
      ...base,
      phase: "fallback",
      attempt: 2,
      accountChanged: true,
      failureCode: "server",
    });
    expect(state.snapshot()[0]).toMatchObject({ reason: "overload", accountSwitches: 1 });
  });

  it("keeps a short-lived, deduplicated stop with independent attempt and time budgets", () => {
    let now = 1000;
    const state = new RecoveryProgress(() => now);
    const terminal = {
      ...base,
      phase: "terminal",
      attempt: 20,
      maxAttempts: 20,
      failureCode: "attempt-budget-exhausted",
      failureCategory: "capacity",
      recoveryRemainingMs: 6 * 60 * 60_000,
    } as const;
    state.observe({ ...base, phase: "accepted" });
    state.observe({ ...base, phase: "replay", attempt: 19, failureCategory: "capacity" });
    now += 60 * 60_000;
    const result = state.observe(terminal);
    expect(result).toEqual({
      requestId: base.requestId,
      reason: "capacity",
      stopReason: "attempts",
      attempt: 20,
      maxAttempts: 20,
      remainingMs: 6 * 60 * 60_000,
      elapsedMs: 60 * 60_000,
      stoppedAt: now,
    });
    expect(state.snapshot()).toEqual([]);
    expect(state.observe(terminal)).toBeUndefined();
    expect(state.lastStop).toEqual(result);
    now += 5 * 60_000;
    expect(state.lastStop).toBeUndefined();
  });

  it("shows account-bound quota, but not a native rejection the router did not accept", () => {
    const state = new RecoveryProgress(() => 1000);
    const terminal = {
      ...base,
      phase: "terminal",
      upstreamStatus: 429,
      upstreamErrorCode: "usage_limit_reached",
      failureCode: "continuation-account-quota",
      attempt: 1,
    } as const;
    expect(state.observe(terminal)).toBeUndefined();
    expect(state.lastStop).toBeUndefined();
    state.observe({ ...base, phase: "accepted" });
    expect(state.observe(terminal)).toMatchObject({ reason: "quota", stopReason: "bound-quota" });
    expect(state.lastStop).toMatchObject({ attempt: 1, reason: "quota" });
  });

  it("retains the cause of an already-visible stream failure but does not warn on cancellation", () => {
    const state = new RecoveryProgress(() => 1000);
    state.observe({ ...base, phase: "accepted" });
    state.observe({ ...base, phase: "upstream-event", eventType: "response.output_text.delta" });
    state.observe({
      ...base,
      phase: "upstream-event",
      eventType: "failure:sse-error",
      upstreamErrorCode: "model_at_capacity",
    });
    expect(
      state.observe({ ...base, phase: "terminal", failureCode: "stream-failed" }),
    ).toMatchObject({
      reason: "capacity",
      stopReason: "unsafe-replay",
    });
    const cancelled = { ...base, requestId: "request-cancelled" };
    state.observe({ ...cancelled, phase: "accepted" });
    state.observe({ ...cancelled, phase: "replay" });
    expect(state.stop(cancelled.requestId, "downstream-websocket-close")).toMatchObject({
      stopReason: "cancelled",
    });
    expect(state.lastStop?.requestId).toBe(base.requestId);
  });
});
