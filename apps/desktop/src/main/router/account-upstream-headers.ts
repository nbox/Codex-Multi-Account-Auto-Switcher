import type { AccountId } from "@codex-switcher/core";
import { isSafeUpstreamRequestHeader } from "@codex-switcher/router";

const RESPONSES_WEBSOCKET_BETA = "responses_websockets=2026-02-06";
const RESPONSES_HTTP_BETA = "responses=experimental";
const INCOMPATIBLE_WEBSOCKET_BETAS = new Set([RESPONSES_HTTP_BETA]);

export interface AccountUpstreamIdentity {
  readonly accountId: AccountId;
  readonly providerAccountId: string;
  readonly accessToken: string;
  readonly headers: Readonly<Record<string, string>>;
}

function accountScopedTurnMetadata(
  value: string | undefined,
  installationId: string,
): string | null {
  if (value === undefined || value.length === 0 || value.length > 8_192) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return JSON.stringify({
      ...(parsed as Record<string, unknown>),
      installation_id: installationId,
    });
  } catch {
    return null;
  }
}

function websocketBeta(value: string | null): string {
  const tokens = (value ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !INCOMPATIBLE_WEBSOCKET_BETAS.has(token.toLowerCase()));
  if (!tokens.some((token) => token.toLowerCase() === RESPONSES_WEBSOCKET_BETA)) {
    tokens.push(RESPONSES_WEBSOCKET_BETA);
  }
  return tokens.join(", ");
}

function httpBeta(value: string | null): string {
  const tokens = (value ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter(
      (token) =>
        token.length > 0 &&
        token.toLowerCase() !== RESPONSES_WEBSOCKET_BETA &&
        token.toLowerCase() !== RESPONSES_HTTP_BETA,
    );
  tokens.push(RESPONSES_HTTP_BETA);
  return tokens.join(", ");
}

/** Builds the final selected-account egress headers without retaining native credentials. */
export function buildAccountUpstreamHeaders(
  request: AccountUpstreamIdentity,
  transport: "http" | "http-json" | "websocket",
): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    const normalized = name.toLowerCase();
    if (
      isSafeUpstreamRequestHeader(normalized) &&
      value.length <= 8_192 &&
      !/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(value)
    ) {
      headers.set(normalized, value);
    }
  }
  const turnMetadata = accountScopedTurnMetadata(
    headers.get("x-codex-turn-metadata") ?? undefined,
    request.accountId,
  );
  if (turnMetadata === null) headers.delete("x-codex-turn-metadata");
  else headers.set("x-codex-turn-metadata", turnMetadata);
  headers.set("x-codex-installation-id", request.accountId);
  headers.set("authorization", `Bearer ${request.accessToken}`);
  headers.set("chatgpt-account-id", request.providerAccountId);
  if (!headers.has("originator")) headers.set("originator", "codex_cli_rs");

  if (transport === "http" || transport === "http-json") {
    headers.set("accept", request.headers["accept"] ?? "text/event-stream");
    headers.set("content-type", "application/json");
    if (transport === "http-json") {
      if (!request.headers["accept"]) headers.set("accept", "application/json");
    } else {
      headers.set("openai-beta", httpBeta(headers.get("openai-beta")));
    }
  } else {
    headers.delete("accept");
    headers.delete("content-type");
    headers.set("openai-beta", websocketBeta(headers.get("openai-beta")));
  }
  return headers;
}
