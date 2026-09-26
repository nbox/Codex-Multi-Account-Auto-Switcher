import {
  AccountAlreadyExistsError,
  EntityNotFoundError,
  RevisionConflictError,
  accountId,
  type AccountId,
  type AccountRepository,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";
import { describe, expect, it } from "vitest";

import type { OAuthIdentity } from "../identity/identity-extractor.js";
import type { OAuthTokenCredential } from "../oauth/token-exchange.js";
import {
  AccountEnrollmentError,
  AccountEnrollmentService,
  type OAuthCredentialVaultPort,
  type OAuthStoredCredential,
} from "./account-enrollment.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000021");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000022");

class MemoryAccountRepository implements AccountRepository {
  readonly records = new Map<AccountId, VersionedEntity<ManagedAccount>>();
  failCreate = false;
  failUpdate = false;

  public list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([...this.records.values()]);
  }

  public findById(id: AccountId): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }

  public findByNormalizedEmail(
    normalizedEmail: string,
  ): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(
      [...this.records.values()].find(
        (record) => record.entity.normalizedEmail === normalizedEmail.trim().toLowerCase(),
      ) ?? null,
    );
  }

  public create(account: ManagedAccount): Promise<VersionedEntity<ManagedAccount>> {
    if (this.failCreate) return Promise.reject(new Error("create failed"));
    if (
      this.records.has(account.id) ||
      [...this.records.values()].some(
        (record) =>
          record.entity.normalizedEmail === account.normalizedEmail &&
          (record.entity.providerAccountId ?? record.entity.workspaceId) ===
            (account.providerAccountId ?? account.workspaceId),
      )
    ) {
      return Promise.reject(new AccountAlreadyExistsError());
    }
    const record = { entity: account, revision: 0 };
    this.records.set(account.id, record);
    return Promise.resolve(record);
  }

  public update(
    account: ManagedAccount,
    expectedRevision: number,
  ): Promise<VersionedEntity<ManagedAccount>> {
    if (this.failUpdate) return Promise.reject(new Error("update failed"));
    const current = this.records.get(account.id);
    if (current === undefined) return Promise.reject(new EntityNotFoundError("account"));
    if (current.revision !== expectedRevision) {
      return Promise.reject(
        new RevisionConflictError("account", expectedRevision, current.revision),
      );
    }
    const record = { entity: account, revision: current.revision + 1 };
    this.records.set(account.id, record);
    return Promise.resolve(record);
  }

  public remove(id: AccountId, expectedRevision: number): Promise<boolean> {
    const current = this.records.get(id);
    if (current === undefined) return Promise.resolve(false);
    if (current.revision !== expectedRevision) {
      return Promise.reject(
        new RevisionConflictError("account", expectedRevision, current.revision),
      );
    }
    this.records.delete(id);
    return Promise.resolve(true);
  }
}

class MemoryVault implements OAuthCredentialVaultPort {
  readonly records = new Map<AccountId, OAuthStoredCredential>();
  failPut = false;

  public get(id: AccountId): Promise<OAuthStoredCredential | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }

  public put(id: AccountId, credential: OAuthStoredCredential): Promise<void> {
    if (this.failPut) return Promise.reject(new Error("vault put failed"));
    this.records.set(id, credential);
    return Promise.resolve();
  }

  public remove(id: AccountId): Promise<boolean> {
    return Promise.resolve(this.records.delete(id));
  }
}

function identity(
  email: string,
  workspaceId = "workspace-a",
  providerAccountId = workspaceId,
): OAuthIdentity {
  return {
    claimsVerified: false,
    confidence: "high",
    displayName: "Ada Lovelace",
    email,
    normalizedEmail: email.trim().toLowerCase(),
    providerAccountId,
    providerSubject: `subject-${providerAccountId}`,
    plan: "pro",
    source: "both",
    workspace: { id: workspaceId, name: "Workspace", plan: "plus", source: "id-token" },
    workspaces: [],
  };
}

