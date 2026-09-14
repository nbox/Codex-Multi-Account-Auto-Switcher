import type { AccountAvailability } from "../domain/account.js";
import type { AccountId } from "../domain/ids.js";
import type { AccountQuotaSnapshot, AbsoluteQuota } from "../domain/quota.js";
import { assessQuotaSnapshot } from "../quota/snapshot-assessment.js";
import { planQuotaCapacity } from "../quota/capacity-plan.js";
import type { PrioritizedSelectionCandidate } from "./selector.js";

const MAX_AUTOMATIC_CANDIDATES = 1_024;

export interface AutomaticQuotaCandidate {
  readonly account: PrioritizedSelectionCandidate;
  readonly snapshot: AccountQuotaSnapshot | null;
}

export type AutomaticSelectionSkipReason =
  | "account-disabled"
  | "availability-unknown"
  | "cooldown-active"
  | "quota-exhausted"
  | "reauth-required"
  | "account-error"
  | "quota-missing"
  | "quota-stale"
  | "quota-low-confidence"
  | "quota-contradictory"
  | "quota-account-mismatch"
  | "quota-unavailable"
  | "lower-routing-priority";

export interface AutomaticSelectionSkip {
  readonly accountId: AccountId;
  readonly reason: AutomaticSelectionSkipReason;
}

export type AutomaticAccountSelection =
  | {
      readonly kind: "selected";
      readonly accountId: AccountId;
      readonly reason: "highest-available-quota";
      readonly remainingPercent: number | null;
      readonly remainingAbsolute: AbsoluteQuota | null;
      readonly skipped: readonly AutomaticSelectionSkip[];
    }
  | {
      readonly kind: "unavailable";
      readonly reason: "pool-exhausted";
      readonly skipped: readonly AutomaticSelectionSkip[];
    };

interface ScoredCandidate {
  readonly candidate: AutomaticQuotaCandidate;
  readonly remainingPercent: number | null;
  readonly remainingAbsolute: AbsoluteQuota | null;
  readonly score: number;
  readonly scoreKind: "percent" | "absolute";
}

