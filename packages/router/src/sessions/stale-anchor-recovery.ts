import {
  evaluateReplaySafety,
  type ReplaySafetyDecision,
  type ReplaySafetyState,
} from "@codex-switcher/core";

import type { ResponseAnchorSource } from "./response-anchor.js";

const STALE_ANCHOR_CODES = new Set([
  "previous_response_not_found",
  "codex_previous_response_stale",
]);
const MAX_RESPONSE_ID_LENGTH = 512;

export interface StaleAnchorFailure {
  readonly code: string;
  readonly parameter?: string;
}

export interface StaleAnchorRecoveryInput {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly anchorSource: ResponseAnchorSource;
  readonly failure: StaleAnchorFailure;
  readonly replaySafety: ReplaySafetyState;
  readonly completeFreshInputAvailable: boolean;
  readonly staleRecoveryAttempts: number;
}

export type StaleAnchorRecoveryDecision =
  | {
      readonly eligible: true;
      readonly reason: "safe-fresh-replay";
      readonly payload: Readonly<Record<string, unknown>>;
      readonly source: ResponseAnchorSource;
    }
  | {
      readonly eligible: false;
      readonly reason:
        | "failure-not-stale-anchor"
        | "invalid-anchor"
        | "fresh-input-unavailable"
        | "attempt-exhausted"
        | ReplaySafetyDecision["reason"];
    };

function hasValidAnchor(payload: Readonly<Record<string, unknown>>): boolean {
  const value = payload["previous_response_id"];
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_RESPONSE_ID_LENGTH &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isStaleAnchorFailure(failure: StaleAnchorFailure): boolean {
  return (
    STALE_ANCHOR_CODES.has(failure.code) &&
    (failure.parameter === undefined || failure.parameter === "previous_response_id")
  );
}

/** One-shot fresh replay planner; it never mutates the original request body. */
export function planStaleAnchorRecovery(
  input: StaleAnchorRecoveryInput,
): StaleAnchorRecoveryDecision {
  if (!isStaleAnchorFailure(input.failure)) {
    return { eligible: false, reason: "failure-not-stale-anchor" };
  }
  if (!hasValidAnchor(input.payload)) return { eligible: false, reason: "invalid-anchor" };
  if (!Number.isSafeInteger(input.staleRecoveryAttempts) || input.staleRecoveryAttempts !== 0) {
    return { eligible: false, reason: "attempt-exhausted" };
  }
  if (!input.completeFreshInputAvailable) {
    return { eligible: false, reason: "fresh-input-unavailable" };
  }
  const replay = evaluateReplaySafety(input.replaySafety);
  if (!replay.eligible) return replay;
  return {
    eligible: true,
    reason: "safe-fresh-replay",
    payload: Object.fromEntries(
      Object.entries(input.payload).filter(([key]) => key !== "previous_response_id"),
    ),
    source: input.anchorSource,
  };
}
