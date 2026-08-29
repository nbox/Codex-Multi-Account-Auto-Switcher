import type { AccountId } from "./ids.js";

export type QuotaWindowKind = "short" | "weekly" | "monthly" | "other";
export type QuotaSource = "upstream" | "response-headers" | "derived";
export type QuotaConfidence = "exact" | "estimated" | "unknown";
export type QuotaResetCreditStatus = "available" | "redeeming" | "redeemed" | "unknown";
export type QuotaResetType = "codex-rate-limits" | "unknown";

export interface AbsoluteQuota {
  readonly remaining: number;
  readonly capacity?: number;
  readonly unit: string;
  readonly comparabilityKey: string;
}

export interface QuotaWindow {
  readonly kind: QuotaWindowKind;
  readonly limitId?: string;
  readonly limitName?: string;
  readonly usedPercent?: number;
  readonly remainingPercent?: number;
  readonly absolute?: AbsoluteQuota;
  readonly resetsAt?: string;
  readonly durationSeconds?: number;
  readonly observedAt: string;
  readonly source: QuotaSource;
  readonly confidence: QuotaConfidence;
}

export interface QuotaResetCredit {
  readonly id: string;
  readonly resetType: QuotaResetType;
  readonly status: QuotaResetCreditStatus;
  readonly grantedAt: string;
  readonly expiresAt?: string;
  readonly title?: string;
  readonly description?: string;
}

export interface QuotaResetCredits {
  readonly availableCount: number;
  readonly credits?: readonly QuotaResetCredit[];
}

export interface AccountQuotaSnapshot {
  readonly accountId: AccountId;
  readonly modelFamily?: string;
  readonly windows: readonly QuotaWindow[];
  readonly resetCredits?: QuotaResetCredits;
  readonly capturedAt: string;
  readonly staleAfter: string;
}

function isFiniteNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

export function validateQuotaWindow(window: QuotaWindow): readonly string[] {
  const errors: string[] = [];

  if (window.limitId !== undefined && window.limitId.trim().length === 0) {
    errors.push("limitId must not be empty");
  }
  if (window.limitName !== undefined && window.limitName.trim().length === 0) {
    errors.push("limitName must not be empty");
  }
  if (
    window.usedPercent !== undefined &&
    (!isFiniteNonNegative(window.usedPercent) || window.usedPercent > 100)
  ) {
    errors.push("usedPercent must be finite and between 0 and 100");
  }
  if (
    window.remainingPercent !== undefined &&
    (!isFiniteNonNegative(window.remainingPercent) || window.remainingPercent > 100)
  ) {
    errors.push("remainingPercent must be finite and between 0 and 100");
  }
  if (window.durationSeconds !== undefined && !isFiniteNonNegative(window.durationSeconds)) {
    errors.push("durationSeconds must be finite and non-negative");
  }
  if (window.absolute !== undefined) {
    if (!isFiniteNonNegative(window.absolute.remaining)) {
      errors.push("absolute.remaining must be finite and non-negative");
    }
    if (window.absolute.capacity !== undefined && !isFiniteNonNegative(window.absolute.capacity)) {
      errors.push("absolute.capacity must be finite and non-negative");
    }
    if (
      window.absolute.capacity !== undefined &&
      isFiniteNonNegative(window.absolute.remaining) &&
      isFiniteNonNegative(window.absolute.capacity) &&
      window.absolute.remaining > window.absolute.capacity
    ) {
      errors.push("absolute.remaining must not exceed capacity");
    }
    if (window.absolute.unit.trim().length === 0) {
      errors.push("absolute.unit must not be empty");
    }
    if (window.absolute.comparabilityKey.trim().length === 0) {
      errors.push("absolute.comparabilityKey must not be empty");
    }
  }

  return errors;
}

export function validateQuotaResetCredits(resetCredits: QuotaResetCredits): readonly string[] {
  const errors: string[] = [];
  if (!Number.isSafeInteger(resetCredits.availableCount) || resetCredits.availableCount < 0) {
    errors.push("availableCount must be a non-negative integer");
  }
  if (resetCredits.credits !== undefined && resetCredits.credits.length > 256) {
    errors.push("credits must be a bounded array");
  }
  for (const credit of resetCredits.credits ?? []) {
    if (credit.id.trim().length === 0) errors.push("credit id must not be empty");
    if (credit.grantedAt.trim().length === 0 || !Number.isFinite(Date.parse(credit.grantedAt))) {
      errors.push("credit grantedAt must be a timestamp");
    }
    if (
      credit.expiresAt !== undefined &&
      (credit.expiresAt.trim().length === 0 || !Number.isFinite(Date.parse(credit.expiresAt)))
    ) {
      errors.push("credit expiresAt must be a timestamp");
    }
  }
  return errors;
}

function resetCreditExpiry(credit: QuotaResetCredit): number {
  if (credit.expiresAt === undefined) return Number.POSITIVE_INFINITY;
  const expiresAt = Date.parse(credit.expiresAt);
  return Number.isFinite(expiresAt) ? expiresAt : Number.POSITIVE_INFINITY;
}

/** Select the available reset that would be lost first, independent of upstream array order. */
export function selectNextQuotaResetCredit(
  resetCredits: QuotaResetCredits,
): QuotaResetCredit | undefined {
  return resetCredits.credits
    ?.filter((credit) => credit.status === "available")
    .toSorted((left, right) => {
      const expiryDifference = resetCreditExpiry(left) - resetCreditExpiry(right);
      if (Number.isFinite(expiryDifference) && expiryDifference !== 0) return expiryDifference;
      const grantDifference = Date.parse(left.grantedAt) - Date.parse(right.grantedAt);
      if (grantDifference !== 0) return grantDifference;
      return left.id.localeCompare(right.id, "en");
    })[0];
}

export function areAbsoluteQuotasComparable(left: QuotaWindow, right: QuotaWindow): boolean {
  return (
    left.absolute !== undefined &&
    right.absolute !== undefined &&
    left.confidence !== "unknown" &&
    right.confidence !== "unknown" &&
    left.absolute.unit === right.absolute.unit &&
    left.absolute.comparabilityKey === right.absolute.comparabilityKey
  );
}
