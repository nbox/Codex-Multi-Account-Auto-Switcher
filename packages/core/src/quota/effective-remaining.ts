export interface QuotaRemainingWindow {
  readonly remainingPercent?: number | null;
}

/**
 * Returns the most restrictive known percentage across independent quota
 * windows. Unknown or invalid values are ignored instead of being presented as
 * available capacity.
 */
export function effectiveQuotaRemainingPercent(
  windows: readonly QuotaRemainingWindow[] | null | undefined,
): number | null {
  if (windows === null || windows === undefined) return null;
  let remaining: number | null = null;
  for (const window of windows) {
    const value = window.remainingPercent;
    if (value === null || value === undefined || !Number.isFinite(value)) continue;
    if (value < 0 || value > 100) continue;
    remaining = remaining === null ? value : Math.min(remaining, value);
  }
  return remaining;
}
