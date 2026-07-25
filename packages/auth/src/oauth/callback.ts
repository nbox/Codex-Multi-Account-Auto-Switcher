import { createHash, timingSafeEqual } from "node:crypto";

import { MANAGED_OAUTH_CALLBACK } from "./oauth-constants.js";

const MAX_CALLBACK_TARGET_LENGTH = 8 * 1024;
const MAX_AUTHORIZATION_CODE_LENGTH = 8 * 1024;
const PROVIDER_ERROR_PATTERN = /^[a-z0-9_.-]{1,64}$/i;

export type OAuthCallbackFailureCode =
  | "ambiguous-response"
  | "duplicate-code"
  | "duplicate-state"
  | "invalid-code"
  | "listener-cancelled"
  | "listener-closed"
  | "listener-error"
  | "malformed-request"
  | "missing-code"
  | "missing-state"
  | "provider-error"
  | "state-mismatch"
  | "timed-out"
  | "unexpected-origin";

export type OAuthCallbackResult =
  | { readonly type: "authorization-code"; readonly authorizationCode: string }
  | {
      readonly type: "failure";
      readonly code: OAuthCallbackFailureCode;
      readonly providerError?: string;
    };

export interface ParseOAuthCallbackOptions {
  readonly expectedState: string;
  readonly requestTarget: string;
  readonly expectedOrigin?: string;
  readonly expectedPath?: string;
}

function statesEqual(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left, "utf8").digest();
  const rightHash = createHash("sha256").update(right, "utf8").digest();
  try {
    return timingSafeEqual(leftHash, rightHash);
  } finally {
    leftHash.fill(0);
    rightHash.fill(0);
  }
}

function failure(code: OAuthCallbackFailureCode, providerError?: string): OAuthCallbackResult {
  return providerError === undefined
    ? { type: "failure", code }
    : { type: "failure", code, providerError };
}

export function parseOAuthCallback(options: ParseOAuthCallbackOptions): OAuthCallbackResult {
  if (
    options.requestTarget.length === 0 ||
    options.requestTarget.length > MAX_CALLBACK_TARGET_LENGTH
  ) {
    return failure("malformed-request");
  }

  const expectedOrigin = options.expectedOrigin ?? MANAGED_OAUTH_CALLBACK.redirectOrigin;
  const expectedPath = options.expectedPath ?? MANAGED_OAUTH_CALLBACK.path;
  let callbackUrl: URL;
  try {
    callbackUrl = new URL(options.requestTarget, expectedOrigin);
  } catch {
    return failure("malformed-request");
  }

  if (callbackUrl.username.length > 0 || callbackUrl.password.length > 0) {
    return failure("unexpected-origin");
  }
  if (callbackUrl.origin !== expectedOrigin) return failure("unexpected-origin");
  if (callbackUrl.pathname !== expectedPath || callbackUrl.hash.length > 0) {
    return failure("malformed-request");
  }

  const states = callbackUrl.searchParams.getAll("state");
  if (states.length === 0 || states[0]?.length === 0) return failure("missing-state");
  if (states.length !== 1) return failure("duplicate-state");
  if (!statesEqual(states[0] ?? "", options.expectedState)) return failure("state-mismatch");

  const codes = callbackUrl.searchParams.getAll("code");
  const providerErrors = callbackUrl.searchParams.getAll("error");
  if (codes.length > 0 && providerErrors.length > 0) return failure("ambiguous-response");
  if (providerErrors.length > 0) {
    if (providerErrors.length !== 1) return failure("ambiguous-response");
    const rawProviderError = providerErrors[0] ?? "";
    const providerError = PROVIDER_ERROR_PATTERN.test(rawProviderError)
      ? rawProviderError
      : "provider-error";
    return failure("provider-error", providerError);
  }
  if (codes.length === 0 || codes[0]?.length === 0) return failure("missing-code");
  if (codes.length !== 1) return failure("duplicate-code");

  const authorizationCode = codes[0] ?? "";
  if (
    authorizationCode.trim() !== authorizationCode ||
    authorizationCode.length > MAX_AUTHORIZATION_CODE_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(authorizationCode)
  ) {
    return failure("invalid-code");
  }
  return { type: "authorization-code", authorizationCode };
}
