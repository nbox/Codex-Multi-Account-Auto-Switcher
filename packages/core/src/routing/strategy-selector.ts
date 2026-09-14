import type { AccountAvailability } from "../domain/account.js";
import type { AccountId } from "../domain/ids.js";
import type { PrioritizedSelectionCandidate } from "./selector.js";
import type { AutomaticSelectionSkip, AutomaticSelectionSkipReason } from "./quota-selector.js";

const MAX_STRATEGY_CANDIDATES = 1_024;

export type StrategySelection =
  | {
      readonly kind: "selected";
      readonly accountId: AccountId;
      readonly strategy: "round-robin" | "active-first";
      readonly reason: "next-eligible" | "active-account" | "active-account-unavailable-fallback";
      readonly skipped: readonly AutomaticSelectionSkip[];
    }
  | {
      readonly kind: "unavailable";
      readonly strategy: "round-robin" | "active-first";
      readonly reason: "pool-exhausted";
      readonly skipped: readonly AutomaticSelectionSkip[];
    };

function unavailableReason(
  candidate: PrioritizedSelectionCandidate,
): AutomaticSelectionSkipReason | null {
  if (!candidate.enabled || candidate.status === "disabled") return "account-disabled";
  const reasons: Record<AccountAvailability, AutomaticSelectionSkipReason | null> = {
    unknown: "availability-unknown",
    ready: null,
    refreshing: null,
    cooldown: "cooldown-active",
    "quota-exhausted": "quota-exhausted",
    "reauth-required": "reauth-required",
    disabled: "account-disabled",
    error: "account-error",
  };
  return reasons[candidate.status];
}

function partitionCandidates(candidates: readonly PrioritizedSelectionCandidate[]): {
  readonly eligible: readonly PrioritizedSelectionCandidate[];
  readonly skipped: readonly AutomaticSelectionSkip[];
} {
  if (candidates.length > MAX_STRATEGY_CANDIDATES) {
    throw new RangeError(
      `Strategy selection accepts at most ${MAX_STRATEGY_CANDIDATES} candidates`,
    );
  }
  const seen = new Set<AccountId>();
  const eligible: PrioritizedSelectionCandidate[] = [];
  const skipped: AutomaticSelectionSkip[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) {
      throw new TypeError("Strategy selection candidates must have unique account IDs");
    }
    seen.add(candidate.id);
    const reason = unavailableReason(candidate);
    if (reason === null) eligible.push(candidate);
    else skipped.push({ accountId: candidate.id, reason });
  }
  if (eligible.length === 0) return { eligible, skipped };
  const highestPriority = Math.max(...eligible.map(({ routingPriority }) => routingPriority));
  return {
    eligible: eligible.filter((candidate) => {
      if (candidate.routingPriority === highestPriority) return true;
      skipped.push({ accountId: candidate.id, reason: "lower-routing-priority" });
      return false;
    }),
    skipped,
  };
}

/**
 * Selects the next eligible account after an explicit cursor. The cursor is
 * caller-owned state: this policy never mutates a global or process cursor.
 */
export function selectRoundRobinAccount(
  candidates: readonly PrioritizedSelectionCandidate[],
  cursorAccountId?: AccountId,
): StrategySelection {
  const { eligible, skipped } = partitionCandidates(candidates);
  if (eligible.length === 0) {
    return { kind: "unavailable", strategy: "round-robin", reason: "pool-exhausted", skipped };
  }
  const cursorIndex =
    cursorAccountId === undefined
      ? -1
      : eligible.findIndex((candidate) => candidate.id === cursorAccountId);
  const selected = eligible[(cursorIndex + 1) % eligible.length];
  if (selected === undefined) {
    return { kind: "unavailable", strategy: "round-robin", reason: "pool-exhausted", skipped };
  }
  return {
    kind: "selected",
    accountId: selected.id,
    strategy: "round-robin",
    reason: "next-eligible",
    skipped,
  };
}

/**
 * Prefers the supplied active account while it remains eligible. If it is
 * absent or unavailable, the first eligible account is selected in snapshot
 * order and the unavailable active account remains visible in `skipped`.
 */
export function selectActiveFirstAccount(
  candidates: readonly PrioritizedSelectionCandidate[],
  activeAccountId?: AccountId,
): StrategySelection {
  const { eligible, skipped } = partitionCandidates(candidates);
  if (eligible.length === 0) {
    return { kind: "unavailable", strategy: "active-first", reason: "pool-exhausted", skipped };
  }
  if (activeAccountId !== undefined) {
    const active = eligible.find((candidate) => candidate.id === activeAccountId);
    if (active !== undefined) {
      return {
        kind: "selected",
        accountId: active.id,
        strategy: "active-first",
        reason: "active-account",
        skipped,
      };
    }
  }
  const first = eligible[0];
  if (first === undefined) {
    return { kind: "unavailable", strategy: "active-first", reason: "pool-exhausted", skipped };
  }
  return {
    kind: "selected",
    accountId: first.id,
    strategy: "active-first",
    reason: activeAccountId === undefined ? "next-eligible" : "active-account-unavailable-fallback",
    skipped,
  };
}
