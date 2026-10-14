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
import { withCredentialMutationLock } from "../accounts/credential-mutation-lock.js";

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function coordinator(
  repository: FakeRepository,
  vault: FakeVault,
  client: OAuthRefreshClient,
  clock: Clock = new TestClock(),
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
  it("ignores a refresh rejection after the credential or initiating row has changed", async () => {
    for (const replaceCredential of [false, true]) {
      const repository = new FakeRepository([account(IDS[0])]);
      const vault = new FakeVault();
      vault.records.set(IDS[0], credential("old-fixture"));
      let reject!: (error: Error) => void;
      const refresh = vi.fn(
        () =>
          new Promise<ReturnType<typeof success>>((_, failure) => {
            reject = failure;
          }),
      );
      const service = coordinator(repository, vault, { refresh });
      const pending = service.refresh(IDS[0]);
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      if (replaceCredential) await vault.put(IDS[0], credential("new-fixture"));
      const current = { ...account(IDS[0]), displayName: "New fixture state" };
      await repository.update(current, 1);
      reject(new OAuthRefreshClientError("invalid-grant", "old fixture"));
      await expect(pending).resolves.toMatchObject({
        status: "cancelled",
        reason: "observation-obsolete",
      });
      expect(repository.records.get(IDS[0])).toEqual({ entity: current, revision: 2 });
      await service.dispose();
    }
  });

  it("does not let an old credential success clear a newly recorded same-source blocker", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("fixture"));
    const response = deferred<ReturnType<typeof success>>();
    const refresh = vi.fn(() => response.promise);
    const service = coordinator(repository, vault, { refresh });
    const pending = service.refresh(IDS[0]);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    const issue = {
      code: "refresh-rejected" as const,
      source: "credential-refresh" as const,
      observedAt: "2026-07-22T00:01:00.000Z",
    };
    await repository.update({ ...account(IDS[0], "reauth-required"), issue }, 1);
    response.resolve(success("fixture"));
    await expect(pending).resolves.toMatchObject({ status: "refreshed" });
    expect(vault.records.get(IDS[0])?.refreshToken).toBe("fixture-rotated");
    expect(repository.records.get(IDS[0])?.entity).toMatchObject({
      status: "reauth-required",
      issue,
    });
    await service.dispose();
  });

  it("preserves an original attention cause through every failed credential refresh", async () => {
    const original = {
      ...account(IDS[0], "reauth-required"),
      issue: {
        code: "refresh-rejected" as const,
        source: "credential-refresh" as const,
        observedAt: "2026-07-22T00:00:00.000Z",
        httpStatus: 400,
        providerCode: "refresh_token_invalidated",
      },
    };
    const repository = new FakeRepository([original]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("fixture"));
    let kind: ConstructorParameters<typeof OAuthRefreshClientError>[0] = "transient";
    const service = coordinator(
      repository,
      vault,
      {
        refresh: vi.fn(() => Promise.reject(new OAuthRefreshClientError(kind, "fixture"))),
      },
      new TestClock(),
      { sleep: () => Promise.resolve() },
    );
    for (kind of ["transient", "ambiguous-outcome", "protocol", "invalid-grant"] as const) {
      await service.refresh(IDS[0]);
      expect(repository.records.get(IDS[0])?.entity).toEqual(original);
    }
    await service.dispose();
  });

  it.each(["credential-refresh", "quota-refresh", "account-check"] as const)(
    "repairs only a matching %s attention cause after committing a credential chain",
    async (source) => {
      const original = {
        ...account(IDS[0], "error"),
        issue: {
          code: "response-invalid" as const,
          source,
          observedAt: "2026-07-22T00:00:00.000Z",
        },
      };
      const repository = new FakeRepository([original]);
      const vault = new FakeVault();
      vault.records.set(IDS[0], credential("fixture"));
      const service = coordinator(repository, vault, {
        refresh: vi.fn(() => Promise.resolve(success("fixture"))),
      });
      await expect(service.refresh(IDS[0])).resolves.toMatchObject({ status: "refreshed" });
      expect(vault.records.get(IDS[0])?.refreshToken).toBe("fixture-rotated");
      const updated = repository.records.get(IDS[0])!.entity;
      if (source === "credential-refresh") {
        expect(updated.status).toBe("ready");
        expect(updated).not.toHaveProperty("issue");
      } else expect(updated).toMatchObject({ status: original.status, issue: original.issue });
      await service.dispose();
    },
  );

  it("does not reactivate an account disabled during credential refresh", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("fixture"));
    const response = deferred<ReturnType<typeof success>>();
    const refresh = vi.fn(() => response.promise);
    const service = coordinator(repository, vault, { refresh });
    const pending = service.refresh(IDS[0]);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    await repository.update({ ...account(IDS[0], "disabled"), enabled: false }, 1);
    response.resolve(success("fixture"));
    await pending;
    expect(repository.records.get(IDS[0])?.entity).toMatchObject({
      enabled: false,
      status: "disabled",
    });
    await service.dispose();
  });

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

  it("temporarily admits only the verified restore account and closes the permit on failure", async () => {
    const repository = new FakeRepository([account(IDS[0]), account(IDS[1])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("inactive"));
    vault.records.set(IDS[1], credential("native"));
    const refresh = vi.fn((token: string) => Promise.resolve(success(token)));
    const service = coordinator(repository, vault, { refresh }, new TestClock(), {
      mayRefresh: () => false,
    });

    await expect(service.refresh(IDS[0])).resolves.toMatchObject({
      status: "cancelled",
      reason: "native-codex-owned",
    });
    await expect(
      service.withNativeRestoreRefreshAdmission(IDS[0], async () => {
        await expect(service.refresh(IDS[1])).resolves.toMatchObject({
          status: "cancelled",
          reason: "native-codex-owned",
        });
        await expect(service.refresh(IDS[0])).resolves.toMatchObject({ status: "refreshed" });
        throw new Error("restore failed later");
      }),
    ).rejects.toThrow("restore failed later");
    await expect(service.refresh(IDS[0])).resolves.toMatchObject({
      status: "cancelled",
      reason: "native-codex-owned",
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(vault.records.get(IDS[1])?.refreshToken).toBe("native");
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

  it("prevents an already-started scheduled cycle from admitting work after the barrier freezes", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("scheduled"));
    const listed = deferred<void>();
    const releaseList = deferred<readonly VersionedEntity<ManagedAccount>[]>();
    vi.spyOn(repository, "list").mockImplementation(() => {
      listed.resolve();
      return releaseList.promise;
    });
    const refresh = vi.fn((token: string) => Promise.resolve(success(token)));
    const service = coordinator(repository, vault, { refresh });

    service.start();
    await listed.promise;
    const releaseBarrier = await service.acquireTransitionBarrier();
    expect(service.admissionFrozen).toBe(true);
    releaseList.resolve([...repository.records.values()]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refresh).not.toHaveBeenCalled();
    expect(service.activeCount).toBe(0);
    releaseBarrier();
    service.stop();
    await service.dispose();
  });

  it("blocks new refreshes while draining previously accepted running and queued work", async () => {
    const repository = new FakeRepository([account(IDS[0]), account(IDS[1])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("first"));
    vault.records.set(IDS[1], credential("second"));
    const firstStarted = deferred<void>();
    const firstResponse = deferred<ReturnType<typeof success>>();
    const refresh = vi.fn((token: string) => {
      if (token === "first") {
        firstStarted.resolve();
        return firstResponse.promise;
      }
      return Promise.resolve(success(token));
    });
    const barrierStates: string[] = [];
    const service = coordinator(repository, vault, { refresh }, new TestClock(), {
      maxConcurrent: 1,
      onTransitionBarrierStateChanged: (state) => barrierStates.push(state),
    });
    const first = service.refresh(IDS[0]);
    const second = service.refresh(IDS[1]);
    await firstStarted.promise;
    let drained = false;
    const barrier = service.acquireTransitionBarrier().then((release) => {
      drained = true;
      return release;
    });
    expect(service.admissionFrozen).toBe(true);
    expect(service.transitionBarrierState).toBe("draining");
    await expect(service.refresh(IDS[0])).resolves.toMatchObject({
      status: "cancelled",
      reason: "transition-in-progress",
    });
    expect(drained).toBe(false);
    firstResponse.resolve(success("first"));
    await Promise.all([first, second]);
    const releaseBarrier = await barrier;
    expect(drained).toBe(true);
    expect(service.transitionBarrierState).toBe("frozen");
    expect(refresh).toHaveBeenCalledTimes(2);
    releaseBarrier();
    expect(service.admissionFrozen).toBe(false);
    expect(barrierStates).toEqual(["draining", "frozen", "idle"]);
    await service.dispose();
  });

  it("waits for a late vault write even after the caller observes a refresh timeout", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("late"));
    const putStarted = deferred<void>();
    const releasePut = deferred<void>();
    const originalPut = vault.put.bind(vault);
    vi.spyOn(vault, "put").mockImplementation(async (id, value) => {
      putStarted.resolve();
      await releasePut.promise;
      await originalPut(id, value);
    });
    const service = coordinator(
      repository,
      vault,
      { refresh: vi.fn(() => Promise.resolve(success("late"))) },
      new TestClock(),
      { refreshTimeoutMs: 10 },
    );
    const work = service.refresh(IDS[0]);
    await putStarted.promise;
    await expect(work).resolves.toMatchObject({ status: "timed-out" });
    let drained = false;
    const barrier = service.acquireTransitionBarrier(200).then((release) => {
      drained = true;
      return release;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    expect(service.activeCount).toBe(1);
    releasePut.resolve();
    const releaseBarrier = await barrier;
    expect(vault.records.get(IDS[0])?.refreshToken).toBe("late-rotated");
    expect(service.activeCount).toBe(0);
    releaseBarrier();
    await service.dispose();
  });

  it("commits a rotated token after timing out while waiting for the credential lock", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("locked"));
    const lockHeld = deferred<void>();
    const releaseLock = deferred<void>();
    const holder = withCredentialMutationLock(vault, IDS[0], async () => {
      lockHeld.resolve();
      await releaseLock.promise;
    });
    await lockHeld.promise;

    const responseReceived = deferred<void>();
    const clock: Clock = {
      now: () => {
        responseReceived.resolve();
        return new Date("2026-07-22T00:00:00.000Z");
      },
    };
    const service = coordinator(
      repository,
      vault,
      { refresh: vi.fn(() => Promise.resolve(success("locked"))) },
      clock,
      { refreshTimeoutMs: 10 },
    );
    const work = service.refresh(IDS[0]);
    await responseReceived.promise;
    await expect(work).resolves.toMatchObject({ status: "timed-out" });
    expect(vault.records.get(IDS[0])?.refreshToken).toBe("locked");

    let drained = false;
    const barrier = service.acquireTransitionBarrier(200).then((release) => {
      drained = true;
      return release;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    expect(service.activeCount).toBe(1);

    releaseLock.resolve();
    await holder;
    const releaseBarrier = await barrier;
    expect(vault.records.get(IDS[0])?.refreshToken).toBe("locked-rotated");
    expect(service.activeCount).toBe(0);
    releaseBarrier();
    await service.dispose();
  });

  it("rejects a transition when underlying refresh work will not drain", async () => {
    const repository = new FakeRepository([account(IDS[0])]);
    const vault = new FakeVault();
    vault.records.set(IDS[0], credential("slow"));
    const started = deferred<void>();
    const response = deferred<ReturnType<typeof success>>();
    const service = coordinator(repository, vault, {
      refresh: vi.fn(() => {
        started.resolve();
        return response.promise;
      }),
    });
    const work = service.refresh(IDS[0]);
    await started.promise;
    await expect(service.acquireTransitionBarrier(5)).rejects.toMatchObject({
      code: "TRANSITION_DRAIN_TIMEOUT",
    });
    expect(service.admissionFrozen).toBe(false);
    response.resolve(success("slow"));
    await work;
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
