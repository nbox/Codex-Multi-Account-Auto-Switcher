import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { parseOAuthCallback } from "./callback.js";
import {
  OAUTH_AUTHORIZE_URL,
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPE,
  OAUTH_TOKEN_URL,
} from "./oauth-constants.js";
import type { OAuthProtocolError } from "./oauth-errors.js";
import {
  canTransitionOAuthFlow,
  OAuthFlowTransitionError,
  transitionOAuthFlow,
  type OAuthFlowState,
} from "./oauth-flow-state.js";
import { createOAuthAuthorizationRequest, type OAuthRandomSource } from "./pkce.js";
import { exchangeAuthorizationCode } from "./token-exchange.js";

function sequencedRandom(...values: Uint8Array[]): OAuthRandomSource {
  let index = 0;
  return {
    bytes(size) {
      const value = values[index];
      index += 1;
      if (value === undefined) throw new Error("Test random source exhausted");
      expect(size).toBe(32);
      return value;
    },
  };
}

describe("OAuth PKCE authorization request", () => {
  it("uses independent cryptographic inputs and the reference-verified request contract", () => {
    const verifierBytes = Uint8Array.from({ length: 32 }, (_value, index) => index);
    const stateBytes = Uint8Array.from({ length: 32 }, (_value, index) => 255 - index);
    const request = createOAuthAuthorizationRequest({
      forceNewLogin: true,
      random: sequencedRandom(verifierBytes, stateBytes),
    });

    const expectedVerifier = Buffer.from(verifierBytes).toString("base64url");
    const expectedState = Buffer.from(stateBytes).toString("base64url");
    const expectedChallenge = createHash("sha256")
      .update(expectedVerifier, "ascii")
      .digest("base64url");
    expect(request).toMatchObject({
      codeChallenge: expectedChallenge,
      codeVerifier: expectedVerifier,
      redirectUri: OAUTH_REDIRECT_URI,
      state: expectedState,
    });
    expect(request.codeVerifier).toHaveLength(43);
    expect(request.state).toHaveLength(43);
    expect(request.state).not.toBe(request.codeVerifier);

    const authorizationUrl = new URL(request.authorizationUrl);
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe(OAUTH_AUTHORIZE_URL);
    expect(Object.fromEntries(authorizationUrl.searchParams)).toEqual({
      client_id: OAUTH_CLIENT_ID,
      code_challenge: expectedChallenge,
      code_challenge_method: "S256",
      codex_cli_simplified_flow: "true",
      id_token_add_organizations: "true",
      originator: "codex_cli_rs",
      prompt: "login",
      redirect_uri: OAUTH_REDIRECT_URI,
      response_type: "code",
      scope: OAUTH_SCOPE,
      state: expectedState,
    });
  });

  it("rejects a random source that returns the wrong byte count", () => {
    expect(() =>
      createOAuthAuthorizationRequest({
        random: { bytes: () => new Uint8Array(31) },
      }),
    ).toThrowError(
      expect.objectContaining<Partial<OAuthProtocolError>>({ code: "INVALID_RANDOM_OUTPUT" }),
    );
  });

  it("generates different verifier and state values for separate flows", () => {
    const first = createOAuthAuthorizationRequest();
    const second = createOAuthAuthorizationRequest();
    expect(first.codeVerifier).not.toBe(second.codeVerifier);
    expect(first.state).not.toBe(second.state);
    expect(first.authorizationUrl).not.toBe(second.authorizationUrl);
  });
});

describe("OAuth flow state foundation", () => {
  it("advances the declared successful sequence exactly once", () => {
    const sequence = [
      "listening",
      "browser-opened",
      "callback-received",
      "exchanging",
      "completed",
    ] as const;
    let state: OAuthFlowState = "created";
    for (const next of sequence) state = transitionOAuthFlow(state, next);
    expect(state).toBe("completed");
    expect(canTransitionOAuthFlow(state, "failed")).toBe(false);
  });

  it("permits manual callback continuation but rejects skipped exchange and terminal reuse", () => {
    expect(transitionOAuthFlow("listening", "callback-received")).toBe("callback-received");
    expect(() => transitionOAuthFlow("created", "completed")).toThrowError(
      OAuthFlowTransitionError,
    );
    expect(() => transitionOAuthFlow("failed", "listening")).toThrowError(OAuthFlowTransitionError);
  });
});

