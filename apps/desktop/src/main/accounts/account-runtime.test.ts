import {
  accountId,
  type AccountId,
  type AccountQuotaSnapshot,
  type AccountRepository,
  type AutomaticRoutingPolicy,
  type AutomaticRoutingPolicyRepository,
  type Clock,
  type ManagedAccount,
  type ManualPinRepository,
  type QuotaSnapshotRepository,
} from "@codex-switcher/core";
import {
  createAccountAwareResponsesHandler,
  SessionAffinitySelector,
  SessionAffinityStore,
  type AccountUpstreamPort,
  type ResponsesProxyRequest,
  type RoutingEventSink,
} from "@codex-switcher/router";
import { describe, expect, it, vi } from "vitest";

import { createQuotaRefreshProbe, DesktopRouterAccountSelector } from "./account-runtime.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000741");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000742");

function managedAccount(
  id: AccountId,
  plan?: string,
  routingPriority: ManagedAccount["routingPriority"] = 3,
): ManagedAccount {
  return {
    id,
    email: `${id}@example.com`,
    normalizedEmail: `${id}@example.com`,
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    routingPriority,
    createdAt: "2026-07-23T00:00:00.000Z",
    updatedAt: "2026-07-23T00:00:00.000Z",
    ...(plan === undefined ? {} : { plan }),
  };
}

