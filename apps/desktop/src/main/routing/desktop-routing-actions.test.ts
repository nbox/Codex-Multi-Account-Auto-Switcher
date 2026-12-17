import {
  accountId,
  type AccountId,
  type AccountRepository,
  type AutomaticRoutingPolicy,
  type AutomaticRoutingPolicyRepository,
  type ManagedAccount,
  type ManualPinRepository,
  type VersionedEntity,
} from "@codex-switcher/core";
import { describe, expect, it } from "vitest";

import { DesktopRoutingActions } from "./desktop-routing-actions.js";

const ID = accountId("00000000-0000-4000-8000-000000000081");
const ACCOUNT: ManagedAccount = {
  id: ID,
  email: "routing@example.com",
  normalizedEmail: "routing@example.com",
  status: "ready",
  enabled: true,
  manuallyPinned: false,
  routingPriority: 3,
  createdAt: "2026-07-22T00:00:00.000Z",
  updatedAt: "2026-07-22T00:00:00.000Z",
};

class MemoryAccounts implements AccountRepository {
  public list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([{ entity: ACCOUNT, revision: 0 }]);
  }
  public findById(id: AccountId): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(id === ID ? { entity: ACCOUNT, revision: 0 } : null);
  }
  public findByNormalizedEmail(): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(null);
  }
  public create(): Promise<VersionedEntity<ManagedAccount>> {
    return Promise.reject(new Error("not used"));
  }
  public update(): Promise<VersionedEntity<ManagedAccount>> {
    return Promise.reject(new Error("not used"));
  }
  public remove(): Promise<boolean> {
    return Promise.reject(new Error("not used"));
  }
}

class MemoryPins implements ManualPinRepository {
  pin: AccountId | null = null;
  updatedAt: string | null = null;
  public getGlobalManualPin(): Promise<AccountId | null> {
    return Promise.resolve(this.pin);
  }
  public setGlobalManualPin(pin: AccountId | null, updatedAt: string): Promise<void> {
    this.pin = pin;
    this.updatedAt = updatedAt;
    return Promise.resolve();
  }
}

class MemoryAutomaticPolicy implements AutomaticRoutingPolicyRepository {
  value: AutomaticRoutingPolicy = {
    strategy: "active-first",
    activeAccountId: ID,
    roundRobinCursorAccountId: null,
    updatedAt: "2026-07-22T00:00:00.000Z",
  };

  public get(): Promise<AutomaticRoutingPolicy> {
    return Promise.resolve(this.value);
  }

  public save(policy: AutomaticRoutingPolicy): Promise<void> {
    this.value = policy;
    return Promise.resolve();
  }
}

describe("DesktopRoutingActions", () => {
  it("switches between automatic and a persisted global pin", async () => {
    const pins = new MemoryPins();
    const actions = new DesktopRoutingActions({
      accounts: new MemoryAccounts(),
      manualPins: pins,
      clock: { now: () => new Date("2026-07-22T00:05:00.000Z") },
    });
    await expect(actions.status()).resolves.toEqual({
      apiVersion: 1,
      mode: "automatic",
      globalPinAccountId: null,
      automaticStrategy: "active-first",
      activeAccountId: null,
      accountPoolMode: "compatible",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 100,
      maxRetryAttemptsPerAccount: 5,
      recoveryTimeoutMs: 28_800_000,
      retryIntervalMs: 5_000,
      poolRetryIntervalMs: 60_000,
    });
    await expect(actions.setGlobalPin(ID)).resolves.toMatchObject({
      mode: "manual",
      globalPinAccountId: ID,
    });
    expect(pins.updatedAt).toBe("2026-07-22T00:05:00.000Z");
    await expect(actions.clearGlobalPin()).resolves.toMatchObject({
      mode: "automatic",
      globalPinAccountId: null,
    });
  });

  it("rejects a pin to an account that does not exist", async () => {
    const actions = new DesktopRoutingActions({
      accounts: new MemoryAccounts(),
      manualPins: new MemoryPins(),
      clock: { now: () => new Date() },
    });
    await expect(
      actions.setGlobalPin("00000000-0000-4000-8000-000000000099"),
    ).rejects.toMatchObject({ code: "ENTITY_NOT_FOUND" });
  });

  it("persists an automatic strategy without silently clearing a manual pin", async () => {
    const pins = new MemoryPins();
    pins.pin = ID;
    const automaticPolicy = new MemoryAutomaticPolicy();
    const actions = new DesktopRoutingActions({
      accounts: new MemoryAccounts(),
      manualPins: pins,
      automaticPolicy,
      clock: { now: () => new Date("2026-07-22T00:05:00.000Z") },
    });

    await expect(actions.setAutomaticStrategy("round-robin")).resolves.toMatchObject({
      mode: "manual",
      globalPinAccountId: ID,
      automaticStrategy: "round-robin",
      activeAccountId: ID,
    });
    expect(automaticPolicy.value).toEqual({
      strategy: "round-robin",
      activeAccountId: ID,
      roundRobinCursorAccountId: null,
      accountPoolMode: "compatible",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 100,
      maxRetryAttemptsPerAccount: 5,
      recoveryTimeoutMs: 28_800_000,
      retryIntervalMs: 5_000,
      poolRetryIntervalMs: 60_000,
      updatedAt: "2026-07-22T00:05:00.000Z",
    });
    expect(pins.pin).toBe(ID);
  });

  it("round-trips long-lived recovery preferences", async () => {
    const automaticPolicy = new MemoryAutomaticPolicy();
    const actions = new DesktopRoutingActions({
      accounts: new MemoryAccounts(),
      manualPins: new MemoryPins(),
      automaticPolicy,
      clock: { now: () => new Date("2026-07-22T00:05:00.000Z") },
    });

    await actions.setAutomaticPreferences({
      accountPoolMode: "compatible",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 3000,
      maxRetryAttemptsPerAccount: 10,
      recoveryTimeoutMs: 28_800_000,
      retryIntervalMs: 15_000,
      poolRetryIntervalMs: 60_000,
    });

    await expect(actions.status()).resolves.toMatchObject({
      maxRetryAttempts: 3000,
      maxRetryAttemptsPerAccount: 10,
      recoveryTimeoutMs: 28_800_000,
      retryIntervalMs: 15_000,
    });
  });
});
