import { describe, expect, it } from "vitest";

import {
  accountId,
  type AccountId,
  type AccountQuotaSnapshot,
  type AccountRepository,
  type AutomaticRoutingPolicy,
  type AutomaticRoutingPolicyRepository,
  type ManagedAccount,
  type ManualPinRepository,
  type QuotaSnapshotRepository,
  type VersionedEntity,
} from "@codex-switcher/core";

import {
  AutomaticPoolModelContext,
  RepositoryAutomaticPoolQuotaProjectionSource,
} from "./automatic-pool-quota.js";
import type { AccountModelAccessPort } from "./account-model-catalog.js";

const NOW = new Date("2026-09-09T12:00:00.000Z");
const IDS = [
  accountId("00000000-0000-4000-8000-000000000001"),
  accountId("00000000-0000-4000-8000-000000000002"),
  accountId("00000000-0000-4000-8000-000000000003"),
];

function account(
  id: AccountId,
  options: Partial<ManagedAccount> = {},
): VersionedEntity<ManagedAccount> {
  return {
    entity: {
      id,
      email: `${id}@example.com`,
      normalizedEmail: `${id}@example.com`,
      plan: "plus",
      status: "ready",
      enabled: true,
      manuallyPinned: false,
      routingPriority: 3,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      ...options,
    },
    revision: 1,
  };
}

function snapshot(
  id: AccountId,
  short: number | null,
  weekly: number,
  stale = false,
): AccountQuotaSnapshot {
  const window = (kind: "short" | "weekly", remainingPercent: number, hours: number) => ({
    kind,
    remainingPercent,
    resetsAt: new Date(NOW.getTime() + hours * 60 * 60_000).toISOString(),
    durationSeconds: hours * 60 * 60,
    observedAt: NOW.toISOString(),
    source: "upstream" as const,
    confidence: "exact" as const,
  });
  return {
    accountId: id,
    windows: [
      ...(short === null ? [] : [window("short", short, 5)]),
      window("weekly", weekly, 7 * 24),
    ],
    capturedAt: NOW.toISOString(),
    staleAfter: new Date(NOW.getTime() + (stale ? -1 : 60_000)).toISOString(),
  };
}

function source(options: {
  records?: readonly VersionedEntity<ManagedAccount>[];
  snapshots?: ReadonlyMap<AccountId, AccountQuotaSnapshot>;
  latestSnapshot?: (id: AccountId, modelFamily?: string) => AccountQuotaSnapshot | null;
  policy?: Partial<AutomaticRoutingPolicy>;
  pin?: AccountId | null;
  modelAccess?: AccountModelAccessPort;
}) {
  const records =
    options.records ??
    IDS.map((id, index) => account(id, index === 0 ? { status: "quota-exhausted" } : {}));
  const snapshots =
    options.snapshots ??
    new Map([
      [IDS[0]!, snapshot(IDS[0]!, 0, 37)],
      [IDS[1]!, snapshot(IDS[1]!, 10, 43)],
      [IDS[2]!, snapshot(IDS[2]!, 86, 66)],
    ]);
  const repository = {
    list: () => Promise.resolve(records),
    getGlobalManualPin: () => Promise.resolve(options.pin ?? null),
  } as unknown as AccountRepository & ManualPinRepository;
  const quotaSnapshots = {
    latestForAccount: (id: AccountId, modelFamily?: string) =>
      Promise.resolve(
        options.latestSnapshot === undefined
          ? (snapshots.get(id) ?? null)
          : options.latestSnapshot(id, modelFamily),
      ),
  } as QuotaSnapshotRepository;
  const policy: AutomaticRoutingPolicy = {
    strategy: "quota-aware",
    activeAccountId: null,
    roundRobinCursorAccountId: null,
    accountPoolMode: "compatible",
    requireModelCompatibility: true,
    updatedAt: NOW.toISOString(),
    ...options.policy,
  };
  const automaticPolicy = {
    get: () => Promise.resolve(policy),
  } as AutomaticRoutingPolicyRepository;
  const modelContext = new AutomaticPoolModelContext();
  return {
    modelContext,
    projection: new RepositoryAutomaticPoolQuotaProjectionSource({
      accounts: repository,
      manualPins: repository,
      quotaSnapshots,
      automaticPolicy,
      clock: { now: () => NOW },
      modelContext,
      ...(options.modelAccess === undefined ? {} : { modelAccess: options.modelAccess }),
    }),
  };
}

