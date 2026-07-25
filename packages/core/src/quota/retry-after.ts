/** Minimal header reader used by quota parsers so the domain stays runtime-neutral. */
export interface HeaderReader {
  get(name: string): string | null;
  keys?: () => Iterable<string>;
}

const MAX_DELAY_MS = 31 * 24 * 60 * 60 * 1_000;

function positiveDelay(value: number): number | null {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_DELAY_MS ? value : null;
}

function parseStrictNumber(value: string | null): number | null {
  if (value === null || !/^\d+$/u.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function parseEpochMs(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return value < 10_000_000_000 ? value * 1_000 : value;
  }
  if (typeof value !== "string" || !/^\d+$/u.test(value.trim())) return null;
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed < 10_000_000_000 ? parsed * 1_000 : parsed;
}

function delayUntil(resetAtMs: number | null, nowMs: number): number | null {
  if (resetAtMs === null || !Number.isSafeInteger(nowMs)) return null;
  return positiveDelay(resetAtMs - nowMs);
}

/** Parse Retry-After forms without accepting partial, negative, stale, or unbounded values. */
export function parseRetryAfterHeaderMs(headers: HeaderReader, nowMs: number): number | null {
  const milliseconds = parseStrictNumber(headers.get("retry-after-ms"));
  const directMilliseconds = milliseconds === null ? null : positiveDelay(milliseconds);
  if (directMilliseconds !== null) return directMilliseconds;

  const retryAfter = headers.get("retry-after");
  const seconds = parseStrictNumber(retryAfter);
  if (seconds !== null) {
    const delay = seconds * 1_000;
    return positiveDelay(delay);
  }
  if (retryAfter === null) return null;
  const dateMs = Date.parse(retryAfter.trim());
  return Number.isFinite(dateMs) ? delayUntil(dateMs, nowMs) : null;
}

/** Parse bounded JSON retry/reset fields; unknown shapes stay unknown instead of becoming zero. */
export function parseRetryAfterBodyMs(bodyText: string, nowMs: number): number | null {
  if (bodyText.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const error = (parsed as Record<string, unknown>)["error"];
  if (typeof error !== "object" || error === null || Array.isArray(error)) return null;
  const fields = error as Record<string, unknown>;
  const milliseconds = parseJsonNumber(fields["retry_after_ms"]);
  if (milliseconds !== null) return positiveDelay(milliseconds);
  const seconds = parseJsonNumber(fields["retry_after"]);
  if (seconds !== null) return positiveDelay(seconds * 1_000);
  const resetAt = parseEpochMs(fields["resets_at"] ?? fields["reset_at"]);
  return delayUntil(resetAt, nowMs);
}

function parseJsonNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/u.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
