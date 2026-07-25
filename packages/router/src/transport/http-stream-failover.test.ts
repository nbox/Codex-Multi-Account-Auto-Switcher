import { describe, expect, it, vi } from "vitest";

import { accountId, classifyHttpFailure, classifyTransportFailure } from "@codex-switcher/core";

import { runHttpStreamFailover } from "./http-stream-failover.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000111");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000112");
const ACCOUNT_C = accountId("00000000-0000-4000-8000-000000000113");

describe("runHttpStreamFailover", () => {
  it("retries a pre-visible 429 on one alternate account", async () => {
    const attempt = vi
      .fn()
      .mockResolvedValueOnce({
        kind: "failure",
        failure: classifyHttpFailure(429, 1_000)!,
        lifecycle: "upstream-pending",
        replayBarriers: [],
      })
      .mockResolvedValueOnce({ kind: "success", value: "stream-b" });
    await expect(
      runHttpStreamFailover({
        primaryAccountId: ACCOUNT_A,
        candidateAccountIds: [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C],
        maxAttempts: 2,
        signal: new AbortController().signal,
        attempt,
      }),
    ).resolves.toMatchObject({
      kind: "success",
      accountId: ACCOUNT_B,
      value: "stream-b",
      attempts: [
        { accountId: ACCOUNT_A, outcome: "failure", failureKind: "rate-limit" },
        { accountId: ACCOUNT_B, outcome: "success", failureKind: null },
      ],
    });
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("does not replay after visible output", async () => {
    const attempt = vi.fn().mockResolvedValue({
      kind: "failure",
      failure: classifyTransportFailure("connection"),
      lifecycle: "streaming-visible",
      replayBarriers: ["visible-output"],
    });
    await expect(
      runHttpStreamFailover({
        primaryAccountId: ACCOUNT_A,
        candidateAccountIds: [ACCOUNT_B],
        maxAttempts: 2,
        signal: new AbortController().signal,
        attempt,
      }),
    ).resolves.toMatchObject({ kind: "failed", decision: { reason: "replay-blocked" } });
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("does not replay after tool observation, side effects or ambiguous state", async () => {
    for (const attemptResult of [
      {
        kind: "failure" as const,
        failure: classifyTransportFailure("connection"),
        lifecycle: "upstream-pending" as const,
        replayBarriers: ["tool-observed"] as const,
      },
      {
        kind: "failure" as const,
        failure: classifyTransportFailure("connection"),
        lifecycle: "upstream-pending" as const,
        replayBarriers: ["side-effect-observed"] as const,
      },
      {
        kind: "failure" as const,
        failure: classifyTransportFailure("connection"),
        lifecycle: "upstream-pending" as const,
        replayBarriers: [],
        ambiguousState: true,
      },
    ]) {
      const attempt = vi.fn().mockResolvedValue(attemptResult);
      await expect(
        runHttpStreamFailover({
          primaryAccountId: ACCOUNT_A,
          candidateAccountIds: [ACCOUNT_B],
          maxAttempts: 2,
          signal: new AbortController().signal,
          attempt,
        }),
      ).resolves.toMatchObject({ kind: "failed", decision: { reason: "replay-blocked" } });
      expect(attempt).toHaveBeenCalledTimes(1);
    }
  });

  it("bounds fan-out, attempt budget, cancellation and thrown failures", async () => {
    const cancelled = new AbortController();
    cancelled.abort();
    const never = vi.fn();
    await expect(
      runHttpStreamFailover({
        primaryAccountId: ACCOUNT_A,
        candidateAccountIds: [ACCOUNT_B, ACCOUNT_C],
        maxAttempts: 2,
        signal: cancelled.signal,
        attempt: never,
      }),
    ).resolves.toMatchObject({ kind: "failed", decision: { reason: "request-cancelled" } });
    expect(never).not.toHaveBeenCalled();

    const throwing = vi.fn().mockRejectedValue(new Error("opaque"));
    await expect(
      runHttpStreamFailover({
        primaryAccountId: ACCOUNT_A,
        candidateAccountIds: [ACCOUNT_B, ACCOUNT_C],
        maxAttempts: 6,
        signal: new AbortController().signal,
        attempt: throwing,
      }),
    ).resolves.toMatchObject({ kind: "failed", failure: { kind: "unknown" } });
    expect(throwing).toHaveBeenCalledTimes(1);
  });
});
