import { describe, expect, it } from "vitest";

import {
  classifyWebSocketApplicationFailure,
  classifyWebSocketClose,
  classifyWebSocketTransportFailure,
  classifyWebSocketUpgradeFailure,
  evaluateWebSocketFallback,
  type WebSocketFailure,
} from "./websocket-failure-policy.js";

function decision(
  failure: WebSocketFailure,
  overrides: Partial<Parameters<typeof evaluateWebSocketFallback>[0]> = {},
) {
  return evaluateWebSocketFallback({
    failure,
    lifecycle: "upstream-pending",
    replayBarriers: [],
    attemptsUsed: 1,
    maxAttempts: 2,
    continuityAccountRequired: false,
    canRetrySameAccount: false,
    hasAlternateAccount: true,
    ...overrides,
  });
}

describe("WebSocket failure policy", () => {
  it("classifies upgrade responses without inspecting response bodies", () => {
    expect(classifyWebSocketUpgradeFailure(101)).toBeNull();
    expect(classifyWebSocketUpgradeFailure(401)).toMatchObject({ kind: "authentication" });
    expect(classifyWebSocketUpgradeFailure(429, 2_000)).toEqual({
      kind: "rate-limit",
      status: 429,
      closeCode: null,
      retryAfterMs: 2_000,
    });
    expect(classifyWebSocketUpgradeFailure(503)).toMatchObject({ kind: "server" });
  });

  it("classifies normal, retryable and protocol close codes distinctly", () => {
    expect(classifyWebSocketClose(1000)).toBeNull();
    expect(classifyWebSocketClose(1006)).toMatchObject({ kind: "connection", closeCode: 1006 });
    expect(classifyWebSocketClose(1013)).toMatchObject({ kind: "server", closeCode: 1013 });
    expect(classifyWebSocketClose(1007)).toMatchObject({ kind: "protocol", closeCode: 1007 });
    expect(classifyWebSocketClose(1008)).toMatchObject({ kind: "client", closeCode: 1008 });
  });

  it("keeps explicit transport timeouts separate from generic close codes", () => {
    expect(classifyWebSocketTransportFailure("connect")).toMatchObject({ kind: "connection" });
    expect(classifyWebSocketTransportFailure("prepare-timeout")).toMatchObject({ kind: "timeout" });
    expect(classifyWebSocketTransportFailure("idle-timeout")).toMatchObject({ kind: "timeout" });
    expect(classifyWebSocketTransportFailure("cancelled")).toMatchObject({ kind: "cancelled" });
  });

  it("retries a movable pre-visible failure on an alternate account", () => {
    expect(decision(classifyWebSocketUpgradeFailure(503)!)).toMatchObject({
      action: "retry-next-account",
      reason: "pre-visible-retryable-failure",
      recordCircuitFailure: true,
    });
  });

  it("reconnects only the required continuity owner when an anchor is present", () => {
    const transport = classifyWebSocketTransportFailure("connect");
    expect(
      decision(transport, { continuityAccountRequired: true, canRetrySameAccount: true }),
    ).toMatchObject({ action: "retry-same-account", reason: "continuity-owner-reconnect" });
    expect(
      decision(transport, { continuityAccountRequired: true, canRetrySameAccount: false }),
    ).toMatchObject({ action: "stop", reason: "continuity-owner-unavailable" });
  });

  it("routes only exact stale-anchor errors to the dedicated recovery planner", () => {
    expect(
      decision(
        classifyWebSocketApplicationFailure("previous_response_not_found", "previous_response_id"),
      ),
    ).toMatchObject({ action: "stop", reason: "stale-anchor-recovery-required" });
    expect(decision(classifyWebSocketApplicationFailure("other"))).toMatchObject({
      action: "stop",
      reason: "failure-not-retryable",
    });
  });

  it("blocks replay after visibility, tool observation, ambiguity or cancellation", () => {
    const transport = classifyWebSocketTransportFailure("connect");
    expect(
      decision(transport, { lifecycle: "streaming-visible", replayBarriers: ["visible-output"] }),
    ).toMatchObject({ action: "stop", reason: "replay-blocked" });
    expect(decision(transport, { replayBarriers: ["tool-observed"] })).toMatchObject({
      action: "stop",
      reason: "replay-blocked",
    });
    expect(decision(transport, { ambiguousState: true })).toMatchObject({
      action: "stop",
      reason: "replay-blocked",
    });
    expect(decision(classifyWebSocketTransportFailure("cancelled"))).toMatchObject({
      action: "stop",
      reason: "request-cancelled",
    });
  });

  it("stops for protocol/authentication failures and exhausted budgets", () => {
    expect(decision(classifyWebSocketClose(1002)!)).toMatchObject({
      action: "stop",
      reason: "failure-not-retryable",
    });
    expect(decision(classifyWebSocketUpgradeFailure(401)!)).toMatchObject({
      action: "stop",
      reason: "failure-not-retryable",
    });
    expect(decision(classifyWebSocketUpgradeFailure(503)!, { attemptsUsed: 2 })).toMatchObject({
      action: "stop",
      reason: "attempt-budget-exhausted",
    });
  });
});
