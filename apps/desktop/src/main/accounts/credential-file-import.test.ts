import { describe, expect, it } from "vitest";

import { CredentialImportError, parseCredentialImportFile } from "./credential-file-import.js";

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.signature`;
}

describe("credential file import", () => {
  it("parses a Codex auth.json without exposing or transforming token fields", () => {
    const accessToken = jwt({
      exp: 1_800_000_000,
      email: "codex@example.com",
      sub: "provider-subject",
      chatgpt_account_id: "provider-account",
    });
    const [candidate] = parseCredentialImportFile(
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: accessToken,
          refresh_token: "refresh-value",
          id_token: "id-value",
          account_id: "provider-account",
        },
      }),
      new Date("2026-09-08T00:00:00.000Z"),
    );
    expect(candidate).toMatchObject({
      source: "codex-auth-file",
      credential: {
        accessToken,
        refreshToken: "refresh-value",
        idToken: "id-value",
        accountId: "provider-account",
        expiresAt: "2027-01-15T08:00:00.000Z",
      },
      identity: {
        email: "codex@example.com",
        providerAccountId: "provider-account",
        confidence: "high",
      },
    });
  });

  it("persists the selected account ID from a token when the file omits account_id", () => {
    const accessToken = jwt({
      email: "codex@example.com",
      sub: "provider-subject",
      chatgpt_account_id: "personal-account",
    });
    const [candidate] = parseCredentialImportFile(
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: { access_token: accessToken, refresh_token: "refresh-value" },
      }),
    );
    expect(candidate?.credential.accountId).toBe("personal-account");
  });

  it("accepts the nested credentials shape used by Sub2API exports", () => {
    const accessToken = jwt({ email: "sub2api@example.com", sub: "sub2api-subject" });
    const [candidate] = parseCredentialImportFile(
      JSON.stringify({
        accounts: [
          {
            account_id: "sub2api-account",
            credentials: { access_token: accessToken, refresh_token: "refresh-value" },
          },
        ],
      }),
    );
    expect(candidate).toMatchObject({
      source: "sub2api-oauth",
      credential: { accountId: "sub2api-account", refreshToken: "refresh-value" },
      identity: { email: "sub2api@example.com", providerAccountId: "sub2api-account" },
    });
  });

  it("rejects malformed or unsupported files before enrollment", () => {
    expect(() => parseCredentialImportFile("not-json")).toThrow(CredentialImportError);
    expect(() => parseCredentialImportFile(JSON.stringify({ version: 1 }))).toThrow(
      "No supported OAuth credentials",
    );
  });

  it("rejects an account_id that conflicts with the signed token identity", () => {
    const accessToken = jwt({
      email: "codex@example.com",
      sub: "provider-subject",
      chatgpt_account_id: "account-from-token",
    });
    expect(() =>
      parseCredentialImportFile(
        JSON.stringify({
          auth_mode: "chatgpt",
          tokens: {
            access_token: accessToken,
            refresh_token: "refresh-value",
            account_id: "different-account-in-file",
          },
        }),
      ),
    ).toThrow("account_id conflicts");
  });

  it("does not attach an unrelated default workspace when auth.json selects a personal account", () => {
    const accessToken = jwt({
      email: "member@example.com",
      sub: "subject",
      workspaces: [
        { id: "team-account", is_default: true, name: "Team", plan_type: "team" },
        { id: "personal-account", is_personal: true, name: "Personal" },
      ],
    });
    const [candidate] = parseCredentialImportFile(
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: accessToken,
          refresh_token: "refresh-value",
          account_id: "personal-account",
        },
      }),
    );
    expect(candidate?.identity).toMatchObject({
      providerAccountId: "personal-account",
      workspace: { id: "personal-account", name: "Personal" },
    });
  });
});
