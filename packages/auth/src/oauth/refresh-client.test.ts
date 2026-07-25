import { describe, expect, it, vi } from "vitest";

import { createOAuthRefreshClient, OAuthRefreshClientError } from "./refresh-client.js";

describe("OAuth refresh client", () => {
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

  it("classifies permanent and transient HTTP failures without exposing body text", async () => {
    const invalid = createOAuthRefreshClient({
      fetch: vi.fn(() => Promise.resolve(new Response("secret-provider-body", { status: 401 }))),
    });
    await expect(invalid.refresh("token")).rejects.toMatchObject({ kind: "invalid-grant" });
    await expect(invalid.refresh("token")).rejects.not.toThrow("secret-provider-body");

    const transient = createOAuthRefreshClient({
      fetch: vi.fn(() => Promise.resolve(new Response("provider-down", { status: 503 }))),
    });
    await expect(transient.refresh("token")).rejects.toMatchObject({ kind: "transient" });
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
});
