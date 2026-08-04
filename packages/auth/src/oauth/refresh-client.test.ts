import { afterEach, describe, expect, it, vi } from "vitest";

import { createOAuthRefreshClient, OAuthRefreshClientError } from "./refresh-client.js";

describe("OAuth refresh client", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses the refresh-token grant and parses rotated credentials", async () => {
    const fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      const body = init?.body instanceof URLSearchParams ? init.body.toString() : "";
      expect(body).toContain("grant_type=refresh_token");
      expect(body).toContain("refresh_token=old");
      return Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: "access",
            refresh_token: "rotated",
            expires_in: 3600,
          }),
          { status: 200 },
        ),
      );
    });
    const credential = await createOAuthRefreshClient({ fetch }).refresh("old");
    expect(credential).toEqual({
      accessToken: "access",
      refreshToken: "rotated",
      expiresInSeconds: 3600,
    });
  });

  it("classifies HTTP failures and retains bounded JSON diagnostics outside the message", async () => {
    const invalid = createOAuthRefreshClient({
      fetch: vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 401 })),
      ),
    });
    await expect(invalid.refresh("token")).rejects.toMatchObject({
      kind: "invalid-grant",
      responseDiagnostic: { responseBody: { error: "invalid_grant" } },
    });
    await expect(invalid.refresh("token")).rejects.not.toThrow("invalid_grant");

    const transient = createOAuthRefreshClient({
      fetch: vi.fn(() => Promise.resolve(new Response("provider-down", { status: 503 }))),
    });
    await expect(transient.refresh("token")).rejects.toMatchObject({
      kind: "transient",
      responseDiagnostic: { responseBodyReadFailure: "invalid-json" },
    });
    await expect(transient.refresh("token")).rejects.not.toThrow("provider-down");
  });

  it("rejects malformed credentials and invalid refresh input", async () => {
    const client = createOAuthRefreshClient({
      fetch: vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ access_token: "only-access" }), { status: 200 }),
        ),
      ),
    });
    await expect(client.refresh("token")).rejects.toBeInstanceOf(OAuthRefreshClientError);
    await expect(client.refresh("")).rejects.toMatchObject({ kind: "protocol" });
  });

  it("classifies an oversized successful response as an ambiguous outcome", async () => {
    const client = createOAuthRefreshClient({
      fetch: vi.fn(() =>
        Promise.resolve(
          new Response("{}", {
            headers: { "content-length": String(2 * 1024 * 1024 + 1) },
            status: 200,
          }),
        ),
      ),
    });

    await expect(client.refresh("token")).rejects.toMatchObject({ kind: "ambiguous-outcome" });
  });

  it("classifies an internal timeout as ambiguous without exposing provider errors", async () => {
    vi.useFakeTimers();
    const fetch: typeof globalThis.fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new Error("provider-secret-timeout")),
          { once: true },
        );
      });
    const client = createOAuthRefreshClient({
      fetch,
      requestTimeoutMs: 50,
    });
    const result = client.refresh("token").catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(50);

    const error = await result;
    expect(error).toMatchObject({ kind: "ambiguous-outcome" });
    expect(String(error)).not.toContain("provider-secret-timeout");
  });
});
