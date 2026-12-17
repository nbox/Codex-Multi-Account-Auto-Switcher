/**
 * Shared bounds for the two recovery implementations (HTTP and native
 * prewarm). Keeping these values in core prevents the transports and the
 * persistence layer from silently drifting apart.
 */
export const DEFAULT_MAX_RETRY_ATTEMPTS = 100;
// A twelve-hour profile at a 5s interval needs roughly 8,640 attempts.
// Keep a separate finite ceiling so a malformed preference cannot create an
// unbounded retry loop; the attempt limit is independent of the time budget.
export const MAX_RETRY_ATTEMPTS = 10_000;
export const DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT = 5;
export const MAX_RETRY_ATTEMPTS_PER_ACCOUNT = 10;
export const DEFAULT_RECOVERY_TIMEOUT_MS = 8 * 60 * 60_000;
export const MIN_RECOVERY_TIMEOUT_MS = 30_000;
export const MAX_RECOVERY_TIMEOUT_MS = 12 * 60 * 60_000;
export const DEFAULT_RETRY_INTERVAL_MS = 5_000;
export const MIN_RETRY_INTERVAL_MS = 1_000;
export const MAX_RETRY_INTERVAL_MS = 15_000;
export const DEFAULT_POOL_RETRY_INTERVAL_MS = 60_000;
export const MIN_POOL_RETRY_INTERVAL_MS = 20_000;
export const MAX_POOL_RETRY_INTERVAL_MS = 300_000;
// Short recovery windows use the lower bound; longer windows can honor a
// provider wait up to the parser-aligned bound, capped by the request deadline.
export const MAX_PROVIDER_RETRY_AFTER_MS = 60_000;
export const MAX_LONG_RECOVERY_RETRY_AFTER_MS = 24 * 60 * 60_000;

export function boundedRetrySetting(
  value: number | undefined,
  fallback: number,
  maximum: number,
): number {
  return Number.isSafeInteger(value) && value !== undefined
    ? Math.max(1, Math.min(maximum, value))
    : fallback;
}

export function boundedRecoveryTimeout(value: number | undefined): number {
  return Number.isSafeInteger(value) && value !== undefined
    ? Math.max(MIN_RECOVERY_TIMEOUT_MS, Math.min(MAX_RECOVERY_TIMEOUT_MS, value))
    : DEFAULT_RECOVERY_TIMEOUT_MS;
}

export function boundedRetryInterval(value: number | undefined): number {
  return Number.isSafeInteger(value) && value !== undefined
    ? Math.max(MIN_RETRY_INTERVAL_MS, Math.min(MAX_RETRY_INTERVAL_MS, value))
    : DEFAULT_RETRY_INTERVAL_MS;
}

export function boundedPoolRetryInterval(value: number | undefined): number {
  return Number.isSafeInteger(value) && value !== undefined
    ? Math.max(MIN_POOL_RETRY_INTERVAL_MS, Math.min(MAX_POOL_RETRY_INTERVAL_MS, value))
    : DEFAULT_POOL_RETRY_INTERVAL_MS;
}