describe("automatic account-pool quota projection", () => {
  it("sums account-equivalent quota and retains exhausted accounts as zero", async () => {
    const { projection } = source({});

    await expect(projection.read()).resolves.toMatchObject({
      accountCount: 3,
      routableAccountCount: 2,
      freshAccountCount: 3,
      staleAccountCount: 0,
      short: { remainingPercent: 96, coveredAccountCount: 3 },
      weekly: { remainingPercent: 146, coveredAccountCount: 3 },
    });
  });

  it("does not turn an absent five-hour constraint into zero capacity", async () => {
    const snapshots = new Map([
      [IDS[0]!, snapshot(IDS[0]!, null, 70)],
      [IDS[1]!, snapshot(IDS[1]!, 25, 40)],
    ]);
    const { projection } = source({ records: IDS.slice(0, 2).map((id) => account(id)), snapshots });

    await expect(projection.read()).resolves.toMatchObject({
      short: { remainingPercent: 25, coveredAccountCount: 1 },
      weekly: { remainingPercent: 110, coveredAccountCount: 2 },
    });
  });

  it("excludes disabled and reauthentication accounts but preserves stale last-known values", async () => {
    const records = [
      account(IDS[0]!),
      account(IDS[1]!, { enabled: false, status: "disabled" }),
      account(IDS[2]!, { status: "reauth-required" }),
    ];
    const snapshots = new Map([[IDS[0]!, snapshot(IDS[0]!, 44, 55, true)]]);
    const { projection } = source({ records, snapshots });

    await expect(projection.read()).resolves.toMatchObject({
      accountCount: 1,
      freshAccountCount: 0,
      staleAccountCount: 1,
      short: { remainingPercent: 44 },
      weekly: { remainingPercent: 55 },
    });
  });

  it("uses the configured plan pool and a global pin", async () => {
    const records = [
      account(IDS[0]!, { plan: "free" }),
      account(IDS[1]!, { plan: "plus" }),
      account(IDS[2]!, { plan: "business" }),
    ];
    const paid = source({ records, policy: { accountPoolMode: "paid" } });
    await expect(paid.projection.read()).resolves.toMatchObject({
      poolMode: "paid",
      pinned: false,
      accountCount: 2,
      weekly: { remainingPercent: 109 },
    });

    const pinned = source({ records, policy: { accountPoolMode: "paid" }, pin: IDS[0]! });
    await expect(pinned.projection.read()).resolves.toMatchObject({
      pinned: true,
      accountCount: 1,
      weekly: { remainingPercent: 37 },
    });
  });

  it("projects only the active Free stage until it is unavailable", async () => {
    const records = [account(IDS[0]!, { plan: "free" }), account(IDS[1]!, { plan: "plus" })];
    const snapshots = new Map([
      [IDS[0]!, snapshot(IDS[0]!, 12, 34)],
      [IDS[1]!, snapshot(IDS[1]!, 88, 91)],
    ]);
    const state = source({ records, snapshots, policy: { accountPoolMode: "free-first" } });
    await expect(state.projection.read()).resolves.toMatchObject({
      poolMode: "free-first",
      accountCount: 1,
      short: { remainingPercent: 12 },
      weekly: { remainingPercent: 34 },
    });
  });

  it("moves the projection to paid accounts when every Free account is exhausted", async () => {
    const records = [
      account(IDS[0]!, { plan: "free", status: "quota-exhausted" }),
      account(IDS[1]!, { plan: "plus" }),
    ];
    const snapshots = new Map([
      [IDS[0]!, snapshot(IDS[0]!, 0, 0)],
      [IDS[1]!, snapshot(IDS[1]!, 88, 91)],
    ]);
    const state = source({ records, snapshots, policy: { accountPoolMode: "free-first" } });

    await expect(state.projection.read()).resolves.toMatchObject({
      accountCount: 1,
      routableAccountCount: 1,
      short: { remainingPercent: 88, coveredAccountCount: 1 },
      weekly: { remainingPercent: 91, coveredAccountCount: 1 },
    });
  });

  it("does not promote Free fallback data when the requested model has no Free snapshot", async () => {
    const records = [account(IDS[0]!, { plan: "free" }), account(IDS[1]!, { plan: "plus" })];
    const snapshots = new Map([
      [IDS[0]!, snapshot(IDS[0]!, 12, 34)],
      [IDS[1]!, snapshot(IDS[1]!, 88, 91)],
    ]);
    const state = source({
      records,
      snapshots,
      policy: { accountPoolMode: "free-first", strategy: "quota-aware" },
      modelAccess: {
        access: () => Promise.resolve("supported"),
        recordUnsupported: () => Promise.resolve(),
      },
      latestSnapshot: (id, modelFamily) =>
        modelFamily === "gpt-6-astra" && id === IDS[0] ? null : (snapshots.get(id) ?? null),
    });
    state.modelContext.observe("gpt-6-astra");

    await expect(state.projection.read()).resolves.toMatchObject({
      accountCount: 1,
      short: { remainingPercent: 88, coveredAccountCount: 1 },
      weekly: { remainingPercent: 91, coveredAccountCount: 1 },
    });
  });

  it("reuses the observed routing model to exclude incompatible accounts", async () => {
    const modelAccess: AccountModelAccessPort = {
      access: (id, model) =>
        Promise.resolve(id === IDS[1] && model === "gpt-6-astra" ? "unsupported" : "supported"),
      recordUnsupported: () => Promise.resolve(),
    };
    const state = source({ modelAccess });
    state.modelContext.observe("gpt-6-astra");

    await expect(state.projection.read()).resolves.toMatchObject({
      model: "gpt-6-astra",
      accountCount: 2,
      short: { remainingPercent: 86 },
      weekly: { remainingPercent: 103 },
    });
  });
});
