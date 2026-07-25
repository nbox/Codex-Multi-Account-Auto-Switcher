const REDACTED = "[REDACTED]";
const TRUNCATED = "[TRUNCATED]";
const MAX_STRING_LENGTH = 4_096;

export function redactText(input: string): string {
  const redacted = input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, `Bearer ${REDACTED}`)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\b/gu, REDACTED)
    .replace(
      /([?&](?:access_token|refresh_token|id_token|api_key|code|state)=)[^&#\s]+/giu,
      `$1${REDACTED}`,
    )
    .replace(
      /\b(access[_-]?token|refresh[_-]?token|id[_-]?token|bearer[_-]?token|router[_-]?token|experimental[_-]?bearer[_-]?token|(?:x[_-]?)?codex[_-]?switcher[_-]?client[_-]?token|api[_-]?key|client[_-]?secret|password|authorization)\b(\s*[:=]\s*["']?)[^"'\s&,}]+/giu,
      `$1$2${REDACTED}`,
    )
    .replace(
      /(["'](?:access[_-]?token|refresh[_-]?token|id[_-]?token|bearer[_-]?token|router[_-]?token|experimental[_-]?bearer[_-]?token|(?:x[_-]?)?codex[_-]?switcher[_-]?client[_-]?token|api[_-]?key|client[_-]?secret|password|authorization)["']\s*:\s*["'])[^"']+/giu,
      `$1${REDACTED}`,
    )
    .replace(
      /\b(?:sk[-_]|(?:access|refresh|id)[-_]?token[-_])[A-Za-z0-9._~+/=-]{8,}\b/giu,
      REDACTED,
    )
    .replace(
      /\b([A-Z0-9._%+-])([A-Z0-9._%+-]*)(@[A-Z0-9.-]+\.[A-Z]{2,})\b/giu,
      (_match, first: string, remaining: string, domain: string) =>
        `${remaining.length === 0 ? "" : first}***${domain}`,
    );
  return redacted.length <= MAX_STRING_LENGTH
    ? redacted
    : `${redacted.slice(0, MAX_STRING_LENGTH)}…${TRUNCATED}`;
}
