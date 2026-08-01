import { OAUTH_CLIENT_ID, OAUTH_REDIRECT_URI, OAUTH_TOKEN_URL } from "./oauth-constants.js";
import { OAuthProtocolError } from "./oauth-errors.js";
import {
  BoundedJsonResponseError,
  createOAuthRequestGuard,
  readOAuthErrorResponseDiagnostic,
  readBoundedOAuthJsonResponse,
} from "./bounded-json-response.js";

const MAX_SECRET_LENGTH = 256 * 1024;
const MAX_EXPIRES_IN_SECONDS = 365 * 24 * 60 * 60;
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

export interface OAuthTokenCredential {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
  readonly idToken?: string;
  readonly refreshToken: string;
}

export interface ExchangeAuthorizationCodeOptions {
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly fetch?: typeof fetch;
  readonly requestTimeoutMs?: number;
  readonly redirectUri?: string;
  readonly signal?: AbortSignal;
}

function secret(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_SECRET_LENGTH
    ? value
    : null;
}

export function parseOAuthTokenCredential(value: unknown): OAuthTokenCredential | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const accessToken = secret(record["access_token"]);
  const refreshToken = secret(record["refresh_token"]);
  const idTokenValue = record["id_token"];
  const expiresIn = record["expires_in"];
  if (
    accessToken === null ||
    refreshToken === null ||
    !Number.isInteger(expiresIn) ||
    (expiresIn as number) <= 0 ||
    (expiresIn as number) > MAX_EXPIRES_IN_SECONDS
  ) {
    return null;
  }
  if (idTokenValue === undefined) {
    return { accessToken, expiresInSeconds: expiresIn as number, refreshToken };
  }
  const idToken = secret(idTokenValue);
  if (idToken === null) return null;
  return { accessToken, expiresInSeconds: expiresIn as number, idToken, refreshToken };
}

export async function exchangeAuthorizationCode(
  options: ExchangeAuthorizationCodeOptions,
): Promise<OAuthTokenCredential> {
  if (
    options.authorizationCode.length === 0 ||
    options.authorizationCode.length > MAX_SECRET_LENGTH
  ) {
    throw new OAuthProtocolError("INVALID_AUTHORIZATION_CODE", "Authorization code is invalid");
  }
  if (!PKCE_VERIFIER_PATTERN.test(options.codeVerifier)) {
    throw new OAuthProtocolError("INVALID_PKCE_VERIFIER", "PKCE verifier is invalid");
  }

  const requestGuard = createOAuthRequestGuard(options.signal, options.requestTimeoutMs);
  try {
    let response: Response;
    try {
      const request: RequestInit = {
        body: new URLSearchParams({
          client_id: OAUTH_CLIENT_ID,
          code: options.authorizationCode,
          code_verifier: options.codeVerifier,
          grant_type: "authorization_code",
          redirect_uri: options.redirectUri ?? OAUTH_REDIRECT_URI,
        }),
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        method: "POST",
        signal: requestGuard.signal,
      };
      response = await (options.fetch ?? globalThis.fetch)(OAUTH_TOKEN_URL, request);
    } catch (error) {
      throw new OAuthProtocolError(
        "TOKEN_NETWORK_ERROR",
        "Token exchange request failed",
        undefined,
        undefined,
        { cause: error },
      );
    }

    if (!response.ok) {
      const responseDiagnostic = await readOAuthErrorResponseDiagnostic(
        response,
        requestGuard.signal,
      );
      throw new OAuthProtocolError(
        "TOKEN_HTTP_ERROR",
        "Token endpoint rejected the authorization code",
        response.status,
        responseDiagnostic,
      );
    }

    let payload: unknown;
    try {
      payload = await readBoundedOAuthJsonResponse(response, requestGuard.signal);
    } catch (error) {
      if (error instanceof BoundedJsonResponseError && error.failure === "aborted") {
        throw new OAuthProtocolError(
          "TOKEN_NETWORK_ERROR",
          "Token exchange request failed",
          undefined,
          undefined,
          { cause: error },
        );
      }
      throw new OAuthProtocolError(
        "INVALID_TOKEN_RESPONSE",
        "Token response is invalid",
        undefined,
        undefined,
        { cause: error },
      );
    }
    const credential = parseOAuthTokenCredential(payload);
    if (credential === null) {
      throw new OAuthProtocolError("INVALID_TOKEN_RESPONSE", "Token response is invalid");
    }
    return credential;
  } finally {
    requestGuard.dispose();
  }
}
