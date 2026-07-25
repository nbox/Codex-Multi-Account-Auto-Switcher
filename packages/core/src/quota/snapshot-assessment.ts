import type { AccountQuotaSnapshot } from "../domain/quota.js";
import { planQuotaCapacity, type QuotaCapacityAvailability } from "./capacity-plan.js";

const DEFAULT_FUTURE_SKEW_TOLERANCE_MS = 5 * 60_000;

export type QuotaSnapshotAssessmentState =
  "contradictory" | "fresh" | "low-confidence" | "missing" | "stale";

export interface QuotaSnapshotAssessment {
  readonly state: QuotaSnapshotAssessmentState;
  readonly capacityAvailability: QuotaCapacityAvailability | null;
  readonly ageMs: number | null;
  readonly staleByMs: number | null;
  readonly isStale: boolean;
  readonly hasContradiction: boolean;
  readonly hasLowConfidence: boolean;
}

export interface AssessQuotaSnapshotOptions {
  readonly futureSkewToleranceMs?: number;
}

function timestamp(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function tolerance(value: number | undefined): number {
  return Number.isSafeInteger(value) && value !== undefined && value >= 0
    ? Math.min(value, 60 * 60_000)
    : DEFAULT_FUTURE_SKEW_TOLERANCE_MS;
}

/** Assess freshness/confidence independently from the snapshot's capacity decision. */
export function assessQuotaSnapshot(
  snapshot: AccountQuotaSnapshot | null | undefined,
  now: Date,
  options: AssessQuotaSnapshotOptions = {},
): QuotaSnapshotAssessment {
  const nowMs = now.getTime();
  if (snapshot === null || snapshot === undefined) {
    return {
      state: "missing",
      capacityAvailability: null,
      ageMs: null,
      staleByMs: null,
      isStale: false,
      hasContradiction: false,
      hasLowConfidence: true,
    };
  }
  const plan = planQuotaCapacity(snapshot);
  if (snapshot.windows.length === 0) {
    return {
      state: "missing",
      capacityAvailability: plan.availability,
      ageMs: null,
      staleByMs: null,
      isStale: false,
      hasContradiction: false,
      hasLowConfidence: true,
    };
  }
  const capturedAtMs = timestamp(snapshot.capturedAt);
  const staleAfterMs = timestamp(snapshot.staleAfter);
  const futureTolerance = tolerance(options.futureSkewToleranceMs);
  const invalidSnapshotTime =
    !Number.isFinite(nowMs) ||
    capturedAtMs === null ||
    staleAfterMs === null ||
    staleAfterMs <= capturedAtMs ||
    capturedAtMs > nowMs + futureTolerance;
  const invalidWindowTime = snapshot.windows.some((window) => {
    const observedAtMs = timestamp(window.observedAt);
    const resetsAtMs = window.resetsAt === undefined ? null : timestamp(window.resetsAt);
    return (
      observedAtMs === null ||
      observedAtMs > nowMs + futureTolerance ||
      (window.resetsAt !== undefined && resetsAtMs === null)
    );
  });
  const hasContradiction =
    invalidSnapshotTime || invalidWindowTime || plan.availability === "contradictory";
  const isStale = Number.isFinite(nowMs) && staleAfterMs !== null && nowMs >= staleAfterMs;
  const hasLowConfidence =
    snapshot.windows.some((window) => window.confidence === "unknown") ||
    plan.availability === "unknown";
  const ageMs =
    capturedAtMs === null || !Number.isFinite(nowMs) ? null : Math.max(0, nowMs - capturedAtMs);
  const staleByMs = isStale && staleAfterMs !== null ? nowMs - staleAfterMs : null;
  const state: QuotaSnapshotAssessmentState = hasContradiction
    ? "contradictory"
    : isStale
      ? "stale"
      : hasLowConfidence
        ? "low-confidence"
        : "fresh";
  return {
    state,
    capacityAvailability: plan.availability,
    ageMs,
    staleByMs,
    isStale,
    hasContradiction,
    hasLowConfidence,
  };
}
