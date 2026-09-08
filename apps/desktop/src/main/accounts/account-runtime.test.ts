import {
  accountId,
  type AccountId,
  type AccountRepository,
  type AutomaticRoutingPolicy,
  type AutomaticRoutingPolicyRepository,
  type Clock,
  type ManagedAccount,
  type ManualPinRepository,
  type QuotaSnapshotRepository,
} from "@codex-switcher/core";
import type { RoutingEventSink } from "@codex-switcher/router";
import { describe, expect, it, vi } from "vitest";

import { createQuotaRefreshProbe, DesktopRouterAccountSelector } from "./account-runtime.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000741");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000742");

function managedAccount(id: AccountId, plan?: string): ManagedAccount {
  return {
    id,
    email: `${id}@example.com`,
    normalizedEmail: `${id}@example.com`,
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    createdAt: "2026-07-23T00:00:00.000Z",
    updatedAt: "2026-07-23T00:00:00.000Z",
    ...(plan === undefined ? {} : { plan }),
  };
}

describe("account runtime protocol features", () => {
  it("disables the fragile quota endpoint without touching a credential", async () => {
    const clock: Clock = { now: () => new Date("2026-07-23T00:00:00.000Z") };
    const probe = createQuotaRefreshProbe(clock, false);

    await expect(
      probe.probe({
        accountId: accountId("00000000-0000-4000-8000-000000000741"),
        providerAccountId: "provider-account",
        accessToken: "must-not-be-sent",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      kind: "no-data",
      message: "Quota probing is disabled by the compatibility feature profile",
    });
  });

  it("keeps active-first stable until a real failure opens the account circuit", async () => {
    let policy: AutomaticRoutingPolicy = {
      strategy: "active-first",
      activeAccountId: ACCOUNT_A,
      roundRobinCursorAccountId: null,
      updatedAt: "2026-07-23T00:00:00.000Z",
    };
    const records = [managedAccount(ACCOUNT_A), managedAccount(ACCOUNT_B)];
    const repository: AccountRepository = {
      list: () => Promise.resolve(records.map((entity) => ({ entity, revision: 0 }))),
      findById: () => Promise.resolve(null),
      findByNormalizedEmail: () => Promise.resolve(null),
      create: () => Promise.reject(new Error("not used")),
      update: () => Promise.reject(new Error("not used")),
      remove: () => Promise.reject(new Error("not used")),
    };
    const manualPins: ManualPinRepository = {
      getGlobalManualPin: () => Promise.resolve(null),
      setGlobalManualPin: () => Promise.resolve(),
    };
    const quotaSnapshots = {
      latestForAccount: () => Promise.resolve(null),
      save: () => Promise.resolve(),
    } as QuotaSnapshotRepository;
    const automaticPolicy: AutomaticRoutingPolicyRepository = {
      get: () => Promise.resolve(policy),
      save: (next) => {
        policy = next;
        return Promise.resolve();
      },
    };
    const append = vi.fn<RoutingEventSink["append"]>().mockResolvedValue(undefined);
    const clock: Clock = { now: () => new Date("2026-07-23T00:00:00.000Z") };
    const selector = new DesktopRouterAccountSelector(
      repository,
      manualPins,
      quotaSnapshots,
      automaticPolicy,
      { append },
      clock,
    );
    const signal = new AbortController().signal;

    await expect(
      selector.select({ requestId: "request-a", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_A });
    selector.recordFailure({
      requestId: "request-a",
      accountId: ACCOUNT_A,
      reason: "rate-limit",
      cooldownMs: 60_000,
    });
    await expect(
      selector.select({ requestId: "request-b", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
    await selector.recordAccepted({
      requestId: "00000000-0000-4000-8000-000000000743",
      accountId: ACCOUNT_B,
      responseStatus: 200,
    });

    expect(policy.activeAccountId).toBe(ACCOUNT_B);
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "active-account-changed",
        accountId: ACCOUNT_B,
        reasonCode: "confirmed-account-transition",
      }),
    );
  });

  it("filters by paid pool and confirmed model access before applying the strategy", async () => {
    const policy: AutomaticRoutingPolicy = {
      strategy: "active-first",
      activeAccountId: ACCOUNT_A,
      roundRobinCursorAccountId: null,
      accountPoolMode: "paid",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 6,
      updatedAt: "2026-07-23T00:00:00.000Z",
    };
    const records = [managedAccount(ACCOUNT_A, "free"), managedAccount(ACCOUNT_B, "plus")];
    const repository: AccountRepository = {
      list: () => Promise.resolve(records.map((entity) => ({ entity, revision: 0 }))),
      findById: () => Promise.resolve(null),
      findByNormalizedEmail: () => Promise.resolve(null),
      create: () => Promise.reject(new Error("not used")),
      update: () => Promise.reject(new Error("not used")),
      remove: () => Promise.reject(new Error("not used")),
    };
    const selector = new DesktopRouterAccountSelector(
      repository,
      {
        getGlobalManualPin: () => Promise.resolve(null),
        setGlobalManualPin: () => Promise.resolve(),
      },
      {
        latestForAccount: () => Promise.resolve(null),
        save: () => Promise.resolve(),
      },
      { get: () => Promise.resolve(policy), save: () => Promise.resolve() },
      { append: () => Promise.resolve() },
      { now: () => new Date("2026-07-23T00:00:00.000Z") },
      {
        access: (id, model) =>
          Promise.resolve(
            id === ACCOUNT_B && model === "gpt-6-astra" ? "supported" : "unsupported",
          ),
        recordUnsupported: () => Promise.resolve(),
      },
    );

    await expect(
      selector.select({
        requestId: "request-model-aware",
        model: "gpt-6-astra",
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
  });

  it("fails closed when strict compatibility has no confirmed account", async () => {
    const policy: AutomaticRoutingPolicy = {
      strategy: "active-first",
      activeAccountId: ACCOUNT_A,
      roundRobinCursorAccountId: null,
      accountPoolMode: "compatible",
      requireModelCompatibility: true,
      updatedAt: "2026-07-23T00:00:00.000Z",
    };
    const record = managedAccount(ACCOUNT_A, "plus");
    const selector = new DesktopRouterAccountSelector(
      {
        list: () => Promise.resolve([{ entity: record, revision: 0 }]),
        findById: () => Promise.resolve(null),
        findByNormalizedEmail: () => Promise.resolve(null),
        create: () => Promise.reject(new Error("not used")),
        update: () => Promise.reject(new Error("not used")),
        remove: () => Promise.reject(new Error("not used")),
      },
      {
        getGlobalManualPin: () => Promise.resolve(null),
        setGlobalManualPin: () => Promise.resolve(),
      },
      { latestForAccount: () => Promise.resolve(null), save: () => Promise.resolve() },
      { get: () => Promise.resolve(policy), save: () => Promise.resolve() },
      { append: () => Promise.resolve() },
      { now: () => new Date("2026-07-23T00:00:00.000Z") },
      {
        access: () => Promise.resolve("unknown"),
        recordUnsupported: () => Promise.resolve(),
      },
    );

    await expect(
      selector.select({
        requestId: "request-unknown-model",
        model: "gpt-6-astra",
        signal: new AbortController().signal,
      }),
    ).resolves.toBeNull();
  });
});
