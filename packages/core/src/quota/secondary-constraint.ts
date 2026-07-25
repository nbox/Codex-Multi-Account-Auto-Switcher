import {
  areAbsoluteQuotasComparable,
  validateQuotaWindow,
  type AbsoluteQuota,
  type QuotaWindow,
} from "../domain/quota.js";

export type SecondaryConstraintReason =
  "applied" | "missing-absolute" | "not-comparable" | "not-lower";

export interface SecondaryConstraintResult {
  readonly applied: boolean;
  readonly effective: AbsoluteQuota | null;
  readonly effectiveRemainingPercent?: number;
  readonly reason: SecondaryConstraintReason;
}

/** Constrain one absolute window only when a second window has comparable evidence. */
export function applySecondaryQuotaConstraint(
  primary: QuotaWindow,
  secondary: QuotaWindow,
): SecondaryConstraintResult {
  if (primary.absolute === undefined) {
    return { applied: false, effective: null, reason: "missing-absolute" };
  }
  if (
    validateQuotaWindow(primary).length > 0 ||
    validateQuotaWindow(secondary).length > 0 ||
    !areAbsoluteQuotasComparable(primary, secondary)
  ) {
    return { applied: false, effective: primary.absolute, reason: "not-comparable" };
  }
  const secondaryAbsolute = secondary.absolute;
  if (
    secondaryAbsolute === undefined ||
    secondaryAbsolute.remaining >= primary.absolute.remaining
  ) {
    return { applied: false, effective: primary.absolute, reason: "not-lower" };
  }
  const effectiveRemainingPercent =
    primary.remainingPercent === undefined
      ? undefined
      : primary.absolute.remaining === 0
        ? 0
        : Math.max(
            0,
            Math.min(
              100,
              primary.remainingPercent * (secondaryAbsolute.remaining / primary.absolute.remaining),
            ),
          );
  return {
    applied: true,
    effective: {
      ...primary.absolute,
      remaining: secondaryAbsolute.remaining,
    },
    ...(effectiveRemainingPercent === undefined ? {} : { effectiveRemainingPercent }),
    reason: "applied",
  };
}
