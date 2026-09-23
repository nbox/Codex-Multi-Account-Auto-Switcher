const SAFE_RESPONSE_HEADERS = new Set([
  "cache-control",
  "content-type",
  "retry-after",
  "x-codex-imagegen-request-id",
  "x-request-id",
  // Required by Codex for continuation state.  This value is opaque turn
  // metadata; credentials and arbitrary upstream headers remain filtered.
  "x-codex-turn-state",
]);

const CODEX_QUOTA_HEADER =
  /^x-codex-(?:(?:primary|secondary|additional)-(?:used-percent|window-minutes|reset-at|reset-after-seconds|remaining|limit|unit|comparability-key)|plan-type|active-limit|credits-has-credits|credits-unlimited|credits-balance)$/u;

/**
 * Accepts only response metadata required by the Codex transport and quota protocol.
 * Arbitrary upstream headers remain private to the main process.
 */
export function isSafeUpstreamResponseHeader(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return SAFE_RESPONSE_HEADERS.has(normalized) || CODEX_QUOTA_HEADER.test(normalized);
}