function credential(label: string): OAuthTokenCredential {
  return {
    accessToken: `access-${label}`,
    expiresInSeconds: 3_600,
    idToken: `id-${label}`,
    refreshToken: `refresh-${label}`,
  };
}

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode(payload)}.signature`;
}

function service(
  repository: MemoryAccountRepository,
  vault: MemoryVault,
): AccountEnrollmentService {
  return new AccountEnrollmentService({
    accountIdFactory: () => (repository.records.size === 0 ? ACCOUNT_A : ACCOUNT_B),
    clock: { now: () => new Date("2026-07-22T00:00:00.000Z") },
    repository,
    vault,
  });
}

describe("OAuth account enrollment and deduplication", () => {
  it("creates a stable random product ID independent of email and stores secrets only in the vault", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    const result = await enrollment.enroll({
      credential: credential("first"),
      identity: identity("User@Example.com"),
    });
    expect(result).toMatchObject({
      kind: "created",
      account: {
        entity: {
          id: ACCOUNT_A,
          email: "User@Example.com",
          displayName: "Ada Lovelace",
          normalizedEmail: "user@example.com",
          plan: "plus",
          workspaceId: "workspace-a",
        },
        revision: 0,
      },
    });
    expect(JSON.stringify(result.account.entity)).not.toContain("access-first");
    expect(JSON.stringify(result.account.entity)).not.toContain("refresh-first");
    expect(vault.records.get(ACCOUNT_A)).toMatchObject({
      accessToken: "access-first",
      expiresAt: "2026-07-22T01:00:00.000Z",
      refreshToken: "refresh-first",
      tokenVersion: 1,
    });
  });

  it("deduplicates normalized email only when workspace evidence matches", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("first"),
      identity: identity("User@Example.com"),
    });
    const updated = await enrollment.enroll({
      credential: credential("second"),
      identity: identity(" user@example.COM "),
    });
    expect(updated.kind).toBe("updated");
    expect(updated.account.entity.id).toBe(ACCOUNT_A);
    expect(updated.account.revision).toBe(1);
    expect(repository.records).toHaveLength(1);
    expect(vault.records.get(ACCOUNT_A)).toMatchObject({
      accessToken: "access-second",
      tokenVersion: 2,
    });
  });

  it("imports an existing local OAuth credential without inventing a token-exchange expiry", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);

    const result = await enrollment.importCredential({
      credential: {
        accessToken: "native-access",
        refreshToken: "native-refresh",
        idToken: "native-id",
        expiresAt: "2026-07-22T02:30:00.000Z",
        accountId: "workspace-a",
        workspaceId: "workspace-a",
      },
      identity: identity("User@Example.com"),
    });

    expect(result.kind).toBe("created");
    expect(vault.records.get(ACCOUNT_A)).toMatchObject({
      accessToken: "native-access",
      refreshToken: "native-refresh",
      idToken: "native-id",
      expiresAt: "2026-07-22T02:30:00.000Z",
      accountId: "workspace-a",
      workspaceId: "workspace-a",
      tokenVersion: 1,
    });
  });

  it("does not silently replace an existing refresh-token chain during import", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.importCredential({
      credential: {
        accessToken: "native-access",
        refreshToken: "native-refresh",
        expiresAt: "2026-07-22T02:30:00.000Z",
        accountId: "workspace-a",
      },
      identity: identity("User@Example.com"),
    });

    await expect(
      enrollment.importCredential({
        credential: {
          accessToken: "older-access",
          refreshToken: "different-refresh",
          expiresAt: "2026-07-22T01:30:00.000Z",
          accountId: "workspace-a",
        },
        identity: identity("User@Example.com"),
      }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_REPLACEMENT_REQUIRED" });
    expect(vault.records.get(ACCOUNT_A)).toMatchObject({
      accessToken: "native-access",
      refreshToken: "native-refresh",
      tokenVersion: 1,
    });
  });

  it("checks an existing import target before vault mutation and still imports unrelated accounts", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("active"),
      identity: identity("active@example.com"),
    });
    await enrollment.enroll({
      credential: credential("other"),
      identity: identity("other@example.com", "workspace-b"),
    });
    const original = vault.records.get(ACCOUNT_A);
    const reviewed: AccountId[] = [];
    const withExistingCredentialMutation = async <T>(id: AccountId, mutation: () => Promise<T>) => {
      reviewed.push(id);
      if (id === ACCOUNT_A) {
        throw new AccountEnrollmentError("ACTIVE_NATIVE_ACCOUNT", "active Codex account");
      }
      return mutation();
    };

    await expect(
      enrollment.importCredential({
        credential: {
          accessToken: "imported-active",
          refreshToken: "imported-active-refresh",
          expiresAt: "2026-07-22T01:00:00.000Z",
          accountId: "workspace-a",
        },
        identity: identity("active@example.com"),
        allowCredentialReplacement: true,
        withExistingCredentialMutation,
      }),
    ).rejects.toMatchObject({ code: "ACTIVE_NATIVE_ACCOUNT" });
    expect(vault.records.get(ACCOUNT_A)).toEqual(original);

    await expect(
      enrollment.importCredential({
        credential: {
          accessToken: "imported-other",
          refreshToken: "imported-other-refresh",
          expiresAt: "2026-07-22T01:00:00.000Z",
          accountId: "workspace-b",
        },
        identity: identity("other@example.com", "workspace-b"),
        allowCredentialReplacement: true,
        withExistingCredentialMutation,
      }),
    ).resolves.toMatchObject({ kind: "updated" });
    expect(vault.records.get(ACCOUNT_B)?.refreshToken).toBe("imported-other-refresh");
    expect(reviewed).toEqual([ACCOUNT_A, ACCOUNT_B]);
  });

  it("holds an external existing-account guard through metadata failure and credential rollback", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("initial"),
      identity: identity("user@example.com"),
    });
    const before = vault.records.get(ACCOUNT_A);
    repository.failUpdate = true;
    let insideGuard = false;
    let guardedWrites = 0;
    const originalPut = vault.put.bind(vault);
    vault.put = (id, value) => {
      expect(insideGuard).toBe(true);
      guardedWrites += 1;
      return originalPut(id, value);
    };

    await expect(
      enrollment.importCredential({
        credential: {
          accessToken: "imported-access",
          refreshToken: "imported-refresh",
          expiresAt: "2026-07-22T01:00:00.000Z",
          accountId: "workspace-a",
        },
        identity: identity("user@example.com"),
        allowCredentialReplacement: true,
        withExistingCredentialMutation: async (_id, mutation) => {
          insideGuard = true;
          try {
            return await mutation();
          } finally {
            insideGuard = false;
          }
        },
      }),
    ).rejects.toThrow("update failed");
    expect(guardedWrites).toBe(2);
    expect(vault.records.get(ACCOUNT_A)).toEqual(before);
    expect(insideGuard).toBe(false);
  });

  it("treats importing the exact same credential as an idempotent update", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    const input = {
      credential: {
        accessToken: "native-access",
        refreshToken: "native-refresh",
        expiresAt: "2026-07-22T02:30:00.000Z",
        accountId: "workspace-a",
      },
      identity: identity("User@Example.com"),
    };
    await enrollment.importCredential(input);
    await enrollment.importCredential(input);
    expect(vault.records.get(ACCOUNT_A)?.tokenVersion).toBe(1);
  });

  it("creates separate accounts for the same email in different workspaces", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("first"),
      identity: identity("user@example.com"),
    });
    const second = await enrollment.enroll({
      credential: credential("other"),
      identity: identity("USER@example.com", "workspace-b"),
    });
    expect(second).toMatchObject({
      kind: "created",
      account: { entity: { id: ACCOUNT_B, workspaceId: "workspace-b" } },
    });
    expect(repository.records).toHaveLength(2);
    expect(vault.records.get(ACCOUNT_A)?.accessToken).toBe("access-first");
    expect(vault.records.get(ACCOUNT_B)?.accessToken).toBe("access-other");
  });

  it("keeps personal and workspace subscriptions separate when the provider account IDs differ", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);

    await enrollment.enroll({
      credential: credential("k12"),
      identity: identity("user@example.com", "workspace-team", "provider-team"),
    });
    const personal = await enrollment.enroll({
      credential: credential("personal"),
      identity: identity("user@example.com", "workspace-personal", "provider-personal"),
    });

    expect(personal.kind).toBe("created");
    expect(repository.records).toHaveLength(2);
    expect(repository.records.get(ACCOUNT_A)?.entity).toMatchObject({
      providerAccountId: "provider-team",
      workspaceId: "workspace-team",
    });
    expect(repository.records.get(ACCOUNT_B)?.entity).toMatchObject({
      providerAccountId: "provider-personal",
      workspaceId: "workspace-personal",
    });
    expect(vault.records.get(ACCOUNT_A)?.refreshToken).toBe("refresh-k12");
    expect(vault.records.get(ACCOUNT_B)?.refreshToken).toBe("refresh-personal");
  });

  it("updates only the same provider subscription context", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);

    await enrollment.enroll({
      credential: credential("team-first"),
      identity: identity("user@example.com", "workspace-team", "provider-team"),
    });
    await enrollment.enroll({
      credential: credential("personal"),
      identity: identity("user@example.com", "workspace-personal", "provider-personal"),
    });
    const updated = await enrollment.enroll({
      credential: credential("team-second"),
      identity: identity("user@example.com", "workspace-team", "provider-team"),
    });

    expect(updated.kind).toBe("updated");
    expect(repository.records).toHaveLength(2);
    expect(vault.records.get(ACCOUNT_A)?.refreshToken).toBe("refresh-team-second");
    expect(vault.records.get(ACCOUNT_B)?.refreshToken).toBe("refresh-personal");
  });

  it("does not replace a legacy credential merely because its workspace label matches", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("personal"),
      identity: identity("user@example.com", "workspace-team", "provider-personal"),
    });
    const existing = repository.records.get(ACCOUNT_A);
    if (existing === undefined) throw new Error("Expected the personal account");
    const legacy = { ...existing.entity };
    Reflect.deleteProperty(legacy, "providerAccountId");
    repository.records.set(ACCOUNT_A, { ...existing, entity: legacy });

    await expect(
      enrollment.enroll({
        credential: credential("team"),
        identity: identity("user@example.com", "workspace-team", "workspace-team"),
      }),
    ).rejects.toBeInstanceOf(AccountAlreadyExistsError);
    expect(vault.records.get(ACCOUNT_A)?.refreshToken).toBe("refresh-personal");
  });

  it("clears an unrelated legacy workspace label when reauthenticating the same selected account", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("old"),
      identity: identity("user@example.com", "workspace-team", "provider-personal"),
    });
    const existing = repository.records.get(ACCOUNT_A);
    if (existing === undefined) throw new Error("Expected the personal account");
    const legacy = { ...existing.entity };
    Reflect.deleteProperty(legacy, "providerAccountId");
    repository.records.set(ACCOUNT_A, { ...existing, entity: legacy });

    const personal = { ...identity("user@example.com", "workspace-team", "provider-personal") };
    Reflect.deleteProperty(personal, "workspace");
    const updated = await enrollment.enroll({
      credential: credential("new"),
      identity: { ...personal, plan: "free" },
    });

    expect(updated.kind).toBe("updated");
    expect(updated.account.entity).toMatchObject({
      providerAccountId: "provider-personal",
      plan: "free",
    });
    expect(updated.account.entity).not.toHaveProperty("workspaceId");
    expect(updated.account.entity).not.toHaveProperty("workspaceName");
    expect(vault.records.get(ACCOUNT_A)?.refreshToken).toBe("refresh-new");
  });

  it("matches a legacy credential by its token account ID when the vault lacks accountId", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("old"),
      identity: identity("user@example.com", "workspace-team", "provider-personal"),
    });
    const existing = repository.records.get(ACCOUNT_A);
    const stored = vault.records.get(ACCOUNT_A);
    if (existing === undefined || stored === undefined) throw new Error("Expected legacy account");
    const legacy = { ...existing.entity };
    Reflect.deleteProperty(legacy, "providerAccountId");
    repository.records.set(ACCOUNT_A, { ...existing, entity: legacy });
    const tokenOnly = {
      ...stored,
      accessToken: jwt({ chatgpt_account_id: "provider-personal" }),
    };
    Reflect.deleteProperty(tokenOnly, "accountId");
    vault.records.set(ACCOUNT_A, tokenOnly);

    const updated = await enrollment.enroll({
      credential: credential("new"),
      identity: identity("user@example.com", "workspace-personal", "provider-personal"),
    });
    expect(updated.kind).toBe("updated");
    expect(repository.records).toHaveLength(1);
    expect(vault.records.get(ACCOUNT_A)?.refreshToken).toBe("refresh-new");
  });

  it("uses an explicit reauthentication target to keep the stable ID across an email change", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("first"),
      identity: identity("old@example.com"),
    });
    const updated = await enrollment.enroll({
      credential: credential("reauth"),
      identity: identity("new@example.com"),
      targetAccountId: ACCOUNT_A,
    });
    expect(updated.account.entity).toMatchObject({
      id: ACCOUNT_A,
      email: "new@example.com",
      normalizedEmail: "new@example.com",
    });
  });

  it("rejects an explicit target from another workspace", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("first"),
      identity: identity("user@example.com", "workspace-a"),
    });
    await expect(
      enrollment.enroll({
        credential: credential("team"),
        identity: identity("user@example.com", "workspace-b"),
        targetAccountId: ACCOUNT_A,
      }),
    ).rejects.toMatchObject({ code: "IDENTITY_CONFLICT" });
    expect(vault.records.get(ACCOUNT_A)?.accessToken).toBe("access-first");
  });

  it("serializes concurrent duplicate enrollments into one create and one update", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    const results = await Promise.all([
      enrollment.enroll({
        credential: credential("first"),
        identity: identity("user@example.com"),
      }),
      enrollment.enroll({
        credential: credential("second"),
        identity: identity("USER@example.com"),
      }),
    ]);
    expect(results.map((result) => result.kind)).toEqual(["created", "updated"]);
    expect(repository.records).toHaveLength(1);
    expect(vault.records.get(ACCOUNT_A)?.tokenVersion).toBe(2);
  });

  it("rejects email-only claims as insufficient dedup evidence", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    const weak: OAuthIdentity = {
      claimsVerified: false,
      confidence: "low",
      email: "user@example.com",
      normalizedEmail: "user@example.com",
      source: "id-token",
      workspaces: [],
    };
    await expect(
      enrollment.enroll({ credential: credential("weak"), identity: weak }),
    ).rejects.toMatchObject({ code: "IDENTITY_INSUFFICIENT" });
    expect(repository.records).toHaveLength(0);
    expect(vault.records).toHaveLength(0);
  });

  it("removes a newly written secret when metadata creation fails", async () => {
    const repository = new MemoryAccountRepository();
    repository.failCreate = true;
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await expect(
      enrollment.enroll({
        credential: credential("failed"),
        identity: identity("user@example.com"),
      }),
    ).rejects.toThrow("create failed");
    expect(vault.records).toHaveLength(0);
  });

  it("restores the previous credential when metadata update fails", async () => {
    const repository = new MemoryAccountRepository();
    const vault = new MemoryVault();
    const enrollment = service(repository, vault);
    await enrollment.enroll({
      credential: credential("first"),
      identity: identity("user@example.com"),
    });
    repository.failUpdate = true;
    await expect(
      enrollment.enroll({
        credential: credential("failed"),
        identity: identity("user@example.com"),
      }),
    ).rejects.toThrow("update failed");
    expect(vault.records.get(ACCOUNT_A)).toMatchObject({
      accessToken: "access-first",
      tokenVersion: 1,
    });
  });
});
