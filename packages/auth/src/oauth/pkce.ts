import { createHash, randomBytes } from "node:crypto";

import {
  OAUTH_AUTHORIZE_URL,
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPE,
} from "./oauth-constants.js";
import { OAuthProtocolError } from "./oauth-errors.js";

const RANDOM_BYTES = 32;

export interface OAuthRandomSource {
  bytes(size: number): Uint8Array;
}

export interface OAuthAuthorizationRequest {
  readonly authorizationUrl: string;
  readonly codeChallenge: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly state: string;
}

export interface CreateOAuthAuthorizationRequestOptions {
  readonly forceNewLogin?: boolean;
  readonly random?: OAuthRandomSource;
}

const systemRandom: OAuthRandomSource = {
  bytes(size) {
    return randomBytes(size);
  },
};

function randomBase64Url(random: OAuthRandomSource): string {
  const bytes = Buffer.from(random.bytes(RANDOM_BYTES));
  if (bytes.length !== RANDOM_BYTES) {
    bytes.fill(0);
    throw new OAuthProtocolError(
      "INVALID_RANDOM_OUTPUT",
      `Random source must return exactly ${RANDOM_BYTES} bytes`,
    );
  }
  try {
    return bytes.toString("base64url");
  } finally {
    bytes.fill(0);
  }
}

function createCodeChallenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

export function createOAuthAuthorizationRequest(
  options: CreateOAuthAuthorizationRequestOptions = {},
): OAuthAuthorizationRequest {
  const random = options.random ?? systemRandom;
  const codeVerifier = randomBase64Url(random);
  const state = randomBase64Url(random);
  const codeChallenge = createCodeChallenge(codeVerifier);

  const url = new URL(OAUTH_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", OAUTH_CLIENT_ID);
  url.searchParams.set("redirect_uri", OAUTH_REDIRECT_URI);
  url.searchParams.set("scope", OAUTH_SCOPE);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("id_token_add_organizations", "true");
  url.searchParams.set("codex_cli_simplified_flow", "true");
  url.searchParams.set("originator", "codex_cli_rs");
  if (options.forceNewLogin === true) url.searchParams.set("prompt", "login");

  return Object.freeze({
    authorizationUrl: url.toString(),
    codeChallenge,
    codeVerifier,
    redirectUri: OAUTH_REDIRECT_URI,
    state,
  });
}
