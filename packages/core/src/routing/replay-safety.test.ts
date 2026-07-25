import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import {
  evaluateReplaySafety,
  observeReplay,
  resolveContinuityOwner,
  type ReplaySafetyState,
} from "./replay-safety.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000121");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000122");

const PRE_VISIBLE: ReplaySafetyState = {
  lifecycle: "upstream-pending",
  barriers: [],
  ambiguous: false,
};

describe("replay safety and continuity ownership", () => {
  it("allows only pre-visible lifecycle states with no barriers", () => {
    expect(evaluateReplaySafety(PRE_VISIBLE)).toEqual({ eligible: true, reason: "pre-visible" });
    expect(evaluateReplaySafety({ ...PRE_VISIBLE, lifecycle: "streaming-visible" })).toEqual({
      eligible: false,
      reason: "lifecycle-terminal",
    });
  });

  it("monotonically blocks visible output, tool observations and side effects", () => {
    const visible = observeReplay(PRE_VISIBLE, "visible-output");
    expect(evaluateReplaySafety(visible)).toEqual({ eligible: false, reason: "replay-barrier" });
    const tool = observeReplay(PRE_VISIBLE, "tool-observed");
    expect(evaluateReplaySafety(tool)).toEqual({ eligible: false, reason: "replay-barrier" });
    const effect = observeReplay(PRE_VISIBLE, "side-effect-observed");
    expect(evaluateReplaySafety(effect)).toEqual({ eligible: false, reason: "replay-barrier" });
    expect(observeReplay(visible, "visible-output").barriers).toEqual(["visible-output"]);
  });

  it("treats ambiguous state as ineligible even without a forwarded event", () => {
    expect(evaluateReplaySafety(observeReplay(PRE_VISIBLE, "ambiguous"))).toEqual({
      eligible: false,
      reason: "ambiguous-state",
    });
  });

  it("returns one owner, none, or a hard conflict without choosing a side", () => {
    expect(resolveContinuityOwner([])).toEqual({ kind: "none", accountId: null });
    expect(resolveContinuityOwner([{ source: "session", accountId: ACCOUNT_A }])).toEqual({
      kind: "owner",
      accountId: ACCOUNT_A,
    });
    expect(
      resolveContinuityOwner([
        { source: "session", accountId: ACCOUNT_A },
        { source: "anchor", accountId: ACCOUNT_B },
      ]),
    ).toEqual({ kind: "conflict", sources: ["session", "anchor"] });
  });
});
