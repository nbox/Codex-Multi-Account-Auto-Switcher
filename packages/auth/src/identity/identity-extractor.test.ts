import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import {
  extractOAuthIdentity,
  selectBestWorkspaceIdentity,
  type OAuthWorkspaceIdentity,
} from "./identity-extractor.js";
import { decodeJwtClaims } from "./jwt-claims.js";

function fixtureJwt(payload: Record<string, unknown>): string {
  const segment = (value: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${segment({ alg: "none", typ: "JWT" })}.${segment(payload)}.fixture-signature`;
}

const authClaims = {
  "https://api.openai.com/auth": {
    chatgpt_account_id: "provider-account-1",
    workspaces: [
      { id: "workspace-personal", is_personal: true, name: "Personal" },
      { id: "workspace-team", is_default: true, name: "Team Workspace", plan_type: "plus" },
    ],
  },
};

describe("defensive JWT and OAuth identity extraction", () => {
  it("decodes only bounded JSON object payloads and never validates or stores a signature", () => {
    const token = fixtureJwt({ sub: "subject-1", ...authClaims });
    expect(decodeJwtClaims(token)).toMatchObject({ sub: "subject-1" });
    expect(decodeJwtClaims("not-a-jwt")).toBeNull();
    expect(decodeJwtClaims(`${token}.extra`)).toBeNull();
    expect(decodeJwtClaims(`${token.split(".")[0]}.%%% .signature`)).toBeNull();
    expect(
      decodeJwtClaims(fixtureJwt(["not", "an", "object"] as unknown as Record<string, unknown>)),
    ).toBeNull();
  });

  it("prefers id-token identity and does not attach an unrelated workspace to the selected account", () => {
    const access = fixtureJwt({
      email: "access@example.com",
      sub: "access-subject",
      ...authClaims,
    });
    const id = fixtureJwt({ email: " User@Example.COM ", sub: "id-subject", ...authClaims });
    const identity = extractOAuthIdentity(access, id);
    expect(identity).toMatchObject({
      claimsVerified: false,
      confidence: "high",
      email: "User@Example.COM",
      normalizedEmail: "user@example.com",
      providerAccountId: "provider-account-1",
      providerSubject: "id-subject",
      source: "both",
    });
    expect(identity).not.toHaveProperty("workspace");
    expect(identity.workspaces).toHaveLength(4);
    expect(JSON.stringify(identity)).not.toContain(access);
    expect(JSON.stringify(identity)).not.toContain(id);
  });

  it("extracts bounded profile metadata without treating an email as a display name", () => {
    expect(
      extractOAuthIdentity(
        fixtureJwt({ email: "access@example.com", name: "Access User" }),
        fixtureJwt({
          auth_provider: "password",
          email: "id@example.com",
          email_verified: true,
          given_name: "Ada",
          family_name: "Lovelace",
          chatgpt_plan_type: "pro",
          "https://api.openai.com/auth": {
            chatgpt_subscription_active_start: "2026-07-13T10:53:35+00:00",
            chatgpt_subscription_active_until: "2026-09-13T10:53:35+00:00",
            chatgpt_subscription_last_checked: "2026-08-30T13:35:27.669786+00:00",
          },
        }),
      ),
    ).toMatchObject({
      authProvider: "password",
      displayName: "Ada Lovelace",
      emailVerified: true,
      plan: "pro",
      subscriptionActiveUntil: "2026-09-13T10:53:35.000Z",
      subscriptionLastCheckedAt: "2026-08-30T13:35:27.669Z",
      subscriptionStartedAt: "2026-07-13T10:53:35.000Z",
    });
    expect(
      extractOAuthIdentity(fixtureJwt({ email: "user@example.com", name: " user@example.com " })),
    ).not.toHaveProperty("displayName");
    expect(
      extractOAuthIdentity(
        fixtureJwt({
          email: "user@example.com",
          "https://api.openai.com/auth": { name: "Workspace, not user" },
        }),
      ),
    ).not.toHaveProperty("displayName");
  });

  it("normalizes observed MFA requirement claims without guessing unknown values", () => {
    expect(
      extractOAuthIdentity(
        fixtureJwt({
          email: "user@example.com",
          sub: "subject",
          "https://api.openai.com/mfa": { required: "yes" },
        }),
      ),
    ).toMatchObject({ mfaRequired: true });
    expect(
      extractOAuthIdentity(
        fixtureJwt({
          email: "user@example.com",
          sub: "subject",
          "https://api.openai.com/mfa": { required: "unexpected" },
        }),
      ),
    ).not.toHaveProperty("mfaRequired");
  });

  it("accepts observed direct and wrapped workspace shapes but ignores untrusted malformed values", () => {
    const token = fixtureJwt({
      accounts: {
        data: [
          { account_id: "account-data", display_name: "Data Account", role: "member" },
          { workspace_id: "workspace-data", workspace_name: "Data Workspace" },
        ],
      },
      email: "valid@example.com",
      teams: [{ id: "team-1", isActive: "true", title: "Team" }],
      workspaces: [{ id: "ignored", name: 42 }, "not-a-record"],
    });
    const identity = extractOAuthIdentity(token);
    expect(identity.workspaces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "account-data", name: "Data Account", role: "member" }),
        expect.objectContaining({ id: "workspace-data", name: "Data Workspace" }),
        expect.objectContaining({ id: "team-1", name: "Team", isDefault: true }),
      ]),
    );
    expect(identity.workspaces.find((workspace) => workspace.id === "ignored")).toEqual({
      id: "ignored",
      source: "access-token",
    });
    expect(identity).not.toHaveProperty("workspace");
  });

  it("returns explicit low/unknown confidence and no synthetic product account ID", () => {
    expect(extractOAuthIdentity(fixtureJwt({ email: "only@example.com" }))).toMatchObject({
      confidence: "low",
      normalizedEmail: "only@example.com",
    });
    const unknown = extractOAuthIdentity(
      "invalid",
      fixtureJwt({ preferred_username: "not-an-email" }),
    );
    expect(unknown.confidence).toBe("unknown");
    expect(unknown).not.toHaveProperty("accountId");
    expect(unknown.workspaces).toEqual([]);
  });

  it("uses deliberate workspace preference order without routing semantics", () => {
    const candidates: OAuthWorkspaceIdentity[] = [
      { id: "personal-default", isDefault: true, isPersonal: true, source: "access-token" },
      { id: "id-token-candidate", source: "id-token" },
      { id: "team-default", isDefault: true, isPersonal: false, source: "access-token" },
    ];
    expect(selectBestWorkspaceIdentity(candidates)?.id).toBe("team-default");
  });

  it("prefers the workspace matching the selected provider account", () => {
    const candidates: OAuthWorkspaceIdentity[] = [
      { id: "team-account", isDefault: true, name: "Team", source: "access-token" },
      { id: "personal-account", isPersonal: true, name: "Personal", source: "access-token" },
    ];

    expect(selectBestWorkspaceIdentity(candidates, "personal-account")?.id).toBe(
      "personal-account",
    );
  });

  it("does not fall back to a default workspace when a selected provider account is known", () => {
    const candidates: OAuthWorkspaceIdentity[] = [
      { id: "team-account", isDefault: true, name: "Team", source: "access-token" },
    ];

    expect(selectBestWorkspaceIdentity(candidates, "personal-account")).toBeUndefined();
  });

  it("uses the access token's selected account when ID-token context differs", () => {
    const identity = extractOAuthIdentity(
      fixtureJwt({
        email: "user@example.com",
        "https://api.openai.com/auth": {
          chatgpt_account_id: "personal-account",
          chatgpt_plan_type: "free",
        },
      }),
      fixtureJwt({
        email: "user@example.com",
        sub: "user-subject",
        "https://api.openai.com/auth": {
          chatgpt_account_id: "team-account",
          chatgpt_plan_type: "k12",
          chatgpt_subscription_active_until: "2026-12-01T00:00:00Z",
        },
      }),
    );

    expect(identity.providerAccountId).toBe("personal-account");
    expect(identity.plan).toBe("free");
    expect(identity).not.toHaveProperty("subscriptionActiveUntil");
  });
});
