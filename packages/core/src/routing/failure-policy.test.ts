import { describe, expect, it } from "vitest";

import {
  classifyHttpFailure,
  classifyUpstreamFailure,
  classifyTransportFailure,
  evaluateHttpFailover,
} from "./failure-policy.js";

describe("HTTP failure policy", () => {
  it("classifies statuses without inspecting body or exception text", () => {
    expect(classifyHttpFailure(200)).toBeNull();
    expect(classifyHttpFailure(401)).toMatchObject({ kind: "authentication" });
    expect(classifyHttpFailure(429, 3_000)).toEqual({
      kind: "rate-limit",
      status: 429,
      retryAfterMs: 3_000,
    });
    expect(classifyHttpFailure(503)).toMatchObject({ kind: "server" });
    expect(classifyHttpFailure(700)).toEqual({ kind: "unknown", status: null, retryAfterMs: null });
    expect(classifyTransportFailure("connection")).toMatchObject({ kind: "network" });
  });

  it("refines bounded structured provider codes into model and quota failures", () => {
    expect(classifyUpstreamFailure(200, "model_at_capacity")).toMatchObject({
      kind: "model-capacity",
    });
    expect(classifyUpstreamFailure(403, "model_not_available")).toMatchObject({
      kind: "model-unsupported",
    });
    expect(classifyUpstreamFailure(200, "usage_limit_reached")).toMatchObject({
      kind: "quota-exhausted",
    });
  });

  it("retries capacity on the same account before allowing compatible-account failover", () => {
    const failure = classifyUpstreamFailure(200, "model_at_capacity")!;
    expect(
      evaluateHttpFailover({
        failure,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 1,
        maxAttempts: 6,
        hasAlternateAccount: true,
        sameAccountRetriesUsed: 0,
        maxSameAccountRetries: 2,
      }),
    ).toMatchObject({ action: "retry-same-account", recordCircuitFailure: false });
    expect(
      evaluateHttpFailover({
        failure,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 3,
        maxAttempts: 6,
        hasAlternateAccount: true,
        sameAccountRetriesUsed: 2,
        maxSameAccountRetries: 2,
      }),
    ).toMatchObject({ action: "retry-next-account", recordCircuitFailure: false });
  });

  it("retries a bounded pre-visible 429 on the next account", () => {
    expect(
      evaluateHttpFailover({
        failure: classifyHttpFailure(429, 2_000)!,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 1,
        maxAttempts: 2,
        hasAlternateAccount: true,
      }),
    ).toEqual({
      action: "retry-next-account",
      reason: "pre-visible-retryable-failure",
      cooldownMs: 2_000,
      markRateLimited: true,
      recordCircuitFailure: false,
    });
  });

  it("spends the configured per-account budget on transient failures before failover", () => {
    const failure = classifyHttpFailure(503)!;
    expect(
      evaluateHttpFailover({
        failure,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 1,
        maxAttempts: 20,
        hasAlternateAccount: true,
        sameAccountRetriesUsed: 0,
        maxSameAccountRetries: 2,
        retryTransientOnSameAccount: true,
      }),
    ).toMatchObject({ action: "retry-same-account", reason: "pre-visible-transient-failure" });
    expect(
      evaluateHttpFailover({
        failure,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 3,
        maxAttempts: 20,
        hasAlternateAccount: true,
        sameAccountRetriesUsed: 2,
        maxSameAccountRetries: 2,
        retryTransientOnSameAccount: true,
      }),
    ).toMatchObject({ action: "retry-next-account" });
  });

  it("fails closed for visible output and cancellation", () => {
    expect(
      evaluateHttpFailover({
        failure: classifyTransportFailure("connection"),
        lifecycle: "streaming-visible",
        replayBarriers: ["visible-output"],
        attemptsUsed: 1,
        maxAttempts: 2,
        hasAlternateAccount: true,
      }),
    ).toMatchObject({ action: "stop", reason: "replay-blocked" });
    expect(
      evaluateHttpFailover({
        failure: classifyTransportFailure("cancelled"),
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 1,
        maxAttempts: 2,
        hasAlternateAccount: true,
      }),
    ).toMatchObject({ action: "stop", reason: "request-cancelled" });
  });

  it("moves a pre-visible authentication failure to an alternate account", () => {
    expect(
      evaluateHttpFailover({
        failure: classifyHttpFailure(401)!,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 1,
        maxAttempts: 2,
        hasAlternateAccount: true,
      }),
    ).toMatchObject({ action: "retry-next-account" });
  });

  it("stops when the finite budget or alternate pool is exhausted", () => {
    const failure = classifyHttpFailure(503)!;
    expect(
      evaluateHttpFailover({
        failure,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 2,
        maxAttempts: 2,
        hasAlternateAccount: true,
      }),
    ).toMatchObject({ action: "stop", reason: "attempt-budget-exhausted" });
    expect(
      evaluateHttpFailover({
        failure,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 1,
        maxAttempts: 2,
        hasAlternateAccount: false,
      }),
    ).toMatchObject({ action: "stop", reason: "no-alternate-account" });
  });
});
