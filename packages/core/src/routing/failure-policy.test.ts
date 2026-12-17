import { describe, expect, it } from "vitest";

import {
  classifyHttpFailure,
  classifyUpstreamFailure,
  classifyTransportFailure,
  evaluateHttpFailover,
  isProviderRetryAfterDiagnosticOnly,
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
    expect(classifyUpstreamFailure(429, "rate_limit_exceeded", 4_000)).toEqual({
      kind: "rate-limit",
      status: 429,
      retryAfterMs: 4_000,
    });
  });

  it("recognizes structured transient failures inside an HTTP 200 stream", () => {
    expect(classifyUpstreamFailure(200, "server_error")).toEqual({
      kind: "server",
      status: 200,
      retryAfterMs: null,
    });
    expect(classifyUpstreamFailure(200, "request_timeout")).toEqual({
      kind: "timeout",
      status: 200,
      retryAfterMs: null,
    });
  });

  it("recognizes server_is_overloaded regardless of the transport status", () => {
    expect(classifyUpstreamFailure(200, "server_is_overloaded")).toEqual({
      kind: "server",
      status: 200,
      retryAfterMs: null,
    });
    expect(classifyUpstreamFailure(400, "server_is_overloaded")).toEqual({
      kind: "server",
      status: 400,
      retryAfterMs: null,
    });
  });

  it("keeps overload and capacity Retry-After values diagnostic-only", () => {
    const capacity = classifyUpstreamFailure(200, "model_at_capacity", 300_000)!;
    expect(isProviderRetryAfterDiagnosticOnly(capacity)).toBe(true);
    expect(
      evaluateHttpFailover({
        failure: capacity,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 1,
        maxAttempts: 3,
        hasAlternateAccount: false,
        sameAccountRetriesUsed: 2,
        maxSameAccountRetries: 2,
        allowPoolRetry: true,
      }),
    ).toMatchObject({ action: "retry-pool", cooldownMs: null });

    const overloaded = classifyUpstreamFailure(200, "server_is_overloaded", 300_000)!;
    expect(isProviderRetryAfterDiagnosticOnly(overloaded, "server_is_overloaded")).toBe(true);
    expect(
      evaluateHttpFailover({
        failure: overloaded,
        providerCode: "server_is_overloaded",
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 1,
        maxAttempts: 3,
        hasAlternateAccount: true,
      }),
    ).toMatchObject({ action: "retry-next-account", cooldownMs: null });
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

  it("starts a fresh pool cycle when all accounts are temporarily exhausted", () => {
    expect(
      evaluateHttpFailover({
        failure: classifyUpstreamFailure(200, "model_at_capacity")!,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: 4,
        maxAttempts: 20,
        hasAlternateAccount: false,
        sameAccountRetriesUsed: 2,
        maxSameAccountRetries: 2,
        allowPoolRetry: true,
      }),
    ).toEqual({
      action: "retry-pool",
      reason: "pool-exhausted",
      cooldownMs: null,
      markRateLimited: false,
      recordCircuitFailure: false,
    });
  });

  it("waits for a temporarily throttled pool but not a confirmed exhausted quota", () => {
    const input = {
      lifecycle: "upstream-pending" as const,
      replayBarriers: [],
      attemptsUsed: 2,
      maxAttempts: 20,
      hasAlternateAccount: false,
      allowPoolRetry: true,
    };
    expect(
      evaluateHttpFailover({ ...input, failure: classifyHttpFailure(429, 5_000)! }),
    ).toMatchObject({
      action: "retry-pool",
      cooldownMs: 5_000,
    });
    expect(
      evaluateHttpFailover({
        ...input,
        failure: classifyUpstreamFailure(429, "usage_limit_reached")!,
      }),
    ).toMatchObject({ action: "stop", reason: "no-alternate-account" });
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