describe("account runtime protocol features", () => {
  it.each(["close", "abort"])(
    "does not continue quota/account selection after %s interrupts model discovery",
    async (action) => {
      const list = vi
        .fn<AccountRepository["list"]>()
        .mockResolvedValue([{ entity: managedAccount(ACCOUNT_A), revision: 0 }]);
      const repository: AccountRepository = {
        list,
        findById: () => Promise.resolve(null),
        findByNormalizedEmail: () => Promise.resolve(null),
        create: () => Promise.reject(new Error("unused")),
        update: () => Promise.reject(new Error("unused")),
        remove: () => Promise.reject(new Error("unused")),
      };
      const latestForAccount = vi
        .fn<QuotaSnapshotRepository["latestForAccount"]>()
        .mockResolvedValue(null);
      let release!: () => void;
      const access = vi.fn(
        () =>
          new Promise<"supported">((resolve) => {
            release = () => resolve("supported");
          }),
      );
      const selector = new DesktopRouterAccountSelector(
        repository,
        {
          getGlobalManualPin: () => Promise.resolve(null),
          setGlobalManualPin: () => Promise.resolve(),
        },
        { latestForAccount, save: () => Promise.resolve() },
        {
          get: () =>
            Promise.resolve({
              strategy: "quota-aware",
              activeAccountId: null,
              roundRobinCursorAccountId: null,
              updatedAt: "2026-07-23T00:00:00.000Z",
            }),
          save: () => Promise.resolve(),
        },
        { append: () => Promise.resolve() },
        { now: () => new Date("2026-07-23T00:00:00.000Z") },
        { access, recordUnsupported: () => Promise.resolve() },
      );
      const controller = new AbortController();
      const pending = selector.select({
        requestId: "shutdown-discovery",
        model: "gpt-fixture",
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(access).toHaveBeenCalledOnce());
      if (action === "close") selector.close();
      else controller.abort();
      release();
      await expect(pending).resolves.toBeNull();
      expect(latestForAccount).not.toHaveBeenCalled();
      expect(list).toHaveBeenCalledOnce();
      if (action === "close") {
        await expect(
          selector.select({
            requestId: "after-close",
            model: "gpt-fixture",
            signal: new AbortController().signal,
          }),
        ).resolves.toBeNull();
        expect(list).toHaveBeenCalledOnce();
      }
    },
  );

  it("uses the native interface account last, but preserves pins and its capacity reserve", async () => {
    const records = [managedAccount(ACCOUNT_A, "plus", 1), managedAccount(ACCOUNT_B, "plus", 5)];
    let globalPin: AccountId | null = null;
    let remaining = 50;
    const selector = new DesktopRouterAccountSelector(
      {
        list: () => Promise.resolve(records.map((entity) => ({ entity, revision: 0 }))),
        findById: () => Promise.resolve(null),
        findByNormalizedEmail: () => Promise.resolve(null),
        create: () => Promise.reject(new Error("not used")),
        update: () => Promise.reject(new Error("not used")),
        remove: () => Promise.reject(new Error("not used")),
      },
      {
        getGlobalManualPin: () => Promise.resolve(globalPin),
        setGlobalManualPin: () => Promise.resolve(),
      },
      {
        latestForAccount: (id) =>
          Promise.resolve({
            accountId: id,
            modelFamily: "gpt-5",
            windows: [
              {
                kind: "weekly",
                usedPercent: 100 - remaining,
                remainingPercent: remaining,
                observedAt: "2026-07-23T00:00:00.000Z",
                source: "upstream",
                confidence: "exact",
              },
            ],
            capturedAt: "2026-07-23T00:00:00.000Z",
            staleAfter: "2026-07-23T01:00:00.000Z",
          }),
        save: () => Promise.resolve(),
      },
      {
        get: () =>
          Promise.resolve({
            strategy: "active-first",
            activeAccountId: ACCOUNT_B,
            roundRobinCursorAccountId: null,
            updatedAt: "2026-07-23T00:00:00.000Z",
          }),
        save: () => Promise.resolve(),
      },
      { append: () => Promise.resolve() },
      { now: () => new Date("2026-07-23T00:00:00.000Z") },
      undefined,
      undefined,
      undefined,
      () => ACCOUNT_B,
    );
    const signal = new AbortController().signal;
    await expect(
      selector.select({ requestId: "new", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_A });
    selector.recordFailure({
      requestId: "new",
      accountId: ACCOUNT_A,
      reason: "rate-limit",
      cooldownMs: 60_000,
    });
    await expect(
      selector.select({ requestId: "fallback", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
    remaining = 8;
    await expect(
      selector.select({ requestId: "reserve", model: "gpt-5", signal }),
    ).resolves.toBeNull();
    expect(selector.takeUnavailableReason("reserve")).toBe("interface-capacity-reserve");
    remaining = 0;
    await expect(
      selector.select({ requestId: "empty-reserve", model: "gpt-5", signal }),
    ).resolves.toBeNull();
    expect(selector.takeUnavailableState("empty-reserve")).toMatchObject({ quotaExhausted: true });
    remaining = 8;
    globalPin = ACCOUNT_B;
    await expect(
      selector.select({ requestId: "pin", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
    globalPin = null;
    remaining = 50;
    records.splice(0, 1);
    await expect(
      selector.select({ requestId: "single-account", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
    remaining = 8;
    await expect(
      selector.select({ requestId: "single-account-low", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
  });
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
    const recordQuotaFailure = vi.fn().mockResolvedValue(undefined);
    let nowMs = Date.parse("2026-07-23T00:00:00.000Z");
    const clock: Clock = { now: () => new Date(nowMs) };
    const selector = new DesktopRouterAccountSelector(
      repository,
      manualPins,
      quotaSnapshots,
      automaticPolicy,
      { append },
      clock,
      undefined,
      recordQuotaFailure,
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
    await selector.recordQuotaFailure({
      requestId: "request-a",
      accountId: ACCOUNT_A,
      model: "gpt-5",
      kind: "rate-limit",
      cooldownMs: 60_000,
    });
    await expect(
      selector.select({ requestId: "request-b", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
    selector.recordFailure({
      requestId: "request-b",
      accountId: ACCOUNT_B,
      reason: "rate-limit",
      cooldownMs: 60_000,
    });
    await expect(
      selector.select({ requestId: "request-cooling", model: "gpt-5", signal }),
    ).resolves.toBeNull();
    expect(selector.takeUnavailableState("request-cooling")).toEqual({
      reasonCode: "all-circuits-open",
      temporary: true,
    });
    selector.recordQuotaAvailable(ACCOUNT_A);
    await expect(
      selector.select({ requestId: "probe-before-cooldown", model: "gpt-5", signal }),
    ).resolves.toBeNull();
    nowMs += 60_000;
    selector.recordQuotaAvailable(ACCOUNT_A);
    await expect(
      selector.select({ requestId: "request-c", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_A });
    await selector.recordAccepted({
      requestId: "00000000-0000-4000-8000-000000000743",
      accountId: ACCOUNT_B,
      responseStatus: 200,
    });

    expect(policy.activeAccountId).toBe(ACCOUNT_B);
    expect(recordQuotaFailure).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "active-account-changed",
        accountId: ACCOUNT_B,
        reasonCode: "confirmed-account-transition",
      }),
    );
  });

  it("prefers free accounts and falls back to paid after the free circuit opens", async () => {
    let policy: AutomaticRoutingPolicy = {
      strategy: "active-first",
      activeAccountId: ACCOUNT_B,
      roundRobinCursorAccountId: null,
      accountPoolMode: "free-first",
      requireModelCompatibility: true,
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
      { latestForAccount: () => Promise.resolve(null), save: () => Promise.resolve() },
      {
        get: () => Promise.resolve(policy),
        save: (next) => {
          policy = next;
          return Promise.resolve();
        },
      },
      { append: () => Promise.resolve() },
      { now: () => new Date("2026-07-23T00:00:00.000Z") },
    );
    const signal = new AbortController().signal;

    await expect(
      selector.select({ requestId: "free-first-a", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_A });
    selector.recordFailure({
      requestId: "free-first-a",
      accountId: ACCOUNT_A,
      reason: "rate-limit",
      cooldownMs: 60_000,
    });
    await expect(
      selector.select({ requestId: "free-first-b", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
  });

  it("uses account priority before strategy while preserving an explicit global pin", async () => {
    const records = [managedAccount(ACCOUNT_A, "plus", 3), managedAccount(ACCOUNT_B, "plus", 5)];
    let globalPin: AccountId | null = null;
    const selector = new DesktopRouterAccountSelector(
      {
        list: () => Promise.resolve(records.map((entity) => ({ entity, revision: 0 }))),
        findById: () => Promise.resolve(null),
        findByNormalizedEmail: () => Promise.resolve(null),
        create: () => Promise.reject(new Error("not used")),
        update: () => Promise.reject(new Error("not used")),
        remove: () => Promise.reject(new Error("not used")),
      },
      {
        getGlobalManualPin: () => Promise.resolve(globalPin),
        setGlobalManualPin: () => Promise.resolve(),
      },
      { latestForAccount: () => Promise.resolve(null), save: () => Promise.resolve() },
      {
        get: () =>
          Promise.resolve({
            strategy: "active-first",
            activeAccountId: ACCOUNT_A,
            roundRobinCursorAccountId: null,
            updatedAt: "2026-07-23T00:00:00.000Z",
          }),
        save: () => Promise.resolve(),
      },
      { append: () => Promise.resolve() },
      { now: () => new Date("2026-07-23T00:00:00.000Z") },
    );
    const signal = new AbortController().signal;

    await expect(
      selector.select({ requestId: "priority", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B, routingPriority: 5 });

    globalPin = ACCOUNT_A;
    await expect(
      selector.select({ requestId: "pin", model: "gpt-5", signal }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_A, routingPriority: 3 });
  });

  it("recognizes recoverable quota in a mixed pool and trusts a newer verified quota probe", async () => {
    let now = new Date("2026-07-23T00:00:00.000Z");
    const records: ManagedAccount[] = [
      { ...managedAccount(ACCOUNT_A, "plus"), status: "quota-exhausted" },
      { ...managedAccount(ACCOUNT_B, "free"), status: "reauth-required" },
    ];
    const snapshot = (capturedAt: string, remaining: number): AccountQuotaSnapshot => ({
      accountId: ACCOUNT_A,
      capturedAt,
      staleAfter: "2026-07-23T01:00:00.000Z",
      windows: [
        {
          kind: "short",
          remainingPercent: remaining,
          usedPercent: 100 - remaining,
          observedAt: capturedAt,
          source: "upstream",
          confidence: "exact",
        },
      ],
    });
    let modelQuota = { ...snapshot("2026-07-22T23:59:30.000Z", 0), modelFamily: "gpt-5" };
    let accountWide = snapshot("2026-07-22T23:59:00.000Z", 60);
    let globalPin: AccountId | null = null;
    const selector = new DesktopRouterAccountSelector(
      {
        list: () => Promise.resolve(records.map((entity) => ({ entity, revision: 0 }))),
        findById: () => Promise.resolve(null),
        findByNormalizedEmail: () => Promise.resolve(null),
        create: () => Promise.reject(new Error("unused")),
        update: () => Promise.reject(new Error("unused")),
        remove: () => Promise.reject(new Error("unused")),
      },
      {
        getGlobalManualPin: () => Promise.resolve(globalPin),
        setGlobalManualPin: () => Promise.resolve(),
      },
      {
        latestForAccount: (id, model) =>
          Promise.resolve(id !== ACCOUNT_A ? null : model === undefined ? accountWide : modelQuota),
        save: () => Promise.resolve(),
      },
      {
        get: () =>
          Promise.resolve({
            strategy: "quota-aware",
            accountPoolMode: "free-first",
            activeAccountId: null,
            roundRobinCursorAccountId: null,
            updatedAt: now.toISOString(),
          }),
        save: () => Promise.resolve(),
      },
      { append: () => Promise.resolve() },
      { now: () => now },
    );
    const input = {
      requestId: "wait-for-quota",
      model: "gpt-5",
      signal: new AbortController().signal,
    };
    selector.recordFailure({
      requestId: input.requestId,
      accountId: ACCOUNT_A,
      reason: "rate-limit",
    });
    await expect(selector.select(input)).resolves.toBeNull();
    expect(selector.takeUnavailableState(input.requestId)).toMatchObject({ quotaExhausted: true });
    globalPin = ACCOUNT_A;
    await expect(selector.select({ ...input, quotaRecovery: true })).resolves.toBeNull();
    expect(selector.takeUnavailableState(input.requestId)).toEqual({
      reasonCode: "manual-quota-exhausted",
      temporary: false,
    });
    globalPin = null;

    records[0] = managedAccount(ACCOUNT_A, "plus");
    now = new Date(now.getTime() + 30_000);
    selector.recordQuotaAvailable(ACCOUNT_A);
    await expect(selector.select({ ...input, quotaRecovery: true })).resolves.toBeNull();
    accountWide = snapshot(now.toISOString(), 80);
    await expect(selector.select(input)).resolves.toBeNull();
    await expect(selector.select({ ...input, quotaRecovery: true })).resolves.toMatchObject({
      accountId: ACCOUNT_A,
    });
    modelQuota = { ...modelQuota, staleAfter: now.toISOString() };
    await expect(selector.select(input)).resolves.toMatchObject({ accountId: ACCOUNT_A });
    modelQuota = { ...modelQuota, capturedAt: now.toISOString() };
    await expect(selector.select({ ...input, quotaRecovery: true })).resolves.toBeNull();
  });

  it("keeps a running session stable, selects newly reset capacity for new work, and fails over before output", async () => {
    let policy: AutomaticRoutingPolicy = {
      strategy: "quota-aware",
      activeAccountId: null,
      roundRobinCursorAccountId: null,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 2,
      updatedAt: "2026-07-23T00:00:00.000Z",
    };
    const records = new Map<AccountId, ManagedAccount>([
      [ACCOUNT_A, managedAccount(ACCOUNT_A)],
      [ACCOUNT_B, managedAccount(ACCOUNT_B)],
    ]);
    const repository: AccountRepository = {
      list: () => Promise.resolve([...records.values()].map((entity) => ({ entity, revision: 0 }))),
      findById: (id) => {
        const entity = records.get(id);
        return Promise.resolve(entity === undefined ? null : { entity, revision: 0 });
      },
      findByNormalizedEmail: () => Promise.resolve(null),
      create: () => Promise.reject(new Error("not used")),
      update: () => Promise.reject(new Error("not used")),
      remove: () => Promise.reject(new Error("not used")),
    };
    const snapshots = new Map<AccountId, AccountQuotaSnapshot>();
    const setQuota = (id: AccountId, remainingPercent: number, capturedAt: string): void => {
      snapshots.set(id, {
        accountId: id,
        modelFamily: "gpt-5",
        windows: [
          {
            kind: "short",
            remainingPercent,
            usedPercent: 100 - remainingPercent,
            resetsAt: "2026-07-23T04:00:00.000Z",
            observedAt: capturedAt,
            source: "upstream",
            confidence: "exact",
          },
          {
            kind: "weekly",
            remainingPercent,
            usedPercent: 100 - remainingPercent,
            resetsAt: "2026-07-30T00:00:00.000Z",
            observedAt: capturedAt,
            source: "upstream",
            confidence: "exact",
          },
        ],
        capturedAt,
        staleAfter: "2026-07-23T01:00:00.000Z",
      });
    };
    setQuota(ACCOUNT_A, 20, "2026-07-22T23:58:00.000Z");
    setQuota(ACCOUNT_B, 5, "2026-07-22T23:58:00.000Z");

    const quotaFailures = vi.fn().mockResolvedValue(undefined);
    const automaticSelector = new DesktopRouterAccountSelector(
      repository,
      {
        getGlobalManualPin: () => Promise.resolve(null),
        setGlobalManualPin: () => Promise.resolve(),
      },
      {
        latestForAccount: (id) => Promise.resolve(snapshots.get(id) ?? null),
        save: () => Promise.resolve(),
      },
      {
        get: () => Promise.resolve(policy),
        save: (next) => {
          policy = next;
          return Promise.resolve();
        },
      },
      { append: () => Promise.resolve() },
      { now: () => new Date("2026-07-23T00:00:00.000Z") },
      undefined,
      quotaFailures,
    );
    const selector = new SessionAffinitySelector({
      store: new SessionAffinityStore({
        now: () => new Date("2026-07-23T00:00:00.000Z").getTime(),
      }),
      eligibleAccounts: {
        resolveEligible: (id, input) => automaticSelector.select({ ...input, oneRunAccountId: id }),
      },
      fallback: automaticSelector,
    });
    const sentAccounts: AccountId[] = [];
    let upstreamAttempt = 0;
    const upstream: AccountUpstreamPort = {
      send: (input) => {
        sentAccounts.push(input.accountId);
        upstreamAttempt += 1;
        if (upstreamAttempt === 4) {
          return Promise.resolve({
            status: 429,
            headers: { "retry-after": "1" },
            body: "limited",
          });
        }
        return Promise.resolve({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: "data: ok\n\n",
        });
      },
    };
    const handler = createAccountAwareResponsesHandler({
      selector,
      credentials: {
        get: (id) =>
          Promise.resolve({
            accessToken: `access-${id}`,
            providerAccountId: `provider-${id}`,
          }),
      },
      upstream,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 2,
        }),
      retryDelay: () => Promise.resolve(),
      now: () => new Date("2026-07-23T00:00:00.000Z"),
    });
    const request = (requestId: string, sessionKey: string): ResponsesProxyRequest => ({
      requestId,
      sessionKey,
      body: { model: "gpt-5", input: "continue" },
      headers: { accept: "text/event-stream", "content-type": "application/json" },
      signal: new AbortController().signal,
    });

    await expect(
      handler(request("00000000-0000-4000-8000-000000000751", "running")),
    ).resolves.toMatchObject({ status: 200 });
    setQuota(ACCOUNT_B, 100, "2026-07-22T23:59:00.000Z");
    await expect(
      handler(request("00000000-0000-4000-8000-000000000752", "running")),
    ).resolves.toMatchObject({ status: 200 });
    await expect(
      handler(request("00000000-0000-4000-8000-000000000753", "new-work")),
    ).resolves.toMatchObject({ status: 200 });

    setQuota(ACCOUNT_A, 60, "2026-07-22T23:59:30.000Z");
    setQuota(ACCOUNT_B, 50, "2026-07-22T23:59:30.000Z");
    await expect(
      handler(request("00000000-0000-4000-8000-000000000754", "failover")),
    ).resolves.toMatchObject({ status: 200 });

    expect(sentAccounts).toEqual([ACCOUNT_A, ACCOUNT_A, ACCOUNT_B, ACCOUNT_A, ACCOUNT_B]);
    expect(quotaFailures).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: ACCOUNT_A,
        model: "gpt-5",
        kind: "rate-limit",
      }),
    );
  });

  it("includes an imported paid credential in the automatic compatible pool", async () => {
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
    const records = [
      managedAccount(ACCOUNT_A, "free"),
      {
        ...managedAccount(ACCOUNT_B, "plus"),
        credentialSource: "codex-auth-file" as const,
      },
    ];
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
    expect(selector.takeUnavailableReason("request-unknown-model")).toBe(
      "model-compatibility-empty",
    );
    await expect(
      selector.select({
        requestId: "request-unknown-model-again",
        model: "gpt-6-astra",
        signal: new AbortController().signal,
      }),
    ).resolves.toBeNull();
    expect(selector.takeUnavailableState("request-unknown-model-again")).toEqual({
      reasonCode: "model-compatibility-empty",
      temporary: false,
    });
  });

  it("routes image-only models by observed rejections without requiring the text catalog", async () => {
    const records = [managedAccount(ACCOUNT_A, "plus"), managedAccount(ACCOUNT_B, "plus")];
    const latestForAccount = vi.fn((id: AccountId) =>
      Promise.resolve({
        accountId: id,
        windows: [
          {
            kind: "short" as const,
            remainingPercent: id === ACCOUNT_B ? 80 : 20,
            resetsAt: "2026-07-23T05:00:00.000Z",
            durationSeconds: 18_000,
            observedAt: "2026-07-23T00:00:00.000Z",
            source: "upstream" as const,
            confidence: "exact" as const,
          },
        ],
        capturedAt: "2026-07-23T00:00:00.000Z",
        staleAfter: "2026-07-23T00:05:00.000Z",
      } satisfies AccountQuotaSnapshot),
    );
    const access = vi.fn(() => Promise.resolve("unsupported" as const));
    const observedAccess = vi.fn((id: AccountId) =>
      Promise.resolve(id === ACCOUNT_A ? ("unsupported" as const) : ("unknown" as const)),
    );
    const onModelObserved = vi.fn();
    const selector = new DesktopRouterAccountSelector(
      {
        list: () => Promise.resolve(records.map((entity) => ({ entity, revision: 0 }))),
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
      { latestForAccount, save: () => Promise.resolve() },
      {
        get: () =>
          Promise.resolve({
            strategy: "active-first" as const,
            activeAccountId: ACCOUNT_B,
            roundRobinCursorAccountId: null,
            requireModelCompatibility: true,
            updatedAt: "2026-07-23T00:00:00.000Z",
          }),
        save: () => Promise.resolve(),
      },
      { append: () => Promise.resolve() },
      { now: () => new Date("2026-07-23T00:00:00.000Z") },
      {
        access,
        observedAccess,
        recordUnsupported: () => Promise.resolve(),
      },
      undefined,
      onModelObserved,
    );

    await expect(
      selector.select({
        requestId: "request-image-model",
        model: "gpt-image-1.5",
        modelCompatibility: "observed-rejections-only",
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({ accountId: ACCOUNT_B });
    expect(access).not.toHaveBeenCalled();
    expect(observedAccess).toHaveBeenCalledTimes(2);
    expect(latestForAccount).not.toHaveBeenCalled();
    expect(onModelObserved).not.toHaveBeenCalled();
  });
});
