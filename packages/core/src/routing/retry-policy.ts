/**
 * Shared bounds for the two recovery implementations (HTTP and native
 * prewarm). Keeping these values in core prevents the transports and the
 * persistence layer from silently drifting apart.
 */
export const DEFAULT_MAX_RETRY_ATTEMPTS = 100;
export const MAX_RETRY_ATTEMPTS = 200;
export const DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT = 5;
export const MAX_RETRY_ATTEMPTS_PER_ACCOUNT = 10;
export const DEFAULT_RECOVERY_TIMEOUT_MS = 10 * 60_000;
export const MIN_RECOVERY_TIMEOUT_MS = 30_000;
export const MAX_RECOVERY_TIMEOUT_MS = 30 * 60_000;
export const DEFAULT_RETRY_INTERVAL_MS = 5_000;
export const MIN_RETRY_INTERVAL_MS = 1_000;
export const MAX_RETRY_INTERVAL_MS = 15_000;
export const MAX_PROVIDER_RETRY_AFTER_MS = 60_000;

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