function timestamp(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function earliestResetAt(candidate: AutomaticQuotaCandidate): number | null {
  let earliest: number | null = null;
  for (const window of candidate.snapshot?.windows ?? []) {
    const resetAt = timestamp(window.resetsAt);
    if (resetAt === null) continue;
    earliest = earliest === null ? resetAt : Math.min(earliest, resetAt);
  }
  return earliest;
}

function accountSkipReason(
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

function snapshotSkipReason(
  candidate: AutomaticQuotaCandidate,
  now: Date,
): AutomaticSelectionSkipReason | null {
  const snapshot = candidate.snapshot;
  if (snapshot === null) return "quota-missing";
  if (snapshot.accountId !== candidate.account.id) return "quota-account-mismatch";

  const assessment = assessQuotaSnapshot(snapshot, now);
  if (assessment.hasContradiction) return "quota-contradictory";
  if (assessment.isStale) return "quota-stale";
  if (assessment.hasLowConfidence) return "quota-low-confidence";
  if (assessment.capacityAvailability === "exhausted") return "quota-exhausted";
  if (assessment.capacityAvailability !== "available") return "quota-unavailable";
  return null;
}

function scoreCandidate(candidate: AutomaticQuotaCandidate): ScoredCandidate | null {
  if (candidate.snapshot === null) return null;
  const plan = planQuotaCapacity(candidate.snapshot);
  const remainingPercent = plan.effectiveRemainingPercent;
  const remainingAbsolute = plan.effectiveAbsolute;

  if (remainingPercent !== null && Number.isFinite(remainingPercent)) {
    return {
      candidate,
      remainingPercent,
      remainingAbsolute,
      score: remainingPercent,
      scoreKind: "percent",
    };
  }
  if (remainingAbsolute !== null && Number.isFinite(remainingAbsolute.remaining)) {
    return {
      candidate,
      remainingPercent: null,
      remainingAbsolute,
      score: remainingAbsolute.remaining,
      scoreKind: "absolute",
    };
  }
  return null;
}

function isBetter(left: ScoredCandidate, right: ScoredCandidate): boolean {
  // Percentages are comparable across accounts. Absolute values are compared
  // only when both candidates expose the same unit and comparability key.
  if (left.scoreKind !== right.scoreKind) {
    // A percentage/absolute mismatch cannot be compared safely. Preserve input
    // order instead of inventing precision across incompatible units.
    return false;
  }
  if (left.scoreKind === "percent" && right.scoreKind === "percent") {
    if (left.score !== right.score) return left.score > right.score;
  }
  if (left.scoreKind === "absolute" && right.scoreKind === "absolute") {
    const leftAbsolute = left.remainingAbsolute;
    const rightAbsolute = right.remainingAbsolute;
    const comparable =
      leftAbsolute !== null &&
      rightAbsolute !== null &&
      leftAbsolute.unit === rightAbsolute.unit &&
      leftAbsolute.comparabilityKey === rightAbsolute.comparabilityKey;
    // Freshness cannot make incompatible absolute units comparable. Keep the
    // caller's stable account order when their capacities have different
    // units or provider-defined comparability keys.
    if (!comparable) return false;
    if (left.score !== right.score) return left.score > right.score;
  }

  // Ties prefer the freshest verified observation. This makes a newly reset
  // account win deterministically without moving an already accepted session.
  const leftCapturedAt = timestamp(left.candidate.snapshot?.capturedAt);
  const rightCapturedAt = timestamp(right.candidate.snapshot?.capturedAt);
  if (leftCapturedAt !== null && rightCapturedAt !== null && leftCapturedAt !== rightCapturedAt) {
    return leftCapturedAt > rightCapturedAt;
  }

  // If observations were captured together, prefer the account whose next
  // reset arrives sooner so expiring capacity is not stranded.
  const leftResetAt = earliestResetAt(left.candidate);
  const rightResetAt = earliestResetAt(right.candidate);
  if (leftResetAt !== null && rightResetAt !== null && leftResetAt !== rightResetAt) {
    return leftResetAt < rightResetAt;
  }

  return left.candidate.account.id.localeCompare(right.candidate.account.id, "en") < 0;
}

/**
 * Selects the account with the greatest known, comparable remaining quota.
 * Unknown, stale, contradictory and exhausted snapshots are never selected.
 * This function does not mutate account, quota or pin state; retry and
 * failover policy is owned by later routing tasks.
 */
export function selectQuotaAwareAccount(
  candidates: readonly AutomaticQuotaCandidate[],
  now: Date,
): AutomaticAccountSelection {
  if (candidates.length > MAX_AUTOMATIC_CANDIDATES) {
    throw new RangeError(
      `Automatic selection accepts at most ${MAX_AUTOMATIC_CANDIDATES} candidates`,
    );
  }
  const seen = new Set<AccountId>();
  const skipped: AutomaticSelectionSkip[] = [];
  const scoredCandidates: ScoredCandidate[] = [];

  for (const candidate of candidates) {
    if (seen.has(candidate.account.id)) {
      throw new TypeError("Automatic selection candidates must have unique account IDs");
    }
    seen.add(candidate.account.id);

    const accountReason = accountSkipReason(candidate.account);
    if (accountReason !== null) {
      skipped.push({ accountId: candidate.account.id, reason: accountReason });
      continue;
    }
    const quotaReason = snapshotSkipReason(candidate, now);
    if (quotaReason !== null) {
      skipped.push({ accountId: candidate.account.id, reason: quotaReason });
      continue;
    }
    const scored = scoreCandidate(candidate);
    if (scored === null) {
      skipped.push({ accountId: candidate.account.id, reason: "quota-unavailable" });
      continue;
    }
    scoredCandidates.push(scored);
  }

  if (scoredCandidates.length === 0) {
    return { kind: "unavailable", reason: "pool-exhausted", skipped };
  }
  const highestPriority = Math.max(
    ...scoredCandidates.map(({ candidate }) => candidate.account.routingPriority),
  );
  const eligibleTier = scoredCandidates.filter(({ candidate }) => {
    if (candidate.account.routingPriority === highestPriority) return true;
    skipped.push({ accountId: candidate.account.id, reason: "lower-routing-priority" });
    return false;
  });
  let selected = eligibleTier[0] ?? null;
  for (const scored of eligibleTier.slice(1)) {
    if (selected === null || isBetter(scored, selected)) selected = scored;
  }
  if (selected === null) {
    return { kind: "unavailable", reason: "pool-exhausted", skipped };
  }
  return {
    kind: "selected",
    accountId: selected.candidate.account.id,
    reason: "highest-available-quota",
    remainingPercent: selected.remainingPercent,
    remainingAbsolute: selected.remainingAbsolute,
    skipped,
  };
}
