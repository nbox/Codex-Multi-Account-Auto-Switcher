const SESSION_HEADERS = [
  "x-codex-parent-thread-id",
  "thread-id",
  // Legacy clients without prompt/thread metadata retain their affinity.
  "x-codex-session-id",
  "session-id",
  "session_id",
  "x-codex-conversation-id",
] as const;

function boundedKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim();
  return key.length > 0 && key.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(key)
    ? key
    : undefined;
}

/** Local affinity only; never an upstream continuation token. */
export function deriveSessionKey(
  promptCacheKey: unknown,
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
): string | undefined {
  const prompt = boundedKey(promptCacheKey);
  if (prompt !== undefined) return prompt;
  for (const expected of SESSION_HEADERS) {
    const value = boundedKey(
      Object.entries(headers).find(([key]) => key.toLowerCase() === expected)?.[1],
    );
    if (value !== undefined) return value;
  }
  return undefined;
}
