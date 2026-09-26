import { describe, expect, it, vi } from "vitest";

import {
  accountId,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";

import {
  AccountEnrollmentService,
  OAuthRefreshClientError,
  RefreshCoordinator,
  type OAuthRefreshClient,
} from "../index.js";
import type {
  OAuthCredentialVaultPort,
  OAuthStoredCredential,
} from "../accounts/account-enrollment.js";

const IDS = [
  accountId("11111111-1111-4111-8111-111111111111"),
  accountId("22222222-2222-4222-8222-222222222222"),
] as const;

class TestClock implements Clock {
  #date = new Date("2026-07-22T00:00:00.000Z");
  now(): Date {
    return new Date(this.#date);
  }
  advance(ms: number): void {
    this.#date = new Date(this.#date.getTime() + ms);
  }
}

function account(
  id: (typeof IDS)[number],
  status: ManagedAccount["status"] = "ready",
): ManagedAccount {
  const iso = "2026-07-22T00:00:00.000Z";
  return {
    id,
    email: `${id.slice(0, 4)}@example.com`,
    normalizedEmail: `${id.slice(0, 4)}@example.com`,
    status,
    enabled: true,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: iso,
    updatedAt: iso,
  };
}

function credential(
  refreshToken: string,
  expiresAt = "2026-07-22T00:01:00.000Z",
): OAuthStoredCredential {
  return {
    accessToken: `access-${refreshToken}`,
    refreshToken,
    expiresAt,
    tokenVersion: 1,
  };
}

class FakeRepository implements AccountRepository {
  readonly records = new Map<string, VersionedEntity<ManagedAccount>>();
  failUpdates = false;
  conflictingUpdates = 0;
  constructor(accounts: readonly ManagedAccount[]) {
    for (const entity of accounts) this.records.set(entity.id, { entity, revision: 1 });
  }
  list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([...this.records.values()]);
  }
  findById(id: (typeof IDS)[number]): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }
  findByNormalizedEmail(email: string): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(
      [...this.records.values()].find((item) => item.entity.normalizedEmail === email) ?? null,
    );
  }
  create(entity: ManagedAccount): Promise<VersionedEntity<ManagedAccount>> {
    const result = { entity, revision: 1 };
    this.records.set(entity.id, result);
    return Promise.resolve(result);
  }
  update(
    entity: ManagedAccount,
    expectedRevision: number,
  ): Promise<VersionedEntity<ManagedAccount>> {
    if (this.failUpdates) return Promise.reject(new Error("revision conflict"));
    const current = this.records.get(entity.id);
    if (current === undefined || current.revision !== expectedRevision)
      return Promise.reject(new Error("revision conflict"));
    if (this.conflictingUpdates > 0) {
      this.conflictingUpdates -= 1;
      this.records.set(entity.id, {
        entity: { ...current.entity, status: "cooldown" },
        revision: current.revision + 1,
      });
      return Promise.reject(new Error("revision conflict"));
    }
    const result = { entity, revision: expectedRevision + 1 };
    this.records.set(entity.id, result);
    return Promise.resolve(result);
  }
  remove(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

class FakeVault implements OAuthCredentialVaultPort {
  readonly records = new Map<string, OAuthStoredCredential>();
  writes: Array<{ id: string; credential: OAuthStoredCredential }> = [];
  get(id: (typeof IDS)[number]): Promise<OAuthStoredCredential | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }
  put(id: (typeof IDS)[number], value: OAuthStoredCredential): Promise<void> {
    this.records.set(id, value);
    this.writes.push({ id, credential: value });
    return Promise.resolve();
  }
  remove(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

function success(refreshToken: string, expiresInSeconds = 3600) {
  return {
    accessToken: `new-access-${refreshToken}`,
    expiresInSeconds,
    refreshToken: `${refreshToken}-rotated`,
  } as const;
}

function jwt(payload: Record<string, unknown>): string {
  return [
    Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify(payload)).toString("base64url"),
    "signature",
  ].join(".");
}

function coordinator(
  repository: FakeRepository,
  vault: FakeVault,
  client: OAuthRefreshClient,
  clock = new TestClock(),
  overrides: Partial<ConstructorParameters<typeof RefreshCoordinator>[0]> = {},
): RefreshCoordinator {
  return new RefreshCoordinator({
    repository,
    vault,
    client,
    clock,
    jitter: () => 0,
    baseBackoffMs: 100,
    maxBackoffMs: 500,
    ...overrides,
  });
}

describe("RefreshCoordinator", () => {
  it("never rotates a token owned by native Codex, including scheduled refresh", async () => {
    const repository = new FakeRepository([account(IDS[0]), account(IDS[1])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("native"));
    vault.records.set(IDS[1], credential("router"));
    const refreshMock = vi.fn((token: string) => Promise.resolve(success(token)));
    const service = coordinator(repository, vault, { refresh: refreshMock }, new TestClock(), {
      mayRefresh: (id) => id !== IDS[0],
    });
    await expect(service.refresh(IDS[0])).resolves.toMatchObject({
      status: "cancelled",
      reason: "native-codex-owned",
      attempts: 0,
    });
    const jobs = await service.refreshExpiring();
    expect(jobs).toHaveLength(1);
    await Promise.all(jobs);
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).toHaveBeenCalledWith("router", expect.any(AbortSignal));
    await service.dispose();
  });
  it("single-flights one account while allowing bounded independent accounts", async () => {
    const repository = new FakeRepository([account(IDS[0]), account(IDS[1])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("r0"));
    vault.records.set(IDS[1], credential("r1"));
    let active = 0;
    let maximum = 0;
    const refreshMock = vi.fn(async (token: string) => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return Promise.resolve(success(token));
    });
    const client: OAuthRefreshClient = { refresh: refreshMock };
    const service = coordinator(repository, vault, client, new TestClock(), { maxConcurrent: 2 });
    const one = service.refresh(IDS[0]);
    const same = service.refresh(IDS[0]);
    const other = service.refresh(IDS[1]);
    expect(await Promise.all([one, same, other])).toHaveLength(3);
    expect(refreshMock).toHaveBeenCalledTimes(2);
    expect(maximum).toBe(2);
    await service.dispose();
  });

  it("atomically replaces credentials and reports only ephemeral access", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("old"));
    const service = coordinator(repository, vault, {
      refresh: vi.fn(() => Promise.resolve(success("old"))),
    });
    const result = await service.refresh(IDS[0]);
    expect(result).toMatchObject({ status: "refreshed", accessToken: "new-access-old" });
    expect(result).not.toHaveProperty("refreshToken");
    expect(vault.records.get(IDS[0])).toMatchObject({
      refreshToken: "old-rotated",
      tokenVersion: 2,
    });
    expect(repository.records.get(IDS[0])?.entity.status).toBe("ready");
    await service.dispose();
  });

  it("does not overwrite an imported credential while an old refresh is in flight", async () => {
    const existing = { ...account(IDS[0]), providerAccountId: "provider-0" };
    const repository = new FakeRepository([existing]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], { ...credential("R0"), accountId: "provider-0" });
    let refreshStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    let releaseRefresh!: () => void;
    const response = new Promise<ReturnType<typeof success>>((resolve) => {
      releaseRefresh = () => resolve(success("R0"));
    });
    const service = coordinator(repository, vault, {
      refresh: vi.fn(() => {
        refreshStarted();
        return response;
      }),
    });
    const enrollment = new AccountEnrollmentService({
      repository,
      vault,
      clock: new TestClock(),
    });

    const inFlight = service.refresh(IDS[0]);
    await started;
    await enrollment.importCredential({
      credential: {
        accessToken: "access-Rnew",
        refreshToken: "Rnew",
        expiresAt: "2026-07-22T01:00:00.000Z",
        accountId: "provider-0",
      },
      identity: {
        email: existing.email,
        normalizedEmail: existing.normalizedEmail,
        providerAccountId: "provider-0",
        confidence: "high",
        claimsVerified: false,
        source: "access-token",
        workspaces: [],
      },
      allowCredentialReplacement: true,
    });
    releaseRefresh();

    await expect(inFlight).resolves.toMatchObject({
      status: "cancelled",
      reason: "credential-changed",
    });
    expect(vault.records.get(IDS[0])).toMatchObject({
      accessToken: "access-Rnew",
      refreshToken: "Rnew",
      tokenVersion: 2,
    });
    await service.dispose();
    await enrollment.dispose();
  });

  it("does not let enrollment rollback restore a consumed refresh token", async () => {
    const existing = { ...account(IDS[0]), providerAccountId: "provider-0" };
    const repository = new FakeRepository([existing]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], { ...credential("R0"), accountId: "provider-0" });
    let refreshStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    let releaseRefresh!: () => void;
    const response = new Promise<ReturnType<typeof success>>((resolve) => {
      releaseRefresh = () => resolve(success("R0"));
    });
    const service = coordinator(repository, vault, {
      refresh: vi.fn(() => {
        refreshStarted();
        return response;
      }),
    });
    const enrollment = new AccountEnrollmentService({
      repository,
      vault,
      clock: new TestClock(),
    });
    let updateEntered!: () => void;
    const updating = new Promise<void>((resolve) => {
      updateEntered = resolve;
    });
    let releaseUpdate!: () => void;
    const updateGate = new Promise<void>((resolve) => {
      releaseUpdate = resolve;
    });
    repository.update = async () => {
      updateEntered();
      await updateGate;
      throw new Error("injected metadata failure");
    };

    const inFlight = service.refresh(IDS[0]);
    await started;
    const importing = enrollment.importCredential({
      credential: {
        accessToken: "access-Rnew",
        refreshToken: "Rnew",
        expiresAt: "2026-07-22T01:00:00.000Z",
        accountId: "provider-0",
      },
      identity: {
        email: existing.email,
        normalizedEmail: existing.normalizedEmail,
        providerAccountId: "provider-0",
        confidence: "high",
        claimsVerified: false,
        source: "access-token",
        workspaces: [],
      },
      allowCredentialReplacement: true,
    });
    const importFailure = expect(importing).rejects.toThrow("injected metadata failure");
    await updating;
    releaseRefresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vault.records.get(IDS[0])?.refreshToken).toBe("Rnew");
    releaseUpdate();

    await importFailure;
    await expect(inFlight).resolves.toMatchObject({ status: "refreshed" });
    expect(vault.records.get(IDS[0])?.refreshToken).toBe("R0-rotated");
    await service.dispose();
    await enrollment.dispose();
  });

  it("commits profile metadata carried by refreshed credentials", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], {
      ...credential("profile"),
      accountId: "provider-account",
    });
    const service = coordinator(repository, vault, {
      refresh: vi.fn(() =>
        Promise.resolve({
          ...success("profile"),
          idToken: jwt({
            email: `${IDS[0].slice(0, 4)}@example.com`,
            name: "Refreshed Name",
            sub: "provider-subject",
            "https://api.openai.com/auth": {
              chatgpt_account_id: "provider-account",
              chatgpt_plan_type: "plus",
            },
          }),
        }),
      ),
    });

    await expect(service.refresh(IDS[0])).resolves.toMatchObject({ status: "refreshed" });
    expect(repository.records.get(IDS[0])?.entity).toMatchObject({
      displayName: "Refreshed Name",
      plan: "plus",
      status: "ready",
    });
    await service.dispose();
  });

  it("maps permanent rejection to reauth without changing the vault", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    const before = credential("invalid");
    vault.records.set(IDS[0], before);
    const service = coordinator(repository, vault, {
      refresh: vi.fn(() =>
        Promise.reject(
          new OAuthRefreshClientError("invalid-grant", "Refresh token was rejected", 400, {
            responseBody: { error: "invalid_grant" },
          }),
        ),
      ),
    });
    const result = await service.refresh(IDS[0]);
    expect(result).toMatchObject({ status: "reauth-required", reason: "invalid-refresh-token" });
    expect(vault.records.get(IDS[0])).toEqual(before);
    expect(repository.records.get(IDS[0])?.entity).toMatchObject({
      status: "reauth-required",
      issue: {
        code: "refresh-rejected",
        httpStatus: 400,
        providerCode: "invalid_grant",
        source: "credential-refresh",
      },
    });
    await service.dispose();
  });

  it("uses bounded exponential backoff with jitter for transient failures", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("retry"));
    const sleeps: number[] = [];
    const client: OAuthRefreshClient = {
      refresh: vi.fn(() => Promise.reject(new OAuthRefreshClientError("transient", "temporary"))),
    };
    const service = coordinator(repository, vault, client, new TestClock(), {
      maxAttempts: 3,
      sleep: (delay) => {
        sleeps.push(delay);
        return Promise.resolve();
      },
    });
    const result = await service.refresh(IDS[0]);
    expect(result).toMatchObject({ status: "retry-scheduled", attempts: 3 });
    expect(sleeps).toEqual([100, 200]);
    expect(repository.records.get(IDS[0])?.entity.status).toBe("cooldown");
    expect(vault.records.get(IDS[0])?.refreshToken).toBe("retry");
    await service.dispose();
  });

  it("does not rapidly replay a refresh token after an ambiguous transport outcome", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("ambiguous"));
    const refresh = vi.fn(() =>
      Promise.reject(new OAuthRefreshClientError("ambiguous-outcome", "response was lost")),
    );
    const service = coordinator(repository, vault, { refresh }, new TestClock(), {
      maxAttempts: 3,
    });

    await expect(service.refresh(IDS[0])).resolves.toMatchObject({
      status: "retry-scheduled",
      attempts: 1,
      reason: "ambiguous-refresh-outcome",
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(vault.records.get(IDS[0])?.refreshToken).toBe("ambiguous");
    expect(repository.records.get(IDS[0])?.entity.status).toBe("cooldown");
    await service.dispose();
  });

  it("cancels queued work and never writes a credential after cancellation", async () => {
    const repository = new FakeRepository([account(IDS[0]), account(IDS[1])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("first"));
    vault.records.set(IDS[1], credential("second"));
    let release!: () => void;
    const client: OAuthRefreshClient = {
      refresh: vi.fn((token: string, signal?: AbortSignal) => {
        if (token === "first")
          return new Promise<ReturnType<typeof success>>((resolve) => {
            release = () => resolve(success(token));
            signal?.addEventListener("abort", () => resolve(success(token)), { once: true });
          });
        return Promise.resolve(success(token));
      }),
    };
    const service = coordinator(repository, vault, client, new TestClock(), { maxConcurrent: 1 });
    const first = service.refresh(IDS[0]);
    const second = service.refresh(IDS[1]);
    expect(service.cancel(IDS[1])).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await first;
    await expect(second).resolves.toMatchObject({ status: "cancelled" });
    expect(vault.records.get(IDS[1])?.accessToken).toBe("access-second");
    await service.dispose();
  });

  it("keeps the rotated credential when metadata remains unavailable", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    repository.failUpdates = true;
    const vault = new FakeVault();
    const before = credential("stable");
    vault.records.set(IDS[0], before);
    const service = coordinator(repository, vault, {
      refresh: vi.fn(() => Promise.resolve(success("stable"))),
    });
    await expect(service.refresh(IDS[0])).resolves.toMatchObject({ status: "refreshed" });
    expect(vault.records.get(IDS[0])).toMatchObject({
      accessToken: "new-access-stable",
      refreshToken: "stable-rotated",
      tokenVersion: 2,
    });
    expect(repository.records.get(IDS[0])?.revision).toBe(1);
    await service.dispose();
  });

  it("re-reads metadata after a concurrent account revision update", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    repository.conflictingUpdates = 1;
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("stable"));
    const service = coordinator(repository, vault, {
      refresh: vi.fn(() => Promise.resolve(success("stable"))),
    });

    await expect(service.refresh(IDS[0])).resolves.toMatchObject({ status: "refreshed" });
    expect(vault.records.get(IDS[0])).toMatchObject({
      refreshToken: "stable-rotated",
      tokenVersion: 2,
    });
    expect(repository.records.get(IDS[0])).toMatchObject({
      entity: { status: "ready" },
      revision: 3,
    });
    await service.dispose();
  });

  it("schedules only expiring enabled credentials", async () => {
    const repository = new FakeRepository([
      account(IDS[0]),
      { ...account(IDS[1]), enabled: false },
    ]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("soon", "2026-07-22T00:01:00.000Z"));
    vault.records.set(IDS[1], credential("disabled", "2026-07-22T00:01:00.000Z"));
    const refreshMock = vi.fn((token: string) => Promise.resolve(success(token)));
    const client = { refresh: refreshMock } satisfies OAuthRefreshClient;
    const service = coordinator(repository, vault, client, new TestClock(), {
      maxConcurrent: 1,
      expirySkewMs: 60_000,
    });
    const jobs = await service.refreshExpiring();
    expect(jobs).toHaveLength(1);
    await jobs[0];
    expect(refreshMock).toHaveBeenCalledTimes(1);
    await service.dispose();
  });

  it("does not leave work or vault writes after shutdown cancellation", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("shutdown"));
    const client: OAuthRefreshClient = {
      refresh: vi.fn((_token: string, signal?: AbortSignal) => {
        return new Promise<never>((_, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
        );
      }),
    };
    const service = coordinator(repository, vault, client, new TestClock(), {
      shutdownGraceMs: 100,
    });
    const work = service.refresh(IDS[0]);
    await service.dispose();
    await expect(work).resolves.toMatchObject({ status: "cancelled" });
    expect(service.activeCount).toBe(0);
    expect(vault.writes).toHaveLength(0);
  });

  it("rejects work beyond the configured queue capacity and times out stuck refreshes", async () => {
    const repository = new FakeRepository([account(IDS[0]), account(IDS[1])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("stuck-0"));
    vault.records.set(IDS[1], credential("stuck-1"));
    const client: OAuthRefreshClient = {
      refresh: vi.fn(
        (_token: string, signal?: AbortSignal) =>
          new Promise<never>((_, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
      ),
    };
    const service = coordinator(repository, vault, client, new TestClock(), {
      maxConcurrent: 1,
      maxPending: 0,
      refreshTimeoutMs: 10,
      shutdownGraceMs: 20,
    });
    const first = service.refresh(IDS[0]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(service.refresh(IDS[1])).resolves.toMatchObject({
      status: "queue-full",
    });
    await expect(first).resolves.toMatchObject({ status: "timed-out" });
    await service.dispose();
  });
});
