import {
  accountId,
  type AccountId,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";
import { describe, expect, it } from "vitest";

import {
  AccountMetadataReconciler,
  mergeAccountIdentityMetadata,
  type AccountIdentityCredential,
  type AccountIdentityCredentialPort,
} from "./account-metadata-reconciler.js";
import { extractOAuthIdentity } from "../identity/identity-extractor.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000751");
const NOW = "2026-07-27T18:00:00.000Z";

function jwt(payload: Record<string, unknown>): string {
  return [
    Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify(payload)).toString("base64url"),
    "signature",
  ].join(".");
}

function account(overrides: Partial<ManagedAccount> = {}): ManagedAccount {
  return {
    id: ACCOUNT_ID,
    email: "user@example.com",
    normalizedEmail: "user@example.com",
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: "2026-07-20T00:00:00.000Z",
    updatedAt: "2026-07-20T00:00:00.000Z",
    ...overrides,
  };
}

class FakeRepository implements AccountRepository {
  record: VersionedEntity<ManagedAccount>;

  public constructor(entity: ManagedAccount) {
    this.record = { entity, revision: 1 };
  }

  public list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([this.record]);
  }

  public findById(id: AccountId): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(id === this.record.entity.id ? this.record : null);
  }

  public findByNormalizedEmail(
    normalizedEmail: string,
  ): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(
      normalizedEmail === this.record.entity.normalizedEmail ? this.record : null,
    );
  }

  public create(): Promise<VersionedEntity<ManagedAccount>> {
    return Promise.reject(new Error("not used"));
  }

  public update(
    entity: ManagedAccount,
    expectedRevision: number,
  ): Promise<VersionedEntity<ManagedAccount>> {
    if (expectedRevision !== this.record.revision) {
      return Promise.reject(new Error("revision conflict"));
    }
    this.record = { entity, revision: expectedRevision + 1 };
    return Promise.resolve(this.record);
  }

  public remove(): Promise<boolean> {
    return Promise.reject(new Error("not used"));
  }
}

function credential(
  payload: Record<string, unknown>,
  accountIdValue = "provider-account",
): AccountIdentityCredential {
  return {
    accessToken: jwt({}),
    idToken: jwt(payload),
    accountId: accountIdValue,
  };
}

describe("account metadata reconciliation", () => {
  it("backfills useful profile fields without changing account state", async () => {
    const repository = new FakeRepository(account());
    const vault: AccountIdentityCredentialPort = {
      get: () =>
        Promise.resolve(
          credential({
            email: "User@Example.com",
            name: "Ada Lovelace",
            auth_provider: "password",
            email_verified: true,
            sub: "provider-subject",
            "https://api.openai.com/auth": {
              chatgpt_account_id: "provider-account",
              chatgpt_plan_type: "plus",
              chatgpt_subscription_active_until: "2026-09-13T10:53:35+00:00",
              chatgpt_subscription_last_checked: "2026-08-30T13:35:27.669786+00:00",
              organizations: [
                {
                  id: "provider-account",
                  title: "Personal",
                  is_default: true,
                  is_personal: true,
                  role: "account-owner",
                },
              ],
            },
          }),
        ),
    };
    const clock: Clock = { now: () => new Date(NOW) };
    const reconciler = new AccountMetadataReconciler({ repository, vault, clock });

    await expect(reconciler.reconcileAll()).resolves.toEqual({
      inspected: 1,
      updated: 1,
      unchanged: 0,
      missingCredentials: 0,
    });
    expect(repository.record.entity).toMatchObject({
      displayName: "Ada Lovelace",
      email: "User@Example.com",
      emailVerified: true,
      authProvider: "password",
      plan: "plus",
      subscriptionActiveUntil: "2026-09-13T10:53:35.000Z",
      subscriptionLastCheckedAt: "2026-08-30T13:35:27.669Z",
      providerAccountId: "provider-account",
      workspaceId: "provider-account",
      workspaceName: "Personal",
      workspaceRole: "account-owner",
      status: "ready",
      updatedAt: NOW,
    });
  });

  it("never overwrites known metadata with missing claims", () => {
    const existing = account({
      displayName: "Known Name",
      plan: "team",
      providerAccountId: "provider-account",
      workspaceId: "workspace-a",
      workspaceName: "Known Workspace",
    });
    const identity = extractOAuthIdentity(
      jwt({
        email: "user@example.com",
        sub: "provider-subject",
        "https://api.openai.com/auth": { chatgpt_account_id: "provider-account" },
      }),
    );

    expect(mergeAccountIdentityMetadata(existing, identity, "provider-account")).toBeNull();
    expect(
      mergeAccountIdentityMetadata(
        existing,
        extractOAuthIdentity(jwt({ email: "user@example.com", name: "Unverified Name" })),
      ),
    ).toBeNull();
  });

  it("clears a legacy default-workspace label when the vault proves a different selected account", () => {
    const existing = account({
      plan: "k12",
      workspaceId: "team-account",
      workspaceName: "Team Workspace",
      workspaceRole: "member",
    });
    const identity = extractOAuthIdentity(
      jwt({
        email: "user@example.com",
        sub: "provider-subject",
        "https://api.openai.com/auth": {
          chatgpt_account_id: "personal-account",
          chatgpt_plan_type: "free",
          organizations: [{ id: "team-account", is_default: true, plan: "k12" }],
        },
      }),
    );

    expect(mergeAccountIdentityMetadata(existing, identity, "personal-account")).toMatchObject({
      providerAccountId: "personal-account",
      plan: "free",
    });
    const merged = mergeAccountIdentityMetadata(existing, identity, "personal-account");
    expect(merged).not.toHaveProperty("workspaceId");
    expect(merged).not.toHaveProperty("workspaceName");
    expect(merged).not.toHaveProperty("workspaceRole");
  });

  it("rejects credentials belonging to another email or provider account", async () => {
    const repository = new FakeRepository(account());
    const credentials = [
      credential({
        email: "other@example.com",
        name: "Wrong Email",
        sub: "provider-subject",
        "https://api.openai.com/auth": { chatgpt_account_id: "provider-account" },
      }),
      credential(
        {
          email: "user@example.com",
          name: "Wrong Provider",
          sub: "provider-subject",
          "https://api.openai.com/auth": { chatgpt_account_id: "other-provider" },
        },
        "provider-account",
      ),
    ];
    const vault: AccountIdentityCredentialPort = {
      get: () => Promise.resolve(credentials.shift() ?? null),
    };
    const reconciler = new AccountMetadataReconciler({
      repository,
      vault,
      clock: { now: () => new Date(NOW) },
    });

    await expect(reconciler.reconcileAccount(ACCOUNT_ID)).resolves.toBe("unchanged");
    await expect(reconciler.reconcileAccount(ACCOUNT_ID)).resolves.toBe("unchanged");
    expect(repository.record.entity).not.toHaveProperty("displayName");
    expect(repository.record.revision).toBe(1);
  });
});
