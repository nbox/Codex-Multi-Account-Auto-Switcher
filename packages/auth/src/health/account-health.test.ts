import { describe, expect, it, vi } from "vitest";

import {
  accountId,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";

import {
  AccountHealthProbeError,
  AccountHealthService,
  type AccountHealthProbe,
} from "./account-health.js";
import type {
  OAuthCredentialVaultPort,
  OAuthStoredCredential,
} from "../accounts/account-enrollment.js";

type ProbeInput = Parameters<AccountHealthProbe["probe"]>[0];

const ID_A = accountId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const ID_B = accountId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");

class TestClock implements Clock {
  #value = new Date("2026-07-22T00:00:00.000Z");
  now(): Date {
    return new Date(this.#value);
  }
  advance(ms: number): void {
    this.#value = new Date(this.#value.getTime() + ms);
  }
}

function managed(id: typeof ID_A, enabled = true): ManagedAccount {
  const timestamp = "2026-07-22T00:00:00.000Z";
  return {
    id,
    email: `${id.slice(0, 4)}@example.com`,
    normalizedEmail: `${id.slice(0, 4)}@example.com`,
    status: "unknown",
    enabled,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function stored(accessToken: string): OAuthStoredCredential {
  return {
    accessToken,
    refreshToken: `refresh-${accessToken}`,
    expiresAt: "2026-07-22T01:00:00.000Z",
    tokenVersion: 1,
  };
}

class FakeRepository implements AccountRepository {
  readonly records = new Map<string, VersionedEntity<ManagedAccount>>();
  failUpdates = false;
  constructor(accounts: readonly ManagedAccount[]) {
    for (const entity of accounts) this.records.set(entity.id, { entity, revision: 1 });
  }
  list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([...this.records.values()]);
  }
  findById(id: typeof ID_A): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }
  findByNormalizedEmail(): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(null);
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
    if (this.failUpdates) return Promise.reject(new Error("metadata conflict"));
    const current = this.records.get(entity.id);
    if (current === undefined || current.revision !== expectedRevision)
      return Promise.reject(new Error("metadata conflict"));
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
  get(id: typeof ID_A): Promise<OAuthStoredCredential | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }
  put(id: typeof ID_A, value: OAuthStoredCredential): Promise<void> {
    this.records.set(id, value);
    return Promise.resolve();
  }
  remove(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

function service(
  repository: FakeRepository,
  vault: FakeVault,
  probe: AccountHealthProbe,
  clock = new TestClock(),
  options: Partial<ConstructorParameters<typeof AccountHealthService>[0]> = {},
): AccountHealthService {
  return new AccountHealthService({ repository, vault, probe, clock, ...options });
}

describe("AccountHealthService", () => {
  it("tests an account through the injected main-process probe and stores only health metadata", async () => {
    const repository = new FakeRepository([managed(ID_A)]);
    const vault = new FakeVault();
    vault.records.set(ID_A, stored("access-a"));
    const probe = {
      probe: vi.fn(({ accessToken }: { accessToken: string }) => {
        expect(accessToken).toBe("access-a");
        return Promise.resolve();
      }),
    } satisfies AccountHealthProbe;
    const health = service(repository, vault, probe);
    const result = await health.testAccount(ID_A);
    expect(result).toMatchObject({ accountId: ID_A, status: "healthy" });
    expect(result).not.toHaveProperty("accessToken");
    expect(repository.records.get(ID_A)?.entity.status).toBe("ready");
    expect(repository.records.get(ID_A)?.entity.lastSuccessfulRequestAt).toBe(
      "2026-07-22T00:00:00.000Z",
    );
    await health.dispose();
  });

  it("marks missing credentials as reauthentication-required", async () => {
    const repository = new FakeRepository([managed(ID_A)]);
    const health = service(repository, new FakeVault(), { probe: vi.fn() });
    await expect(health.testAccount(ID_A)).resolves.toMatchObject({ status: "missing-credential" });
    expect(repository.records.get(ID_A)?.entity.status).toBe("reauth-required");
    await health.dispose();
  });

  it("maps authentication probe failures to reauthentication without leaking provider details", async () => {
    const repository = new FakeRepository([managed(ID_A)]);
    const vault = new FakeVault();
    vault.records.set(ID_A, stored("access-a"));
    const health = service(repository, vault, {
      probe: vi.fn(() =>
        Promise.reject(new AccountHealthProbeError("auth", "provider body hidden")),
      ),
    });
    const result = await health.testAccount(ID_A);
    expect(result).toMatchObject({ status: "reauth-required", reason: "probe-auth-failure" });
    expect(result).not.toHaveProperty("provider body hidden");
    expect(repository.records.get(ID_A)?.entity.status).toBe("reauth-required");
    await health.dispose();
  });

  it("marks transient probe failures degraded and preserves credentials", async () => {
    const repository = new FakeRepository([{ ...managed(ID_A), status: "ready" }]);
    const vault = new FakeVault();
    vault.records.set(ID_A, stored("access-a"));
    const health = service(repository, vault, {
      probe: vi.fn(() =>
        Promise.reject(new AccountHealthProbeError("network", "network unavailable")),
      ),
    });
    await expect(health.testAccount(ID_A)).resolves.toMatchObject({
      status: "degraded",
      reason: "probe-network-failure",
    });
    expect(repository.records.get(ID_A)?.entity.status).toBe("cooldown");
    expect(vault.records.get(ID_A)?.accessToken).toBe("access-a");
    await health.dispose();
  });

  it("single-flights one account and bounds independent health tests", async () => {
    const repository = new FakeRepository([
      managed(ID_A),
      { ...managed(ID_B), email: "b@example.com", normalizedEmail: "b@example.com" },
    ]);
    const vault = new FakeVault();
    vault.records.set(ID_A, stored("access-a"));
    vault.records.set(ID_B, stored("access-b"));
    let release!: () => void;
    let calls = 0;
    const probe: AccountHealthProbe = {
      probe: vi.fn(({ accountId: id, signal }: ProbeInput) => {
        calls += 1;
        if (id === ID_A)
          return new Promise<void>((resolve) => {
            release = resolve;
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        return Promise.resolve();
      }),
    };
    const health = service(repository, vault, probe, new TestClock(), { maxConcurrent: 1 });
    const first = health.testAccount(ID_A);
    const same = health.testAccount(ID_A);
    const other = health.testAccount(ID_B);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([first, same, other]);
    expect(calls).toBe(2);
    await health.dispose();
  });

  it("returns a bounded timeout result and cancels the probe", async () => {
    const repository = new FakeRepository([managed(ID_A)]);
    const vault = new FakeVault();
    vault.records.set(ID_A, stored("access-a"));
    const probe: AccountHealthProbe = {
      probe: vi.fn(() => new Promise<void>(() => undefined)),
    };
    const health = service(repository, vault, probe, new TestClock(), { timeoutMs: 5 });
    await expect(health.testAccount(ID_A)).resolves.toMatchObject({
      status: "degraded",
      reason: "timeout",
    });
    await health.dispose();
  });

  it("tests only enabled accounts in a batch", async () => {
    const repository = new FakeRepository([
      managed(ID_A),
      {
        ...managed(ID_B, false),
        email: "b@example.com",
        normalizedEmail: "b@example.com",
      },
    ]);
    const vault = new FakeVault();
    vault.records.set(ID_A, stored("access-a"));
    const probeMock = vi.fn(() => Promise.resolve());
    const probe = { probe: probeMock } satisfies AccountHealthProbe;
    const health = service(repository, vault, probe);
    const jobs = await health.testAll();
    expect(jobs).toHaveLength(1);
    await jobs[0];
    expect(probeMock).toHaveBeenCalledTimes(1);
    await health.dispose();
  });

  it("resolves queued work as cancelled during shutdown", async () => {
    const repository = new FakeRepository([
      managed(ID_A),
      { ...managed(ID_B), email: "b@example.com", normalizedEmail: "b@example.com" },
    ]);
    const vault = new FakeVault();
    vault.records.set(ID_A, stored("access-a"));
    vault.records.set(ID_B, stored("access-b"));
    const probe: AccountHealthProbe = {
      probe: vi.fn(() => new Promise<void>(() => undefined)),
    };
    const health = service(repository, vault, probe, new TestClock(), {
      maxConcurrent: 1,
      shutdownGraceMs: 5,
    });
    const first = health.testAccount(ID_A);
    const second = health.testAccount(ID_B);
    await health.dispose();
    await expect(second).resolves.toMatchObject({ status: "cancelled", reason: "shutdown" });
    await expect(first).resolves.toMatchObject({ status: "cancelled" });
  });
});
