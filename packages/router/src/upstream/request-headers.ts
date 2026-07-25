const SAFE_UPSTREAM_REQUEST_HEADERS = new Set([
  "accept",
  "content-type",
  "openai-beta",
  "originator",
  "request-id",
  "session-id",
  "session_id",
  "thread-id",
  "user-agent",
  "version",
  "x-codex-beta-features",
  "x-codex-conversation-id",
  "x-codex-installation-id",
  "x-codex-parent-thread-id",
  "x-codex-session-id",
  "x-codex-turn-metadata",
  "x-codex-turn-state",
  "x-codex-window-id",
  "x-openai-client-arch",
  "x-openai-client-id",
  "x-openai-client-os",
  "x-openai-client-user-agent",
  "x-openai-client-version",
  "x-openai-internal-codex-responses-lite",
  "x-openai-subagent",
  "x-request-id",
]);

/** Exact request-header boundary for the selected-account subscription upstream. */
export function isSafeUpstreamRequestHeader(name: string): boolean {
  return SAFE_UPSTREAM_REQUEST_HEADERS.has(name.toLowerCase());
}