describe("OAuth callback validation", () => {
  const expectedState = "expected-state-value";
  const callbackBase = "http://localhost:1455/auth/callback";

  it("accepts exactly one code and matching state on the managed origin and path", () => {
    expect(
      parseOAuthCallback({
        expectedState,
        requestTarget: `${callbackBase}?code=authorization-code&state=${expectedState}`,
      }),
    ).toEqual({ type: "authorization-code", authorizationCode: "authorization-code" });
  });

  it.each([
    ["missing state", `${callbackBase}?code=code`, "missing-state"],
    [
      "duplicate state",
      `${callbackBase}?code=code&state=${expectedState}&state=${expectedState}`,
      "duplicate-state",
    ],
    ["mismatched state", `${callbackBase}?code=code&state=wrong`, "state-mismatch"],
    ["missing code", `${callbackBase}?state=${expectedState}`, "missing-code"],
    [
      "duplicate code",
      `${callbackBase}?code=one&code=two&state=${expectedState}`,
      "duplicate-code",
    ],
    [
      "code and provider error",
      `${callbackBase}?code=one&error=access_denied&state=${expectedState}`,
      "ambiguous-response",
    ],
    [
      "wrong origin",
      `http://127.0.0.1:1455/auth/callback?code=one&state=${expectedState}`,
      "unexpected-origin",
    ],
    [
      "wrong path",
      `http://localhost:1455/other?code=one&state=${expectedState}`,
      "malformed-request",
    ],
    ["fragment", `${callbackBase}?code=one&state=${expectedState}#unexpected`, "malformed-request"],
  ])("rejects %s with a typed secret-free result", (_label, requestTarget, code) => {
    const result = parseOAuthCallback({ expectedState, requestTarget });
    expect(result).toEqual({ type: "failure", code });
    expect(JSON.stringify(result)).not.toContain("authorization-code");
    expect(JSON.stringify(result)).not.toContain(expectedState);
  });

  it("returns only a bounded provider reason and never the provider description", () => {
    const result = parseOAuthCallback({
      expectedState,
      requestTarget: `${callbackBase}?error=access_denied&error_description=secret-provider-detail&state=${expectedState}`,
    });
    expect(result).toEqual({
      type: "failure",
      code: "provider-error",
      providerError: "access_denied",
    });
    expect(JSON.stringify(result)).not.toContain("secret-provider-detail");
  });
});

describe("OAuth authorization-code exchange", () => {
  const verifier = "v".repeat(43);

  it("uses the verified form contract and validates the credential response", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fakeFetch: typeof fetch = (input, init) => {
      capturedUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      capturedInit = init;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: "fixture-access-token",
            expires_in: 3_600,
            id_token: "fixture-id-token",
            refresh_token: "fixture-refresh-token",
          }),
          { status: 200 },
        ),
      );
    };

    await expect(
      exchangeAuthorizationCode({
        authorizationCode: "fixture-authorization-code",
        codeVerifier: verifier,
        fetch: fakeFetch,
      }),
    ).resolves.toEqual({
      accessToken: "fixture-access-token",
      expiresInSeconds: 3_600,
      idToken: "fixture-id-token",
      refreshToken: "fixture-refresh-token",
    });
    expect(capturedUrl).toBe(OAUTH_TOKEN_URL);
    expect(capturedInit?.method).toBe("POST");
    expect(capturedInit?.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
    });
    const body = capturedInit?.body;
    expect(body).toBeInstanceOf(URLSearchParams);
    expect(Object.fromEntries((body as URLSearchParams).entries())).toEqual({
      client_id: OAUTH_CLIENT_ID,
      code: "fixture-authorization-code",
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: OAUTH_REDIRECT_URI,
    });
  });

  it("retains a bounded provider error body without exposing it through the error message", async () => {
    const providerSecret = "fixture-provider-body-secret";
    const fakeFetch: typeof fetch = () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: "invalid_grant", access_token: providerSecret }), {
          status: 400,
        }),
      );

    let error: unknown;
    try {
      await exchangeAuthorizationCode({
        authorizationCode: "fixture-authorization-code",
        codeVerifier: verifier,
        fetch: fakeFetch,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      code: "TOKEN_HTTP_ERROR",
      statusCode: 400,
      responseDiagnostic: {
        responseBody: { error: "invalid_grant", access_token: providerSecret },
      },
    });
    expect(String(error)).not.toContain(providerSecret);
    expect(String(error)).not.toContain("fixture-authorization-code");
    expect(String(error)).not.toContain(verifier);
  });

  it("normalizes an oversized successful token response", async () => {
    const fakeFetch: typeof fetch = () =>
      Promise.resolve(
        new Response("{}", {
          headers: { "content-length": String(2 * 1024 * 1024 + 1) },
          status: 200,
        }),
      );

    await expect(
      exchangeAuthorizationCode({
        authorizationCode: "fixture-authorization-code",
        codeVerifier: verifier,
        fetch: fakeFetch,
      }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN_RESPONSE" });
  });

  it("times out a stalled token exchange with a secret-free network error", async () => {
    vi.useFakeTimers();
    const fakeFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new Error("provider-secret-timeout")),
          { once: true },
        );
      });
    const exchange = exchangeAuthorizationCode({
      authorizationCode: "fixture-authorization-code",
      codeVerifier: verifier,
      fetch: fakeFetch,
      requestTimeoutMs: 50,
    });
    const result = exchange.catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(50);

    const error = await result;
    expect(error).toMatchObject({ code: "TOKEN_NETWORK_ERROR" });
    expect(String(error)).not.toContain("provider-secret-timeout");
    vi.useRealTimers();
  });

  it.each([
    { label: "missing refresh token", payload: { access_token: "access", expires_in: 3_600 } },
    {
      label: "empty refresh token",
      payload: { access_token: "access", expires_in: 3_600, refresh_token: "" },
    },
    {
      label: "invalid expiry",
      payload: { access_token: "access", expires_in: -1, refresh_token: "refresh" },
    },
  ])("rejects an invalid token response: $label", async ({ payload }) => {
    const fakeFetch: typeof fetch = () =>
      Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
    await expect(
      exchangeAuthorizationCode({
        authorizationCode: "fixture-authorization-code",
        codeVerifier: verifier,
        fetch: fakeFetch,
      }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN_RESPONSE" });
  });
});
