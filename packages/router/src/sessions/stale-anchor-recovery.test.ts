import { describe, expect, it } from "vitest";

import type { ReplayBarrier, ReplaySafetyState } from "@codex-switcher/core";

import { planStaleAnchorRecovery } from "./stale-anchor-recovery.js";

function state(overrides: Partial<ReplaySafetyState> = {}): ReplaySafetyState {
  return {
    lifecycle: "upstream-pending",
    barriers: [],
    ambiguous: false,
    ...overrides,
  };
}

function input(overrides: Partial<Parameters<typeof planStaleAnchorRecovery>[0]> = {}) {
  return {
    payload: {
      type: "response.create",
      previous_response_id: "resp_stale",
      input: [{ role: "user", content: "hello" }],
      future_field: { preserve: true },
    },
    anchorSource: "client-supplied" as const,
    failure: { code: "previous_response_not_found", parameter: "previous_response_id" },
    replaySafety: state(),
    completeFreshInputAvailable: true,
    staleRecoveryAttempts: 0,
    ...overrides,
  };
}

describe("planStaleAnchorRecovery", () => {
  it("creates one fresh body by removing only the verified stale anchor", () => {
    const original = input();
    const decision = planStaleAnchorRecovery(original);
    expect(decision).toEqual({
      eligible: true,
      reason: "safe-fresh-replay",
      source: "client-supplied",
      payload: {
        type: "response.create",
        input: [{ role: "user", content: "hello" }],
        future_field: { preserve: true },
      },
    });
    expect(original.payload["previous_response_id"]).toBe("resp_stale");
  });

  it("accepts only typed stale-anchor failures", () => {
    expect(planStaleAnchorRecovery(input({ failure: { code: "upstream_unavailable" } }))).toEqual({
      eligible: false,
      reason: "failure-not-stale-anchor",
    });
    expect(
      planStaleAnchorRecovery(
        input({ failure: { code: "previous_response_not_found", parameter: "model" } }),
      ),
    ).toEqual({ eligible: false, reason: "failure-not-stale-anchor" });
  });

  it("requires a valid anchor and a complete self-contained fresh body", () => {
    expect(planStaleAnchorRecovery(input({ payload: { previous_response_id: "" } }))).toEqual({
      eligible: false,
      reason: "invalid-anchor",
    });
    expect(planStaleAnchorRecovery(input({ completeFreshInputAvailable: false }))).toEqual({
      eligible: false,
      reason: "fresh-input-unavailable",
    });
  });

  it("permits at most one stale-anchor recovery attempt", () => {
    for (const staleRecoveryAttempts of [-1, 1, 2, Number.NaN]) {
      expect(planStaleAnchorRecovery(input({ staleRecoveryAttempts }))).toEqual({
        eligible: false,
        reason: "attempt-exhausted",
      });
    }
  });

  it("fails closed after every visible, tool or side-effect barrier", () => {
    for (const barrier of [
      "visible-output",
      "tool-observed",
      "side-effect-observed",
    ] satisfies readonly ReplayBarrier[]) {
      expect(
        planStaleAnchorRecovery(input({ replaySafety: state({ barriers: [barrier] }) })),
      ).toEqual({ eligible: false, reason: "replay-barrier" });
    }
  });

  it("fails closed when recovery state is ambiguous", () => {
    expect(planStaleAnchorRecovery(input({ replaySafety: state({ ambiguous: true }) }))).toEqual({
      eligible: false,
      reason: "ambiguous-state",
    });
  });

  it("fails closed after cancellation, completion, interruption or failure", () => {
    for (const lifecycle of ["cancelled", "completed", "interrupted", "failed"] as const) {
      expect(planStaleAnchorRecovery(input({ replaySafety: state({ lifecycle }) }))).toEqual({
        eligible: false,
        reason: "lifecycle-terminal",
      });
    }
  });
});
