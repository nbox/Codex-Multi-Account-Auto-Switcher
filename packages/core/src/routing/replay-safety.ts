import type { AccountId } from "../domain/ids.js";
import type { ReplayBarrier } from "../domain/routing.js";
import {
  addReplayBarrier,
  isAutomaticReplayEligible,
  type RequestLifecycle,
} from "../state/request-lifecycle.js";

export type ReplayObservation = ReplayBarrier | "ambiguous";

export interface ReplaySafetyState {
  readonly lifecycle: RequestLifecycle;
  readonly barriers: readonly ReplayBarrier[];
  readonly ambiguous: boolean;
}

export type ReplaySafetyDecision =
  | { readonly eligible: true; readonly reason: "pre-visible" }
  | {
      readonly eligible: false;
      readonly reason: "ambiguous-state" | "lifecycle-terminal" | "replay-barrier";
    };

export interface ContinuityOwnerSource {
  readonly source: string;
  readonly accountId: AccountId | null | undefined;
}

export type ContinuityOwnerResult =
  | { readonly kind: "none"; readonly accountId: null }
  | { readonly kind: "owner"; readonly accountId: AccountId }
  | { readonly kind: "conflict"; readonly sources: readonly string[] };

/** Monotonic replay state: observation can only add a barrier or ambiguity. */
export function observeReplay(
  state: ReplaySafetyState,
  observation: ReplayObservation,
): ReplaySafetyState {
  if (observation === "ambiguous") return { ...state, ambiguous: true };
  return { ...state, barriers: addReplayBarrier(state.barriers, observation) };
}

export function evaluateReplaySafety(state: ReplaySafetyState): ReplaySafetyDecision {
  if (state.ambiguous) return { eligible: false, reason: "ambiguous-state" };
  if (state.barriers.length > 0) return { eligible: false, reason: "replay-barrier" };
  if (!isAutomaticReplayEligible(state.lifecycle, state.barriers)) {
    return { eligible: false, reason: "lifecycle-terminal" };
  }
  return { eligible: true, reason: "pre-visible" };
}

/** Resolves account-owned continuity sources without caller-precedence fallback. */
export function resolveContinuityOwner(
  sources: readonly ContinuityOwnerSource[],
): ContinuityOwnerResult {
  const owners = sources.filter(
    (source): source is ContinuityOwnerSource & { readonly accountId: AccountId } =>
      source.accountId !== null && source.accountId !== undefined,
  );
  if (owners.length === 0) return { kind: "none", accountId: null };
  const owner = owners[0];
  if (owner === undefined) return { kind: "none", accountId: null };
  const conflicting = owners.filter((source) => source.accountId !== owner.accountId);
  if (conflicting.length > 0) {
    return { kind: "conflict", sources: owners.map((source) => source.source) };
  }
  return { kind: "owner", accountId: owner.accountId };
}
