import {
  validateQuotaWindow,
  type AccountQuotaSnapshot,
  type AbsoluteQuota,
  type QuotaWindow,
} from "../domain/quota.js";
import { applySecondaryQuotaConstraint } from "./secondary-constraint.js";
import { effectiveQuotaRemainingPercent } from "./effective-remaining.js";

export type QuotaWindowPresentationState = "available" | "contradictory" | "exhausted" | "unknown";

export interface QuotaWindowPresentation {
  readonly index: number;
  readonly kind: QuotaWindow["kind"];
  readonly limitId: string | null;
  readonly limitName: string | null;
  readonly state: QuotaWindowPresentationState;
  readonly usedPercent: number | null;
  readonly remainingPercent: number | null;
  readonly absolute: AbsoluteQuota | null;
  readonly resetsAt: string | null;
  readonly durationSeconds: number | null;
  readonly confidence: QuotaWindow["confidence"];
  readonly source: QuotaWindow["source"];
}

export type QuotaCapacityAvailability = "available" | "contradictory" | "exhausted" | "unknown";

export type QuotaCapacityReason =
  "capacity-available" | "contradictory-window" | "incomplete-window-data" | "window-exhausted";

export interface QuotaCapacityPlan {
  readonly availability: QuotaCapacityAvailability;
  readonly reason: QuotaCapacityReason;
  readonly windows: readonly QuotaWindowPresentation[];
  readonly primaryWindowIndex: number | null;
  readonly constrainedByWindowIndex: number | null;
  readonly effectiveAbsolute: AbsoluteQuota | null;
  readonly effectiveRemainingPercent: number | null;
}

function isContradictory(window: QuotaWindow): boolean {
  if (validateQuotaWindow(window).length > 0) return true;
  return (
    window.usedPercent !== undefined &&
    window.remainingPercent !== undefined &&
    Math.abs(window.usedPercent + window.remainingPercent - 100) > 0.5
  );
}

export function presentQuotaWindow(window: QuotaWindow, index: number): QuotaWindowPresentation {
  let state: QuotaWindowPresentationState;
  if (isContradictory(window)) {
    state = "contradictory";
  } else if (
    window.confidence !== "unknown" &&
    (window.remainingPercent === 0 ||
      window.usedPercent === 100 ||
      window.absolute?.remaining === 0)
  ) {
    state = "exhausted";
  } else if (
    window.confidence !== "unknown" &&
    ((window.remainingPercent !== undefined && window.remainingPercent > 0) ||
      (window.usedPercent !== undefined && window.usedPercent < 100) ||
      (window.absolute !== undefined && window.absolute.remaining > 0))
  ) {
    state = "available";
  } else {
    state = "unknown";
  }
  return {
    index,
    kind: window.kind,
    limitId: window.limitId ?? null,
    limitName: window.limitName ?? null,
    state,
    usedPercent: window.usedPercent ?? null,
    remainingPercent: window.remainingPercent ?? null,
    absolute: window.absolute ?? null,
    resetsAt: window.resetsAt ?? null,
    durationSeconds: window.durationSeconds ?? null,
    confidence: window.confidence,
    source: window.source,
  };
}

function availabilityFor(windows: readonly QuotaWindowPresentation[]): {
  readonly availability: QuotaCapacityAvailability;
  readonly reason: QuotaCapacityReason;
} {
  if (windows.some((window) => window.state === "contradictory")) {
    return { availability: "contradictory", reason: "contradictory-window" };
  }
  if (windows.some((window) => window.state === "exhausted")) {
    return { availability: "exhausted", reason: "window-exhausted" };
  }
  if (windows.length === 0 || windows.some((window) => window.state === "unknown")) {
    return { availability: "unknown", reason: "incomplete-window-data" };
  }
  return { availability: "available", reason: "capacity-available" };
}

/** Produce one conservative plan while retaining every independent window for presentation. */
export function planQuotaCapacity(snapshot: AccountQuotaSnapshot): QuotaCapacityPlan {
  const windows = snapshot.windows.map((window, index) => presentQuotaWindow(window, index));
  const availability = availabilityFor(windows);
  if (snapshot.windows.length === 0) {
    return {
      ...availability,
      windows,
      primaryWindowIndex: null,
      constrainedByWindowIndex: null,
      effectiveAbsolute: null,
      effectiveRemainingPercent: null,
    };
  }
  const primaryWindowIndex = snapshot.windows.findIndex((window) => window.kind === "short");
  const resolvedPrimaryIndex = primaryWindowIndex < 0 ? 0 : primaryWindowIndex;
  const primary = snapshot.windows[resolvedPrimaryIndex];
  if (primary === undefined) {
    return {
      ...availability,
      windows,
      primaryWindowIndex: null,
      constrainedByWindowIndex: null,
      effectiveAbsolute: null,
      effectiveRemainingPercent: null,
    };
  }
  let effectiveAbsolute = primary.absolute ?? null;
  // Every window is an independent constraint.  The upstream Codex headers
  // commonly expose percentages without absolute capacities, so the
  // conservative effective value must include the most restrictive known
  // percentage before applying any absolute secondary constraint below.
  let effectiveRemainingPercent = effectiveQuotaRemainingPercent(snapshot.windows);
  // Keep the primary percentage separate for absolute-window scaling. The
  // conservative minimum above may come from a different percentage-only
  // window and must not be used to rescale an unrelated absolute metric.
  let primaryRemainingPercent = primary.remainingPercent ?? null;
  let constrainedByWindowIndex: number | null = null;
  for (const [index, candidate] of snapshot.windows.entries()) {
    if (index === resolvedPrimaryIndex) continue;
    const result = applySecondaryQuotaConstraint(
      effectiveAbsolute === null
        ? primary
        : {
            ...primary,
            absolute: effectiveAbsolute,
            ...(primaryRemainingPercent === null
              ? {}
              : { remainingPercent: primaryRemainingPercent }),
          },
      candidate,
    );
    if (!result.applied || result.effective === null) continue;
    effectiveAbsolute = result.effective;
    const constrainedPercent = result.effectiveRemainingPercent;
    if (constrainedPercent !== undefined) {
      primaryRemainingPercent = constrainedPercent;
      effectiveRemainingPercent =
        effectiveRemainingPercent === null
          ? constrainedPercent
          : Math.min(effectiveRemainingPercent, constrainedPercent);
    }
    constrainedByWindowIndex = index;
  }
  return {
    ...availability,
    windows,
    primaryWindowIndex: resolvedPrimaryIndex,
    constrainedByWindowIndex,
    effectiveAbsolute,
    effectiveRemainingPercent,
  };
}
