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
});
