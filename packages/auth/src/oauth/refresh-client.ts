import { OAUTH_CLIENT_ID, OAUTH_TOKEN_URL } from "./oauth-constants.js";
import { parseOAuthTokenCredential, type OAuthTokenCredential } from "./token-exchange.js";
import {
  BoundedJsonResponseError,
  createOAuthRequestGuard,
  readOAuthErrorResponseDiagnostic,
  readBoundedOAuthJsonResponse,
  type OAuthErrorResponseDiagnostic,
} from "./bounded-json-response.js";

const MAX_REFRESH_TOKEN_LENGTH = 256 * 1024;

export type OAuthRefreshFailureKind =
  "ambiguous-outcome" | "invalid-grant" | "transient" | "protocol";

export class OAuthRefreshClientError extends Error {
  public constructor(
    public readonly kind: OAuthRefreshFailureKind,
    message: string,
    public readonly statusCode?: number,
    public readonly responseDiagnostic?: OAuthErrorResponseDiagnostic,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "OAuthRefreshClientError";
  }
}

export interface OAuthRefreshClientOptions {
  readonly fetch?: typeof fetch;
  readonly requestTimeoutMs?: number;
  readonly tokenUrl?: string;
}

export interface OAuthRefreshClient {
  refresh(refreshToken: string, signal?: AbortSignal): Promise<OAuthTokenCredential>;
}

function isValidRefreshToken(value: string): boolean {
  return value.length > 0 && value.length <= MAX_REFRESH_TOKEN_LENGTH;
}

function statusKind(status: number): OAuthRefreshFailureKind {
  if (status === 400 || status === 401 || status === 403) return "invalid-grant";
  return "transient";
}

/** Refreshes OAuth credentials without exposing provider response bodies. */
export function createOAuthRefreshClient(
  options: OAuthRefreshClientOptions = {},
): OAuthRefreshClient {
  return {
    async refresh(refreshToken, signal) {
      if (!isValidRefreshToken(refreshToken)) {
        throw new OAuthRefreshClientError("protocol", "Refresh token is invalid");
      }

      const requestGuard = createOAuthRequestGuard(signal, options.requestTimeoutMs);
      try {
        let response: Response;
        try {
          response = await (options.fetch ?? globalThis.fetch)(
            options.tokenUrl ?? OAUTH_TOKEN_URL,
            {
              body: new URLSearchParams({
                client_id: OAUTH_CLIENT_ID,
                grant_type: "refresh_token",
                refresh_token: refreshToken,
              }),
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              method: "POST",
              signal: requestGuard.signal,
            },
          );
        } catch (error) {
          if (signal?.aborted) throw error;
          throw new OAuthRefreshClientError(
            "ambiguous-outcome",
            "Token refresh request failed",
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
          throw new OAuthRefreshClientError(
            statusKind(response.status),
            statusKind(response.status) === "invalid-grant"
              ? "Refresh token was rejected"
              : "Token refresh service is temporarily unavailable",
            response.status,
            responseDiagnostic,
          );
        }

        let payload: unknown;
        try {
          payload = await readBoundedOAuthJsonResponse(response, requestGuard.signal);
        } catch (error) {
          if (signal?.aborted) throw error;
          if (error instanceof BoundedJsonResponseError && error.failure === "aborted") {
            throw new OAuthRefreshClientError(
              "ambiguous-outcome",
              "Token refresh request failed",
              undefined,
              undefined,
              { cause: error },
            );
          }
          throw new OAuthRefreshClientError(
            "ambiguous-outcome",
            "Token refresh response is invalid",
            undefined,
            undefined,
            { cause: error },
          );
        }
        const credential = parseOAuthTokenCredential(payload);
        if (credential === null) {
          throw new OAuthRefreshClientError(
            "ambiguous-outcome",
            "Token refresh response is invalid",
          );
        }
        return credential;
      } finally {
        requestGuard.dispose();
      }
    },
  };
}
