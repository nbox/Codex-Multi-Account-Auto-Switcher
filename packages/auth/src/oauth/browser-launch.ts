import {
  OAUTH_AUTHORIZE_URL,
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPE,
} from "./oauth-constants.js";
import type { OAuthFlowId, OAuthFlowRegistry, OAuthFlowStart } from "./oauth-flow-registry.js";

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const AUTHORIZATION_QUERY_KEYS = new Set([
  "client_id",
  "code_challenge",
  "code_challenge_method",
  "codex_cli_simplified_flow",
  "id_token_add_organizations",
  "originator",
  "prompt",
  "redirect_uri",
  "response_type",
  "scope",
  "state",
]);

export interface OAuthBrowserPort {
  open(url: string): Promise<void>;
}

export type OAuthBrowserLaunchOutcome =
  | { readonly type: "browser-opened"; readonly flowId: OAuthFlowId }
  | { readonly type: "manual-required"; readonly flowId: OAuthFlowId };

export class OAuthBrowserLaunchError extends Error {
  public constructor(message = "OAuth browser launch failed") {
    super(message);
    this.name = "OAuthBrowserLaunchError";
  }
}

function hasExactlyOne(url: URL, key: string, expected: string): boolean {
  const values = url.searchParams.getAll(key);
  return values.length === 1 && values[0] === expected;
}

export function validateOAuthAuthorizationUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (
    url.protocol !== "https:" ||
    url.origin + url.pathname !== OAUTH_AUTHORIZE_URL ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0
  ) {
    return false;
  }
  for (const key of url.searchParams.keys()) {
    if (!AUTHORIZATION_QUERY_KEYS.has(key)) return false;
  }
  if (
    !hasExactlyOne(url, "client_id", OAUTH_CLIENT_ID) ||
    !hasExactlyOne(url, "redirect_uri", OAUTH_REDIRECT_URI) ||
    !hasExactlyOne(url, "response_type", "code") ||
    !hasExactlyOne(url, "scope", OAUTH_SCOPE) ||
    !hasExactlyOne(url, "code_challenge_method", "S256") ||
    !hasExactlyOne(url, "id_token_add_organizations", "true") ||
    !hasExactlyOne(url, "codex_cli_simplified_flow", "true") ||
    !hasExactlyOne(url, "originator", "codex_cli_rs")
  ) {
    return false;
  }
  const challenge = url.searchParams.getAll("code_challenge");
  const state = url.searchParams.getAll("state");
  if (
    challenge.length !== 1 ||
    state.length !== 1 ||
    !BASE64URL_PATTERN.test(challenge[0] ?? "") ||
    !BASE64URL_PATTERN.test(state[0] ?? "")
  ) {
    return false;
  }
  const prompts = url.searchParams.getAll("prompt");
  return prompts.length === 0 || (prompts.length === 1 && prompts[0] === "login");
}

export async function openOAuthAuthorizationUrl(
  browser: OAuthBrowserPort,
  rawUrl: string,
): Promise<void> {
  if (!validateOAuthAuthorizationUrl(rawUrl)) {
    throw new OAuthBrowserLaunchError("OAuth authorization URL is not trusted");
  }
  try {
    await browser.open(rawUrl);
  } catch {
    throw new OAuthBrowserLaunchError();
  }
}

export async function launchOAuthFlowInBrowser(
  registry: OAuthFlowRegistry,
  flow: OAuthFlowStart,
  browser: OAuthBrowserPort,
): Promise<OAuthBrowserLaunchOutcome> {
  try {
    await openOAuthAuthorizationUrl(browser, flow.authorizationUrl);
    registry.markBrowserOpened(flow.flowId);
    return { type: "browser-opened", flowId: flow.flowId };
  } catch (error) {
    if (!(error instanceof OAuthBrowserLaunchError)) throw error;
    // The flow remains listening. A caller may show an explicit manual
    // continuation affordance; callback parsing still validates state/path.
    return { type: "manual-required", flowId: flow.flowId };
  }
}
