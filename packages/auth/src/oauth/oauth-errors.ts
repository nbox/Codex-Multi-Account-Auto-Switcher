import type { OAuthErrorResponseDiagnostic } from "./bounded-json-response.js";

export type OAuthProtocolErrorCode =
  | "CALLBACK_BIND_FAILED"
  | "CALLBACK_CANCELLED"
  | "CALLBACK_PORT_IN_USE"
  | "INVALID_AUTHORIZATION_CODE"
  | "INVALID_PKCE_VERIFIER"
  | "INVALID_RANDOM_OUTPUT"
  | "INVALID_TOKEN_RESPONSE"
  | "TOKEN_HTTP_ERROR"
  | "TOKEN_NETWORK_ERROR";

export class OAuthProtocolError extends Error {
  public constructor(
    public readonly code: OAuthProtocolErrorCode,
    message: string,
    public readonly statusCode?: number,
    public readonly responseDiagnostic?: OAuthErrorResponseDiagnostic,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "OAuthProtocolError";
  }
}
