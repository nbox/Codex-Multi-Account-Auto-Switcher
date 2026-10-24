import { describe, expect, it, vi } from "vitest";

import {
  accountId,
  type AccountId,
  type AccountQuotaSnapshot,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
  type QuotaResetScheduleInput,
  type QuotaSnapshotRepository,
  type VersionedEntity,
} from "@codex-switcher/core";

import {
  QuotaRefreshCoordinator,
  QuotaRefreshProbeError,
  RefreshCoordinator,
  OAuthRefreshClientError,
  type OAuthCredentialVaultPort,
  type OAuthStoredCredential,
  type QuotaRefreshProbe,
  type QuotaRefreshObservation,
  type QuotaResetSchedulePort,
} from "../index.js";

const IDS = [
  accountId("11111111-1111-4111-8111-111111111111"),
  accountId("22222222-2222-4222-8222-222222222222"),
  accountId("33333333-3333-4333-8333-333333333333"),
] as const;

const NOW = "2026-07-22T00:00:00.000Z";
type ProbeResult = Awaited<ReturnType<QuotaRefreshProbe["probe"]>>;

class TestClock implements Clock {
  public now(): Date {
    return new Date(NOW);
  }
}

function account(id: AccountId, enabled = true): ManagedAccount {
  return {
    id,
    email: `${id.slice(0, 4)}@example.com`,
    normalizedEmail: `${id.slice(0, 4)}@example.com`,
    status: enabled ? "unknown" : "disabled",
    enabled,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function snapshot(
  id: AccountId,
  overrides: Partial<AccountQuotaSnapshot> = {},
): AccountQuotaSnapshot {
  return {
    accountId: id,
    modelFamily: "gpt-5.6-sol",
    windows: [
      {
        kind: "short",
        usedPercent: 25,
        remainingPercent: 75,
        resetsAt: "2026-07-22T05:00:00.000Z",
        observedAt: NOW,
        source: "response-headers",
        confidence: "exact",
      },
    ],
    capturedAt: NOW,
    staleAfter: "2026-07-22T00:05:00.000Z",
    ...overrides,
  };
}

class FakeRepository implements AccountRepository {
  readonly records = new Map<AccountId, VersionedEntity<ManagedAccount>>();

  public constructor(accounts: readonly ManagedAccount[]) {
    for (const entity of accounts) this.records.set(entity.id, { entity, revision: 1 });
  }

  public list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([...this.records.values()]);
  }

  public findById(id: AccountId): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }

  public findByNormalizedEmail(email: string): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(
      [...this.records.values()].find((item) => item.entity.normalizedEmail === email) ?? null,
    );
  }

  public create(entity: ManagedAccount): Promise<VersionedEntity<ManagedAccount>> {
    const stored = { entity, revision: 1 };
    this.records.set(entity.id, stored);
    return Promise.resolve(stored);
  }

  public update(
    entity: ManagedAccount,
    expectedRevision: number,
  ): Promise<VersionedEntity<ManagedAccount>> {
    const current = this.records.get(entity.id);
    if (current === undefined || current.revision !== expectedRevision) {
      return Promise.reject(new Error("revision conflict"));
    }
    const stored = { entity, revision: expectedRevision + 1 };
    this.records.set(entity.id, stored);
    return Promise.resolve(stored);
  }

  public remove(id: AccountId, expectedRevision: number): Promise<boolean> {
    if (this.records.get(id)?.revision !== expectedRevision) return Promise.resolve(false);
    return Promise.resolve(this.records.delete(id));
  }
}

class FakeVault implements OAuthCredentialVaultPort {
  readonly records = new Map<AccountId, OAuthStoredCredential>();

  public get(id: AccountId): Promise<OAuthStoredCredential | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }

  public put(id: AccountId, value: OAuthStoredCredential): Promise<void> {
    this.records.set(id, value);
    return Promise.resolve();
  }

  public remove(id: AccountId): Promise<boolean> {
    return Promise.resolve(this.records.delete(id));
  }
}

class MemorySnapshots implements QuotaSnapshotRepository {
  readonly saved: AccountQuotaSnapshot[] = [];

  public latestForAccount(id: AccountId): Promise<AccountQuotaSnapshot | null> {
    return Promise.resolve([...this.saved].reverse().find((item) => item.accountId === id) ?? null);
  }

  public save(value: AccountQuotaSnapshot): Promise<void> {
    this.saved.push(value);
    return Promise.resolve();
  }
}

class FakeResetScheduler implements QuotaResetSchedulePort {
  readonly scheduled: QuotaResetScheduleInput[] = [];
  readonly cancelled: Array<AccountId | undefined> = [];
  disposed = false;

  public schedule(input: QuotaResetScheduleInput): void {
    this.scheduled.push(input);
  }

  public cancel(id?: AccountId): number {
    this.cancelled.push(id);
    return 1;
  }

  public dispose(): void {
    this.disposed = true;
  }
}

function credential(id: AccountId): OAuthStoredCredential {
  return {
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    expiresAt: "2026-07-22T01:00:00.000Z",
    accountId: `provider-${id}`,
    tokenVersion: 1,
  };
}

function service(
  accounts: readonly ManagedAccount[],
  probe: QuotaRefreshProbe,
  overrides: Partial<ConstructorParameters<typeof QuotaRefreshCoordinator>[0]> = {},
) {
  const repository = new FakeRepository(accounts);
  const quotaSnapshots = new MemorySnapshots();
  const vault = new FakeVault();
  const resetScheduler = new FakeResetScheduler();
  for (const item of accounts) vault.records.set(item.id, credential(item.id));
  const coordinator = new QuotaRefreshCoordinator({
    repository,
    quotaSnapshots,
    vault,
    probe,
    clock: new TestClock(),
    resetScheduler,
    jitter: () => 0,
    baseBackoffMs: 100,
    maxBackoffMs: 500,
    ...overrides,
  });
  return { coordinator, quotaSnapshots, repository, resetScheduler, vault };
}

class MutableClock implements Clock {
  public milliseconds = Date.parse(NOW);

  public now(): Date {
    return new Date(this.milliseconds);
  }
}

function timedSnapshot(
  id: AccountId,
  clock: Clock,
  overrides: Partial<AccountQuotaSnapshot> = {},
): AccountQuotaSnapshot {
  return snapshot(id, {
    capturedAt: clock.now().toISOString(),
    staleAfter: new Date(clock.now().getTime() + 300_000).toISOString(),
    ...overrides,
  });
}

describe("QuotaRefreshCoordinator", () => {
  it("keeps disabled quota checks paused across every trigger without reading or mutating account state", async () => {
    const probe = vi
      .fn<QuotaRefreshProbe["probe"]>()
      .mockRejectedValue(
        new QuotaRefreshProbeError("no-data", "Quota probing is disabled by the feature profile"),
      );
    const beforeAutomaticCycle = vi.fn().mockResolvedValue(undefined);
    const beforeCredentialRead = vi.fn().mockResolvedValue(undefined);
    const onStateChanged = vi.fn();
    const state = service(
      [account(IDS[0])],
      { probe },
      {
        enabled: false,
        beforeAutomaticCycle,
        beforeCredentialRead,
        onStateChanged,
      },
    );
    const list = vi.spyOn(state.repository, "list");
    const find = vi.spyOn(state.repository, "findById");
    const update = vi.spyOn(state.repository, "update");
    const readSnapshot = vi.spyOn(state.quotaSnapshots, "latestForAccount");
    const saveSnapshot = vi.spyOn(state.quotaSnapshots, "save");
    const readCredential = vi.spyOn(state.vault, "get");
    const writeCredential = vi.spyOn(state.vault, "put");
    try {
      state.coordinator.start(30_000);
      expect(state.coordinator.statusFor(IDS[0], null)).toEqual({
        state: "paused",
        nextCheckNotBefore: null,
      });
      for (const trigger of [
        "manual",
        "native-import",
        "account-change",
        "quota-reset",
        "upstream-failure",
      ] as const) {
        await expect(state.coordinator.refresh(IDS[0], undefined, trigger)).resolves.toMatchObject({
          accountId: IDS[0],
          status: "cancelled",
          attempts: 0,
          reason: "quota-probes-disabled",
        });
      }
      await expect(state.coordinator.refreshAll()).resolves.toEqual([]);
      await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
      await expect(state.coordinator.refreshAll(undefined, "window-focus")).resolves.toEqual([]);
      await expect(state.coordinator.refreshOnFocus()).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      expect(beforeAutomaticCycle).not.toHaveBeenCalled();
      expect(beforeCredentialRead).not.toHaveBeenCalled();
      expect(onStateChanged).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
      expect(find).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(readSnapshot).not.toHaveBeenCalled();
      expect(saveSnapshot).not.toHaveBeenCalled();
      expect(readCredential).not.toHaveBeenCalled();
      expect(writeCredential).not.toHaveBeenCalled();
      expect(state.repository.records.get(IDS[0])?.entity).toEqual(account(IDS[0]));
      expect(state.coordinator.activeCount).toBe(0);
      expect(state.coordinator.pendingCount).toBe(0);
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("projects paused status without repository reads, probes, or observer effects", async () => {
    const probe = vi.fn<QuotaRefreshProbe["probe"]>();
    const onStateChanged = vi.fn();
    const state = service([], { probe }, { onStateChanged });
    const read = vi.spyOn(state.quotaSnapshots, "latestForAccount");
    try {
      expect(state.coordinator.statusFor(IDS[0], snapshot(IDS[0]))).toEqual({
        state: "paused",
        nextCheckNotBefore: null,
      });
      expect(read).not.toHaveBeenCalled();
      expect(probe).not.toHaveBeenCalled();
      expect(onStateChanged).not.toHaveBeenCalled();
    } finally {
      await state.coordinator.dispose();
    }
  });

  it.each([
    ["fresh quota lead", snapshot(IDS[0]), "2026-07-22T00:04:00.000Z"],
    [
      "earlier reset of available quota",
      snapshot(IDS[0], {
        windows: [{ ...snapshot(IDS[0]).windows[0]!, resetsAt: "2026-07-22T00:02:00.000Z" }],
      }),
      "2026-07-22T00:02:00.000Z",
    ],
    [
      "all exhausted windows must reset",
      snapshot(IDS[0], {
        windows: [
          {
            ...snapshot(IDS[0]).windows[0]!,
            remainingPercent: 0,
            usedPercent: 100,
            resetsAt: "2026-07-22T00:02:00.000Z",
          },
          {
            ...snapshot(IDS[0]).windows[0]!,
            kind: "weekly",
            remainingPercent: 0,
            usedPercent: 100,
            resetsAt: "2026-07-22T00:08:00.000Z",
          },
        ],
      }),
      "2026-07-22T00:08:00.000Z",
    ],
    [
      "exhausted unknown reset fallback",
      snapshot(IDS[0], {
        windows: [
          {
            kind: "short",
            remainingPercent: 0,
            usedPercent: 100,
            observedAt: NOW,
            source: "upstream",
            confidence: "exact",
          },
        ],
      }),
      "2026-07-22T00:05:00.000Z",
    ],
    [
      "exhausted already-observed reset fallback",
      snapshot(IDS[0], {
        windows: [
          { ...snapshot(IDS[0]).windows[0]!, remainingPercent: 0, usedPercent: 100, resetsAt: NOW },
        ],
      }),
      "2026-07-22T00:05:00.000Z",
    ],
    ["no snapshot", null, NOW],
    ["foreign snapshot", snapshot(IDS[1]), NOW],
    ["contradictory snapshot", snapshot(IDS[0], { staleAfter: "invalid-date" }), NOW],
    [
      "low-confidence snapshot",
      snapshot(IDS[0], { windows: [{ ...snapshot(IDS[0]).windows[0]!, confidence: "unknown" }] }),
      NOW,
    ],
  ] as const)(
    "projects the same automatic eligibility policy: %s",
    async (_name, quota, nextCheckNotBefore) => {
      const state = service([], { probe: vi.fn<QuotaRefreshProbe["probe"]>() });
      const read = vi.spyOn(state.quotaSnapshots, "latestForAccount");
      try {
        state.coordinator.start();
        expect(state.coordinator.statusFor(IDS[0], quota)).toEqual({
          state: "idle",
          nextCheckNotBefore,
        });
        expect(read).not.toHaveBeenCalled();
      } finally {
        await state.coordinator.dispose();
      }
    },
  );

  it("clamps an overdue lower bound to now and clears it while automatic checks are stopped", async () => {
    const clock = new MutableClock();
    const state = service([], { probe: vi.fn<QuotaRefreshProbe["probe"]>() }, { clock });
    try {
      state.coordinator.start();
      clock.milliseconds += 6 * 60_000;
      expect(state.coordinator.statusFor(IDS[0], snapshot(IDS[0]))).toEqual({
        state: "idle",
        nextCheckNotBefore: clock.now().toISOString(),
      });
      state.coordinator.stop();
      expect(state.coordinator.statusFor(IDS[0], snapshot(IDS[0]))).toEqual({
        state: "paused",
        nextCheckNotBefore: null,
      });
      state.coordinator.start();
      expect(state.coordinator.statusFor(IDS[0], snapshot(IDS[0])).state).toBe("idle");
    } finally {
      await state.coordinator.dispose();
    }
    expect(state.coordinator.statusFor(IDS[0], null)).toEqual({
      state: "paused",
      nextCheckNotBefore: null,
    });
  });

  it("projects shared failure backoff rather than an earlier quota reset", async () => {
    const clock = new MutableClock();
    const state = service(
      [account(IDS[0])],
      {
        probe: () => Promise.reject(new QuotaRefreshProbeError("server", "unavailable")),
      },
      { clock, maxAttempts: 1 },
    );
    try {
      await state.coordinator.refresh(IDS[0]);
      state.coordinator.start();
      const quota = snapshot(IDS[0], {
        windows: [{ ...snapshot(IDS[0]).windows[0]!, resetsAt: "2026-07-22T00:01:00.000Z" }],
      });
      expect(state.coordinator.statusFor(IDS[0], quota)).toEqual({
        state: "idle",
        nextCheckNotBefore: "2026-07-22T00:05:00.000Z",
      });
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("projects rate-limited probe backoff without treating its fresh capture as available quota", async () => {
    const quota = snapshot(IDS[0]);
    const state = service([account(IDS[0])], {
      probe: () => Promise.resolve({ snapshot: quota, httpStatus: 429 }),
    });
    try {
      await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({
        status: "refreshed",
        rateLimited: true,
      });
      state.coordinator.start();
      expect(state.coordinator.statusFor(IDS[0], quota)).toEqual({
        state: "idle",
        nextCheckNotBefore: "2026-07-22T00:05:00.000Z",
      });
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("notifies automatic start/stop without letting the observer disrupt either transition", async () => {
    const seen: string[] = [];
    const state = service(
      [],
      { probe: vi.fn<QuotaRefreshProbe["probe"]>() },
      {
        onStateChanged: () => {
          seen.push(state.coordinator.statusFor(IDS[0], snapshot(IDS[0])).state);
          throw new Error("UI observer failed");
        },
      },
    );
    state.coordinator.start();
    expect(seen.at(-1)).toBe("idle");
    state.coordinator.stop();
    expect(seen.at(-1)).toBe("paused");
    await state.coordinator.dispose();
    expect(state.coordinator.statusFor(IDS[0], null).state).toBe("paused");
  });

  it("projects actual manual queued/checking work while paused and safely notifies transitions", async () => {
    let releaseProbe!: () => void;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise((resolve) => {
          releaseProbe = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
        }),
    );
    const seen: string[] = [];
    const state = service(
      [account(IDS[0]), account(IDS[1])],
      { probe },
      {
        maxConcurrent: 1,
        onStateChanged: () => {
          seen.push(state.coordinator.statusFor(IDS[0], null).state);
          throw new Error("UI observer must not affect quota refresh");
        },
      },
    );
    const first = state.coordinator.refresh(IDS[0]);
    const second = state.coordinator.refresh(IDS[1]);
    try {
      expect(state.coordinator.statusFor(IDS[0], null)).toEqual({
        state: "checking",
        nextCheckNotBefore: null,
      });
      expect(state.coordinator.statusFor(IDS[1], null)).toEqual({
        state: "queued",
        nextCheckNotBefore: null,
      });
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
      expect(state.coordinator.cancel(IDS[1])).toBe(true);
      releaseProbe();
      await expect(first).resolves.toMatchObject({ status: "refreshed" });
      await expect(second).resolves.toMatchObject({ status: "cancelled" });
      expect(seen).toContain("queued");
      expect(seen).toContain("checking");
      expect(seen.at(-1)).toBe("paused");
      expect(state.coordinator.statusFor(IDS[1], null)).toEqual({
        state: "paused",
        nextCheckNotBefore: null,
      });
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("checks freshness each minute and probes available quota before its five-minute expiry", async () => {
    vi.useFakeTimers();
    const clock = new MutableClock();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    state.quotaSnapshots.saved.push(timedSnapshot(IDS[0], clock));
    try {
      state.coordinator.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(probe).not.toHaveBeenCalled();
      for (let minute = 1; minute <= 4; minute += 1) {
        clock.milliseconds += 60_000;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(probe).toHaveBeenCalledTimes(minute === 4 ? 1 : 0);
      }
      expect(state.quotaSnapshots.saved.at(-1)?.capturedAt).toBe(clock.now().toISOString());
    } finally {
      await state.coordinator.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps forced manual sweeps independent from the automatic due filter", async () => {
    const clock = new MutableClock();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    state.quotaSnapshots.saved.push(timedSnapshot(IDS[0], clock));
    try {
      await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      await expect(state.coordinator.refreshAll()).resolves.toMatchObject([
        { status: "refreshed" },
      ]);
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("revalidates the whole enabled working pool on focus even while quota is still fresh", async () => {
    const clock = new MutableClock();
    const beforeAutomaticCycle = vi.fn().mockResolvedValue(undefined);
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service(
      [account(IDS[0]), account(IDS[1]), account(IDS[2], false)],
      { probe },
      { clock, beforeAutomaticCycle },
    );
    state.quotaSnapshots.saved.push(timedSnapshot(IDS[0], clock), timedSnapshot(IDS[1], clock));
    clock.milliseconds += 120_000;
    try {
      await expect(state.coordinator.refreshOnFocus()).resolves.toMatchObject([
        { status: "refreshed" },
        { status: "refreshed" },
      ]);
      expect(new Set(probe.mock.calls.map(([input]) => input.accountId))).toEqual(
        new Set([IDS[0], IDS[1]]),
      );
      expect(beforeAutomaticCycle).toHaveBeenCalledOnce();
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("centrally coalesces focus and uses observations and real attempts to avoid repeated probes", async () => {
    const clock = new MutableClock();
    let releasePreparation!: () => void;
    const beforeAutomaticCycle = vi.fn(
      () => new Promise<void>((resolve) => (releasePreparation = resolve)),
    );
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      // A provider can return an observation captured earlier than this check.
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock, beforeAutomaticCycle });
    state.quotaSnapshots.saved.push(timedSnapshot(IDS[0], clock));
    try {
      const first = state.coordinator.refreshOnFocus();
      expect(state.coordinator.refreshOnFocus()).toBe(first);
      releasePreparation();
      await expect(first).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      beforeAutomaticCycle.mockResolvedValue(undefined);
      clock.milliseconds += 60_000;
      await state.coordinator.refreshOnFocus();
      expect(probe).toHaveBeenCalledOnce();
      clock.milliseconds += 59_999;
      await expect(state.coordinator.refreshOnFocus()).resolves.toEqual([]);
      expect(probe).toHaveBeenCalledOnce();
      clock.milliseconds += 1;
      await state.coordinator.refreshOnFocus();
      expect(probe).toHaveBeenCalledTimes(2);
    } finally {
      releasePreparation?.();
      await state.coordinator.dispose();
    }
  });

  it("checks exhausted quota on focus after sixty seconds without treating its future reset as proof", async () => {
    const clock = new MutableClock();
    const exhausted = timedSnapshot(IDS[0], clock, {
      windows: [{ ...snapshot(IDS[0]).windows[0]!, usedPercent: 100, remainingPercent: 0 }],
    });
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(() =>
      Promise.resolve({ snapshot: exhausted, httpStatus: 200 }),
    );
    const state = service(
      [{ ...account(IDS[0]), status: "quota-exhausted" }],
      { probe },
      { clock },
    );
    state.quotaSnapshots.saved.push(exhausted);
    clock.milliseconds += 60_000;
    try {
      await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
      await expect(state.coordinator.refreshOnFocus()).resolves.toMatchObject([
        { status: "refreshed" },
      ]);
      expect(probe).toHaveBeenCalledOnce();
      expect(state.repository.records.get(IDS[0])?.entity.status).toBe("quota-exhausted");
    } finally {
      await state.coordinator.dispose();
    }
  });

  it.each(["server", "rate-limited"] as const)(
    "does not bypass the shared five-minute %s backoff on focus",
    async (kind) => {
      const clock = new MutableClock();
      const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
        kind === "rate-limited"
          ? Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 429 })
          : Promise.reject(new QuotaRefreshProbeError("server", "Fixture outage")),
      );
      const state = service([account(IDS[0])], { probe }, { clock, maxAttempts: 1 });
      try {
        await state.coordinator.refresh(IDS[0]);
        clock.milliseconds += 60_000;
        await expect(state.coordinator.refreshOnFocus()).resolves.toEqual([]);
        await expect(state.coordinator.refreshAll(undefined, "window-focus")).resolves.toEqual([]);
        expect(probe).toHaveBeenCalledOnce();
        clock.milliseconds += 240_000;
        await state.coordinator.refreshOnFocus();
        expect(probe).toHaveBeenCalledTimes(2);
      } finally {
        await state.coordinator.dispose();
      }
    },
  );

  it.each([80, 200])(
    "bounds a focus sweep of %i accounts and keeps every account progressing",
    async (count) => {
      const clock = new MutableClock();
      const accounts = Array.from({ length: count }, (_, index) =>
        account(accountId(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`)),
      );
      let maximumActive = 0;
      let maximumPending = 0;
      const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) => {
        maximumActive = Math.max(maximumActive, state.coordinator.activeCount);
        maximumPending = Math.max(maximumPending, state.coordinator.pendingCount);
        return Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 });
      });
      const state = service(accounts, { probe }, { clock, maxPending: 0 });
      try {
        const outcomes = await state.coordinator.refreshOnFocus();
        expect(outcomes).toHaveLength(count);
        expect(outcomes.every((outcome) => outcome.status === "refreshed")).toBe(true);
        expect(new Set(probe.mock.calls.map(([input]) => input.accountId)).size).toBe(count);
        expect(maximumActive).toBeLessThanOrEqual(2);
        expect(maximumPending).toBe(0);
        await expect(state.coordinator.refreshOnFocus()).resolves.toEqual([]);
        expect(probe).toHaveBeenCalledTimes(count);
      } finally {
        await state.coordinator.dispose();
      }
    },
  );

  it("does not start a focus sweep after pause while native preparation is pending", async () => {
    let releasePreparation!: () => void;
    const beforeAutomaticCycle = vi.fn(
      () => new Promise<void>((resolve) => (releasePreparation = resolve)),
    );
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { beforeAutomaticCycle });
    try {
      const sweep = state.coordinator.refreshOnFocus();
      state.coordinator.stop();
      releasePreparation();
      await expect(sweep).resolves.toEqual([]);
      await expect(state.coordinator.refreshOnFocus()).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      expect(beforeAutomaticCycle).toHaveBeenCalledOnce();
    } finally {
      releasePreparation?.();
      await state.coordinator.dispose();
    }
  });

  it("cancels capacity-blocked focus admissions without cancelling shared manual work", async () => {
    let releaseProbe!: () => void;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise((resolve) => {
          releaseProbe = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
        }),
    );
    const state = service(
      [account(IDS[0]), account(IDS[1])],
      { probe },
      { maxConcurrent: 1, maxPending: 0 },
    );
    const manual = state.coordinator.refresh(IDS[0]);
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
    const sweep = state.coordinator.refreshOnFocus();
    try {
      await Promise.resolve();
      state.coordinator.stop();
      await expect(sweep).resolves.toEqual([]);
      expect(probe).toHaveBeenCalledOnce();
      releaseProbe();
      await expect(manual).resolves.toMatchObject({ status: "refreshed" });
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      releaseProbe?.();
      await state.coordinator.dispose();
    }
  });

  it("keeps existing authentication failures in Attention instead of probing them on focus", async () => {
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const requiresLogin: ManagedAccount = {
      ...account(IDS[0]),
      status: "reauth-required",
      issue: { code: "refresh-rejected", source: "credential-refresh", observedAt: NOW },
    };
    const state = service([requiresLogin, { ...account(IDS[1]), status: "error" }], { probe });
    try {
      await expect(state.coordinator.refreshOnFocus()).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      expect(state.repository.records.get(IDS[0])?.entity).toEqual(requiresLogin);
      expect(state.repository.records.get(IDS[1])?.entity.status).toBe("error");
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("does not probe a working account that moves to Attention during credential preparation", async () => {
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const beforeCredentialRead = vi.fn(async (id: AccountId) => {
      const current = state.repository.records.get(id)!;
      await state.repository.update(
        { ...current.entity, status: "reauth-required" },
        current.revision,
      );
    });
    const state = service([account(IDS[0])], { probe }, { beforeCredentialRead });
    try {
      await expect(state.coordinator.refreshOnFocus()).resolves.toMatchObject([
        { status: "cancelled", reason: "account-changed" },
      ]);
      expect(probe).not.toHaveBeenCalled();
      expect(state.repository.records.get(IDS[0])?.entity.status).toBe("reauth-required");
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("does not admit a focus account after pause during its freshness read", async () => {
    let releaseSnapshot!: () => void;
    const gate = new Promise<void>((resolve) => (releaseSnapshot = resolve));
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe });
    const read = vi.spyOn(state.quotaSnapshots, "latestForAccount").mockImplementation(async () => {
      await gate;
      return null;
    });
    try {
      const sweep = state.coordinator.refreshOnFocus();
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
      state.coordinator.stop();
      releaseSnapshot();
      await expect(sweep).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      releaseSnapshot?.();
      await state.coordinator.dispose();
    }
  });

  it("aborts an admitted focus probe on pause without publishing its late observation", async () => {
    let releaseProbe!: () => void;
    let probeSignal: AbortSignal | undefined;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id, signal }) =>
        new Promise((resolve) => {
          probeSignal = signal;
          releaseProbe = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
        }),
    );
    const state = service([account(IDS[0])], { probe });
    try {
      const sweep = state.coordinator.refreshOnFocus();
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
      state.coordinator.stop();
      expect(probeSignal?.aborted).toBe(true);
      await expect(sweep).resolves.toEqual([]);
      releaseProbe();
      await vi.waitFor(() => expect(state.coordinator.activeCount).toBe(0));
      expect(state.quotaSnapshots.saved).toEqual([]);
    } finally {
      releaseProbe?.();
      await state.coordinator.dispose();
    }
  });

  it("does not trust a future quota capture as a recent successful check on focus", async () => {
    const clock = new MutableClock();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    state.quotaSnapshots.saved.push(snapshot(IDS[0], { capturedAt: "2026-07-23T00:00:00.000Z" }));
    try {
      await expect(state.coordinator.refreshOnFocus()).resolves.toMatchObject([
        { status: "refreshed" },
      ]);
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("does not cancel the shared focus sweep when one observer stops waiting", async () => {
    let releaseProbe!: () => void;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise((resolve) => {
          releaseProbe = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
        }),
    );
    const state = service([account(IDS[0])], { probe });
    const controller = new AbortController();
    const observer = state.coordinator.refreshOnFocus(controller.signal);
    const shared = state.coordinator.refreshOnFocus();
    const cancelled = expect(observer).rejects.toThrow("Quota refresh cancelled");
    try {
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
      controller.abort();
      await cancelled;
      releaseProbe();
      await expect(shared).resolves.toMatchObject([{ status: "refreshed" }]);
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      releaseProbe?.();
      await state.coordinator.dispose();
    }
  });

  it("does not give an obsolete cancelled probe a focus cooldown before checking new credentials", async () => {
    let releaseProbe!: () => void;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise((resolve) => {
          releaseProbe = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
        }),
    );
    const state = service([account(IDS[0])], { probe });
    try {
      const first = state.coordinator.refreshOnFocus();
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
      await state.vault.put(IDS[0], {
        ...credential(IDS[0]),
        accessToken: "replacement-fixture-access-token",
        tokenVersion: 2,
      });
      releaseProbe();
      await expect(first).resolves.toMatchObject([
        { status: "cancelled", reason: "observation-obsolete" },
      ]);
      const second = state.coordinator.refreshOnFocus();
      await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
      releaseProbe();
      await expect(second).resolves.toMatchObject([{ status: "refreshed" }]);
    } finally {
      releaseProbe?.();
      await state.coordinator.dispose();
    }
  });

  it("continues the focus pool after a provider failure without retrying that failure on the next focus", async () => {
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      id === IDS[0]
        ? Promise.reject(new QuotaRefreshProbeError("server", "Fixture outage"))
        : Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const state = service([account(IDS[0]), account(IDS[1])], { probe }, { maxAttempts: 1 });
    try {
      await expect(state.coordinator.refreshOnFocus()).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ accountId: IDS[0], status: "retry-scheduled" }),
          expect.objectContaining({ accountId: IDS[1], status: "refreshed" }),
        ]),
      );
      expect(probe).toHaveBeenCalledTimes(2);
      await expect(state.coordinator.refreshOnFocus()).resolves.toEqual([]);
      expect(probe).toHaveBeenCalledTimes(2);
    } finally {
      await state.coordinator.dispose();
    }
  });

  it.each(["server", "auth", "no-data", "rate-limited", "credential-read"] as const)(
    "does not automatically repeat a manual %s outcome for at least five minutes",
    async (kind) => {
      const clock = new MutableClock();
      const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
        kind === "rate-limited" || kind === "credential-read"
          ? Promise.resolve({
              snapshot: timedSnapshot(id, clock),
              httpStatus: kind === "rate-limited" ? 429 : 200,
            })
          : Promise.reject(new QuotaRefreshProbeError(kind, "fixture")),
      );
      const beforeCredentialRead = vi.fn(() => {
        if (kind === "credential-read")
          return Promise.reject(new Error("fixture credential synchronization failure"));
        return Promise.resolve();
      });
      const state = service(
        [account(IDS[0])],
        { probe },
        { clock, maxAttempts: 1, beforeCredentialRead },
      );
      try {
        await state.coordinator.refresh(IDS[0]).catch(() => undefined);
        const calls = beforeCredentialRead.mock.calls.length;
        for (let minute = 1; minute < 5; minute += 1) {
          clock.milliseconds += 60_000;
          await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
          expect(beforeCredentialRead).toHaveBeenCalledTimes(calls);
        }
        clock.milliseconds += 60_000;
        await state.coordinator.refreshAll(undefined, "background");
        expect(beforeCredentialRead).toHaveBeenCalledTimes(calls + 1);
        await state.coordinator.refresh(IDS[0]).catch(() => undefined);
        expect(beforeCredentialRead).toHaveBeenCalledTimes(calls + 2);
      } finally {
        await state.coordinator.dispose();
      }
    },
  );

  it("waits for every exhausted window rather than the earliest individual reset", async () => {
    const clock = new MutableClock();
    const windows = [
      {
        ...snapshot(IDS[0]).windows[0]!,
        usedPercent: 100,
        remainingPercent: 0,
        resetsAt: new Date(clock.milliseconds + 120_000).toISOString(),
      },
      {
        ...snapshot(IDS[0]).windows[0]!,
        kind: "weekly" as const,
        usedPercent: 100,
        remainingPercent: 0,
        resetsAt: new Date(clock.milliseconds + 600_000).toISOString(),
      },
    ];
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    state.quotaSnapshots.saved.push(timedSnapshot(IDS[0], clock, { windows }));
    try {
      clock.milliseconds += 360_000;
      await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      clock.milliseconds += 240_000;
      await state.coordinator.refreshAll(undefined, "background");
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      await state.coordinator.dispose();
    }
  });

  it.each(["missing", "past"] as const)(
    "checks exhausted quota with a %s reset conservatively every five minutes",
    async (reset) => {
      const clock = new MutableClock();
      const window = { ...snapshot(IDS[0]).windows[0]! };
      delete window.resetsAt;
      const windows = [
        {
          ...window,
          usedPercent: 100,
          remainingPercent: 0,
          ...(reset === "past" ? { resetsAt: NOW } : {}),
        },
      ];
      const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
        Promise.resolve({ snapshot: timedSnapshot(id, clock, { windows }), httpStatus: 200 }),
      );
      const state = service([account(IDS[0])], { probe }, { clock });
      state.quotaSnapshots.saved.push(timedSnapshot(IDS[0], clock, { windows }));
      try {
        await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
        clock.milliseconds += 300_000;
        await state.coordinator.refreshAll(undefined, "background");
        expect(probe).toHaveBeenCalledOnce();
        clock.milliseconds += 60_000;
        await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
        expect(probe).toHaveBeenCalledOnce();
      } finally {
        await state.coordinator.dispose();
      }
    },
  );

  it("checks an available window whose known reset has just passed before normal freshness expiry", async () => {
    const clock = new MutableClock();
    const windows = [
      {
        ...snapshot(IDS[0]).windows[0]!,
        resetsAt: new Date(clock.milliseconds + 60_000).toISOString(),
      },
    ];
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    state.quotaSnapshots.saved.push(timedSnapshot(IDS[0], clock, { windows }));
    try {
      await state.coordinator.refreshAll(undefined, "background");
      expect(probe).not.toHaveBeenCalled();
      clock.milliseconds += 60_000;
      await state.coordinator.refreshAll(undefined, "background");
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("does not restore an exhausted account at an earlier reset callback", async () => {
    const clock = new MutableClock();
    const windows = [
      {
        ...snapshot(IDS[0]).windows[0]!,
        usedPercent: 100,
        remainingPercent: 0,
        resetsAt: new Date(clock.milliseconds + 120_000).toISOString(),
      },
      {
        ...snapshot(IDS[0]).windows[0]!,
        kind: "weekly" as const,
        usedPercent: 100,
        remainingPercent: 0,
        resetsAt: new Date(clock.milliseconds + 600_000).toISOString(),
      },
    ];
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock, { windows }), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    try {
      await state.coordinator.refresh(IDS[0]);
      const callback = state.resetScheduler.scheduled[0]?.onReset;
      clock.milliseconds += 120_000;
      callback?.({
        accountId: IDS[0],
        windowKind: "short",
        resetAt: clock.now().toISOString(),
        firedAt: clock.now().toISOString(),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(probe).toHaveBeenCalledOnce();
      clock.milliseconds += 480_000;
      callback?.({
        accountId: IDS[0],
        windowKind: "weekly",
        resetAt: clock.now().toISOString(),
        firedAt: clock.now().toISOString(),
      });
      await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("blocks saved reset callbacks and late manual rearming while automatic work is stopped", async () => {
    const clock = new MutableClock();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    try {
      await state.coordinator.refresh(IDS[0]);
      const callback = state.resetScheduler.scheduled[0]?.onReset;
      state.coordinator.stop();
      clock.milliseconds += 18_000_000;
      callback?.({
        accountId: IDS[0],
        windowKind: "short",
        resetAt: clock.now().toISOString(),
        firedAt: clock.now().toISOString(),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(probe).toHaveBeenCalledOnce();
      await state.coordinator.refresh(IDS[0]);
      expect(probe).toHaveBeenCalledTimes(2);
      expect(state.resetScheduler.scheduled).toHaveLength(1);
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("stops an automatic sweep while its due snapshot read is pending", async () => {
    let release!: (value: AccountQuotaSnapshot | null) => void;
    const pending = new Promise<AccountQuotaSnapshot | null>((resolve) => {
      release = resolve;
    });
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe });
    const latest = vi.spyOn(state.quotaSnapshots, "latestForAccount").mockReturnValue(pending);
    const sweep = state.coordinator.refreshAll(undefined, "background");
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(latest).toHaveBeenCalledOnce();
      state.coordinator.stop();
      release(null);
      await expect(sweep).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      release(null);
      await state.coordinator.dispose();
    }
  });

  it("forgets automatic failure backoff after an account leaves the enabled pool", async () => {
    const clock = new MutableClock();
    let fail = true;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      fail
        ? Promise.reject(new QuotaRefreshProbeError("server", "fixture"))
        : Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock, maxAttempts: 1 });
    try {
      await state.coordinator.refresh(IDS[0]);
      state.repository.records.delete(IDS[0]);
      await state.coordinator.refreshAll(undefined, "background");
      state.repository.records.set(IDS[0], { entity: account(IDS[0]), revision: 1 });
      fail = false;
      await state.coordinator.refreshAll(undefined, "background");
      expect(probe).toHaveBeenCalledTimes(2);
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("refreshes all due accounts even when reset notifications are not retained", async () => {
    const clock = new MutableClock();
    const accounts = Array.from({ length: 80 }, (_, index) =>
      account(accountId(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`)),
    );
    let peak = 0;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) => {
      peak = Math.max(peak, state.coordinator.activeCount);
      return Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 });
    });
    const state = service(
      accounts,
      { probe },
      { clock, resetScheduler: { schedule() {}, cancel: () => 0, dispose() {} } },
    );
    for (const item of accounts) {
      state.quotaSnapshots.saved.push(
        timedSnapshot(item.id, clock, {
          windows: [
            {
              ...snapshot(item.id).windows[0]!,
              resetsAt: new Date(clock.milliseconds + 60_000).toISOString(),
            },
          ],
        }),
      );
    }
    try {
      await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
      clock.milliseconds += 60_000;
      const outcomes = await state.coordinator.refreshAll(undefined, "background");
      expect(outcomes).toHaveLength(80);
      expect(outcomes.every((outcome) => outcome.status === "refreshed")).toBe(true);
      expect(probe).toHaveBeenCalledTimes(80);
      expect(peak).toBeLessThanOrEqual(2);
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("rechecks freshness after capacity becomes available", async () => {
    const clock = new MutableClock();
    let release!: () => void;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise((resolve) => {
          release = () => resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 });
        }),
    );
    const state = service(
      [account(IDS[0]), account(IDS[1])],
      { probe },
      { clock, maxConcurrent: 1, maxPending: 0 },
    );
    const latest = vi.spyOn(state.quotaSnapshots, "latestForAccount");
    const manual = state.coordinator.refresh(IDS[1]);
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
    const sweep = state.coordinator.refreshAll(undefined, "background");
    try {
      await vi.waitFor(() => expect(latest).toHaveBeenCalledWith(IDS[0]));
      state.quotaSnapshots.saved.push(timedSnapshot(IDS[0], clock));
      release();
      await manual;
      await expect(sweep).resolves.toEqual([]);
      expect(probe).toHaveBeenCalledOnce();
      expect(latest.mock.calls.filter(([id]) => id === IDS[0])).toHaveLength(2);
    } finally {
      release();
      await state.coordinator.dispose();
    }
  });

  it("backs off a timed-out probe without waiting for the uncooperative provider", async () => {
    vi.useFakeTimers();
    const clock = new MutableClock();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(() => new Promise<never>(() => undefined));
    const state = service(
      [account(IDS[0])],
      { probe },
      { clock, timeoutMs: 1, shutdownGraceMs: 0 },
    );
    try {
      const manual = state.coordinator.refresh(IDS[0]);
      await vi.advanceTimersByTimeAsync(1);
      await expect(manual).resolves.toMatchObject({ status: "timed-out" });
      clock.milliseconds += 60_000;
      await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      await state.coordinator.dispose();
      vi.useRealTimers();
    }
  });

  it("does not rearm reset work from a manual probe that completes after stop", async () => {
    let release!: () => void;
    const probe: QuotaRefreshProbe = {
      probe: ({ accountId: id }) =>
        new Promise((resolve) => {
          release = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
        }),
    };
    const state = service([account(IDS[0])], probe);
    const manual = state.coordinator.refresh(IDS[0]);
    try {
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      state.coordinator.stop();
      release();
      await expect(manual).resolves.toMatchObject({ status: "refreshed" });
      expect(state.resetScheduler.scheduled).toEqual([]);
    } finally {
      release();
      await state.coordinator.dispose();
    }
  });

  it("does not admit reset work after stop while its due snapshot read is pending", async () => {
    const clock = new MutableClock();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    let release!: (value: AccountQuotaSnapshot | null) => void;
    try {
      await state.coordinator.refresh(IDS[0]);
      const previous = state.quotaSnapshots.saved[0]!;
      const latest = vi.spyOn(state.quotaSnapshots, "latestForAccount").mockReturnValue(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      clock.milliseconds += 300_000;
      state.resetScheduler.scheduled[0]?.onReset({
        accountId: IDS[0],
        windowKind: "short",
        resetAt: clock.now().toISOString(),
        firedAt: clock.now().toISOString(),
      });
      expect(latest).toHaveBeenCalledOnce();
      state.coordinator.stop();
      release(previous);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      release?.(null);
      await state.coordinator.dispose();
    }
  });

  it("does not let a foreign-account snapshot postpone an enabled account's refresh", async () => {
    const clock = new MutableClock();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service([account(IDS[0])], { probe }, { clock });
    vi.spyOn(state.quotaSnapshots, "latestForAccount").mockResolvedValue(
      timedSnapshot(IDS[1], clock),
    );
    try {
      await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toMatchObject([
        { status: "refreshed", accountId: IDS[0] },
      ]);
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      await state.coordinator.dispose();
    }
  });

  it("keeps a sweep coalesced until slow workers finish when one due snapshot read fails", async () => {
    const clock = new MutableClock();
    let release!: () => void;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      id === IDS[1]
        ? new Promise((resolve) => {
            release = () => resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 });
          })
        : Promise.resolve({ snapshot: timedSnapshot(id, clock), httpStatus: 200 }),
    );
    const state = service(
      IDS.map((id) => account(id)),
      { probe },
      { clock },
    );
    const originalLatest = state.quotaSnapshots.latestForAccount.bind(state.quotaSnapshots);
    vi.spyOn(state.quotaSnapshots, "latestForAccount").mockImplementation((id) =>
      id === IDS[0]
        ? Promise.reject(new Error("fixture snapshot read failure"))
        : originalLatest(id),
    );
    const list = vi.spyOn(state.repository, "list");
    const sweep = state.coordinator.refreshAll(undefined, "background");
    let settled = false;
    void sweep.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    try {
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      expect(settled).toBe(false);
      expect(state.coordinator.refreshAll(undefined, "background")).toBe(sweep);
      expect(list).toHaveBeenCalledOnce();
      release();
      const outcomes = await sweep;
      expect(outcomes).toHaveLength(3);
      expect(outcomes).toContainEqual({
        accountId: IDS[0],
        status: "failed",
        attempts: 0,
        reason: "quota-refresh-failed",
      });
      expect(outcomes.filter((outcome) => outcome.status === "refreshed")).toHaveLength(2);
      expect(state.repository.records.get(IDS[0])?.entity.status).toBe("unknown");
      clock.milliseconds += 60_000;
      await expect(state.coordinator.refreshAll(undefined, "background")).resolves.toEqual([]);
      expect(probe).toHaveBeenCalledTimes(2);
    } finally {
      release?.();
      await state.coordinator.dispose();
    }
  });

  it.each([80, 200])(
    "refreshes every account in a %i-account sweep without overflowing the queue",
    async (count) => {
      const accounts = Array.from({ length: count }, (_, index) =>
        account(accountId(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`)),
      );
      let maximumActive = 0;
      let maximumPending = 0;
      const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) => {
        maximumActive = Math.max(maximumActive, state.coordinator.activeCount);
        maximumPending = Math.max(maximumPending, state.coordinator.pendingCount);
        return Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 });
      });
      const state = service(accounts, { probe });
      try {
        for (let cycle = 0; cycle < 2; cycle += 1) {
          const outcomes = await state.coordinator.refreshAll();
          expect(outcomes).toHaveLength(count);
          expect(outcomes.every((outcome) => outcome.status === "refreshed")).toBe(true);
        }
        expect(probe).toHaveBeenCalledTimes(count * 2);
        expect(maximumActive).toBeLessThanOrEqual(2);
        expect(maximumPending).toBeLessThanOrEqual(32);
        expect(state.coordinator.activeCount).toBe(0);
        expect(state.coordinator.pendingCount).toBe(0);
      } finally {
        await state.coordinator.dispose();
      }
    },
  );

  it.each(["preparation", "account-list"] as const)(
    "does not start a stopped automatic sweep after delayed %s",
    async (stage) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
        Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
      );
      const state = service(
        [account(IDS[0])],
        { probe },
        {
          ...(stage === "preparation" ? { beforeAutomaticCycle: () => gate } : {}),
        },
      );
      const list = vi.spyOn(state.repository, "list");
      if (stage === "account-list") {
        list.mockImplementation(async () => {
          await gate;
          return [...state.repository.records.values()];
        });
      }
      state.coordinator.start();
      if (stage === "account-list") await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));
      state.coordinator.stop();
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(probe).not.toHaveBeenCalled();
      await state.coordinator.dispose();
    },
  );

  it("waits for capacity occupied by independent work instead of dropping sweep accounts", async () => {
    const releases = new Map<AccountId, () => void>();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise((resolve) => {
          releases.set(id, () => resolve({ snapshot: snapshot(id), httpStatus: 200 }));
        }),
    );
    const state = service(
      IDS.map((id) => account(id)),
      { probe },
      { maxConcurrent: 1, maxPending: 0 },
    );
    const manual = state.coordinator.refresh(IDS[2]);
    await vi.waitFor(() => expect(releases.has(IDS[2])).toBe(true));
    const sweep = state.coordinator.refreshAll();
    const duplicate = state.coordinator.refreshAll();
    expect(sweep).toBe(duplicate);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(probe).toHaveBeenCalledTimes(1);
    expect(state.coordinator.pendingCount).toBe(0);
    releases.get(IDS[2])?.();
    await manual;
    await vi.waitFor(() => expect(releases.has(IDS[0])).toBe(true));
    releases.get(IDS[0])?.();
    await vi.waitFor(() => expect(releases.has(IDS[1])).toBe(true));
    releases.get(IDS[1])?.();
    // The external account was also in the sweep's target list, so it is checked again
    // after the original independent work has already completed.
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(4));
    releases.get(IDS[2])?.();
    const outcomes = await sweep;
    expect(outcomes).toHaveLength(3);
    expect(outcomes.every((outcome) => outcome.status === "refreshed")).toBe(true);
    await state.coordinator.dispose();
  });

  it.each(["stop", "dispose"] as const)(
    "%s releases a capacity-blocked automatic sweep without starting its tail",
    async (action) => {
      let release!: () => void;
      const probe = vi.fn<QuotaRefreshProbe["probe"]>(
        ({ accountId: id }) =>
          new Promise((resolve) => {
            release = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
          }),
      );
      const state = service(
        IDS.map((id) => account(id)),
        { probe },
        {
          maxConcurrent: 1,
          maxPending: 0,
          shutdownGraceMs: 0,
        },
      );
      const manual = state.coordinator.refresh(IDS[2]);
      await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
      const sweep = state.coordinator.refreshAll(undefined, "background");
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (action === "stop") state.coordinator.stop();
      else await state.coordinator.dispose();
      await expect(sweep).resolves.toEqual([]);
      release();
      await manual;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(probe).toHaveBeenCalledTimes(1);
      await state.coordinator.dispose();
    },
  );

  it("stops future automatic admissions but preserves manual work and rotates the next sweep", async () => {
    const releases = new Map<AccountId, () => void>();
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise((resolve) => {
          releases.set(id, () => resolve({ snapshot: snapshot(id), httpStatus: 200 }));
        }),
    );
    const state = service(
      IDS.map((id) => account(id)),
      { probe },
      { maxConcurrent: 1 },
    );
    const sweep = state.coordinator.refreshAll(undefined, "background");
    await vi.waitFor(() => expect(releases.has(IDS[0])).toBe(true));
    const manual = state.coordinator.refresh(IDS[0]);
    state.coordinator.stop();
    await expect(sweep).resolves.toEqual([]);
    releases.get(IDS[0])?.();
    await expect(manual).resolves.toMatchObject({ status: "refreshed" });
    expect(probe).toHaveBeenCalledTimes(1);
    const nextSweep = state.coordinator.refreshAll();
    for (const id of [IDS[1], IDS[2], IDS[0]]) {
      await vi.waitFor(() => expect(probe.mock.calls.at(-1)?.[0].accountId).toBe(id));
      releases.get(id)?.();
    }
    expect(await nextSweep).toHaveLength(3);
    await state.coordinator.dispose();
  });

  it("does not abort a shared sweep when one caller stops observing it", async () => {
    let release!: () => void;
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise((resolve) => {
          release = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
        }),
    );
    const state = service([account(IDS[0])], { probe });
    const controller = new AbortController();
    const observer = state.coordinator.refreshAll(controller.signal);
    const shared = state.coordinator.refreshAll();
    const rejected = expect(observer).rejects.toThrow("cancelled");
    controller.abort();
    await rejected;
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    release();
    expect(await shared).toMatchObject([{ status: "refreshed" }]);
    await state.coordinator.dispose();
  });

  it("reports rejected individual admissions without claiming a probe occurred", async () => {
    const observations: QuotaRefreshObservation[] = [];
    let release!: () => void;
    const state = service(
      IDS.map((id) => account(id)),
      {
        probe: ({ accountId: id }) =>
          new Promise((resolve) => {
            release = () => resolve({ snapshot: snapshot(id), httpStatus: 200 });
          }),
      },
      {
        maxConcurrent: 1,
        maxPending: 0,
        onOutcome: (observation) => observations.push(observation),
      },
    );
    const active = state.coordinator.refresh(IDS[0]);
    await expect(
      state.coordinator.refresh(IDS[1], undefined, "window-focus"),
    ).resolves.toMatchObject({ status: "queue-full" });
    expect(observations).toMatchObject([
      { trigger: "window-focus", outcome: { status: "queue-full", attempts: 0 } },
    ]);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    await active;
    await state.coordinator.dispose();
  });

  it("keeps a healthy account recoverable after a temporary quota outage", async () => {
    const probe = vi
      .fn<QuotaRefreshProbe["probe"]>()
      .mockRejectedValueOnce(new QuotaRefreshProbeError("server", "fixture"))
      .mockResolvedValueOnce({ snapshot: snapshot(IDS[0]), httpStatus: 200 });
    const state = service([{ ...account(IDS[0]), status: "ready" }], { probe }, { maxAttempts: 1 });
    await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({
      status: "retry-scheduled",
    });
    expect(state.repository.records.get(IDS[0])?.entity).toMatchObject({
      status: "cooldown",
      issue: { code: "service-unavailable" },
    });
    await state.coordinator.refresh(IDS[0]);
    expect(state.repository.records.get(IDS[0])?.entity.status).toBe("ready");
    expect(state.repository.records.get(IDS[0])?.entity).not.toHaveProperty("issue");
    await state.coordinator.dispose();
  });

  it.each(["refresh-rejected", "credential-missing"] as const)(
    "does not lose a newly proven %s refresh chain behind an older quota error",
    async (code) => {
      const state = service(
        [
          {
            ...account(IDS[0]),
            status: "error",
            issue: { code: "response-invalid", source: "quota-refresh", observedAt: NOW },
          },
        ],
        {
          probe: vi.fn(() => Promise.resolve({ snapshot: snapshot(IDS[0]), httpStatus: 200 })),
        },
      );
      if (code === "credential-missing")
        await state.vault.put(IDS[0], { ...credential(IDS[0]), refreshToken: "" });
      const refresh = new RefreshCoordinator({
        repository: state.repository,
        vault: state.vault,
        clock: new TestClock(),
        client: {
          refresh: () => Promise.reject(new OAuthRefreshClientError("invalid-grant", "fixture")),
        },
      });
      await refresh.refresh(IDS[0]);
      expect(state.repository.records.get(IDS[0])?.entity).toMatchObject({
        status: "reauth-required",
        issue: { code, source: "credential-refresh" },
      });
      await state.coordinator.refresh(IDS[0]);
      expect(state.repository.records.get(IDS[0])?.entity).toMatchObject({
        status: "reauth-required",
        issue: { code, source: "credential-refresh" },
      });
      await Promise.all([refresh.dispose(), state.coordinator.dispose()]);
    },
  );

  it.each(["success", "auth"] as const)(
    "ignores an old quota %s after its admission context changes",
    async (outcome) => {
      for (const replaceCredential of [false, true]) {
        let resolve!: (result: ProbeResult) => void;
        let reject!: (error: Error) => void;
        const probe = vi.fn(
          () =>
            new Promise<ProbeResult>((success, failure) => {
              resolve = success;
              reject = failure;
            }),
        );
        const state = service([account(IDS[0])], { probe });
        const pending = state.coordinator.refresh(IDS[0]);
        await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
        if (replaceCredential)
          await state.vault.put(IDS[0], {
            ...credential(IDS[0]),
            accessToken: "new-fixture-access",
            accountId: "new-fixture-provider",
            tokenVersion: 2,
          });
        const current = {
          ...account(IDS[0]),
          status: "reauth-required" as const,
          issue: {
            code: "authentication-rejected" as const,
            source: "quota-refresh" as const,
            observedAt: "2026-07-22T00:01:00.000Z",
            providerCode: "new_failure",
          },
        };
        await state.repository.update(current, 1);
        if (outcome === "success") resolve({ snapshot: snapshot(IDS[0]), httpStatus: 200 });
        else reject(new QuotaRefreshProbeError("auth", "old fixture"));
        await expect(pending).resolves.toMatchObject({
          status: "cancelled",
          reason: "observation-obsolete",
        });
        expect(state.repository.records.get(IDS[0])).toEqual({ entity: current, revision: 2 });
        expect(state.quotaSnapshots.saved).toHaveLength(0);
        expect(state.resetScheduler.scheduled).toHaveLength(0);
        await state.coordinator.dispose();
      }
    },
  );

  it.each(["reauth-required", "error"] as const)(
    "preserves %s and its original cause across repeated inconclusive quota failures",
    async (status) => {
      const original = {
        ...account(IDS[0]),
        status,
        issue: {
          code: "refresh-rejected" as const,
          source: "credential-refresh" as const,
          observedAt: NOW,
          httpStatus: 400,
          providerCode: "refresh_token_invalidated",
        },
      };
      let kind: ConstructorParameters<typeof QuotaRefreshProbeError>[0] = "server";
      const state = service(
        [original],
        { probe: vi.fn(() => Promise.reject(new QuotaRefreshProbeError(kind, "fixture"))) },
        { sleep: () => Promise.resolve() },
      );
      const previousSnapshot = snapshot(IDS[0]);
      await state.quotaSnapshots.save(previousSnapshot);
      for (kind of [
        "server",
        "network",
        "timeout",
        "protocol",
        "no-data",
        "entitlement",
        "auth",
      ] as const) {
        await state.coordinator.refresh(IDS[0]);
        expect(state.repository.records.get(IDS[0])?.entity).toEqual(original);
        expect(state.repository.records.get(IDS[0])?.revision).toBe(1);
        expect(await state.quotaSnapshots.latestForAccount(IDS[0])).toBe(previousSnapshot);
      }
      await state.coordinator.dispose();
    },
  );

  it.each(["available", "exhausted"] as const)(
    "uses genuine %s quota evidence only to repair a quota-origin attention cause",
    async (availability) => {
      const observation = snapshot(IDS[0], {
        windows: [
          {
            ...snapshot(IDS[0]).windows[0]!,
            usedPercent: availability === "exhausted" ? 100 : 25,
            remainingPercent: availability === "exhausted" ? 0 : 75,
          },
        ],
      });
      for (const source of ["quota-refresh", "credential-refresh", "account-check"] as const) {
        const original = {
          ...account(IDS[0]),
          status: "error" as const,
          issue: { code: "response-invalid" as const, source, observedAt: NOW },
        };
        const state = service([original], {
          probe: vi.fn(() => Promise.resolve({ snapshot: observation, httpStatus: 200 })),
        });
        await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({
          status: "refreshed",
        });
        const updated = state.repository.records.get(IDS[0])!.entity;
        if (source === "quota-refresh") {
          expect(updated.status).toBe(availability === "exhausted" ? "quota-exhausted" : "ready");
          expect(updated).not.toHaveProperty("issue");
        } else expect(updated).toEqual(original);
        expect(await state.quotaSnapshots.latestForAccount(IDS[0])).toBe(observation);
        await state.coordinator.dispose();
      }
    },
  );

  it("does not let a quota 200 repair an invalid refresh-token chain", async () => {
    const original = {
      ...account(IDS[0]),
      status: "reauth-required" as const,
      issue: {
        code: "refresh-rejected" as const,
        source: "credential-refresh" as const,
        observedAt: NOW,
      },
    };
    const state = service([original], {
      probe: vi.fn(() => Promise.resolve({ snapshot: snapshot(IDS[0]), httpStatus: 200 })),
    });
    await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({ status: "refreshed" });
    expect(state.repository.records.get(IDS[0])?.entity).toEqual(original);
    await state.coordinator.dispose();
  });

  it.each(["unknown", "contradictory"] as const)(
    "rejects an incomplete or %s quota 200 without replacing the last good observation",
    async (availability) => {
      const incomplete = snapshot(IDS[0], {
        windows:
          availability === "unknown"
            ? []
            : [{ ...snapshot(IDS[0]).windows[0]!, remainingPercent: 90 }],
      });
      const state = service([account(IDS[0])], {
        probe: vi.fn(() => Promise.resolve({ snapshot: incomplete, httpStatus: 200 })),
      });
      const good = snapshot(IDS[0]);
      await state.quotaSnapshots.save(good);
      await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({
        status: "failed",
        reason: availability === "unknown" ? "probe-no-data" : "probe-protocol",
      });
      expect(state.repository.records.get(IDS[0])?.entity.status).toBe("error");
      expect(await state.quotaSnapshots.latestForAccount(IDS[0])).toBe(good);
      expect(state.resetScheduler.scheduled).toHaveLength(0);
      await state.coordinator.dispose();
    },
  );

  it.each(["rate-limit", "quota-exhausted"] as const)(
    "keeps an unresolved attention cause during %s upstream feedback",
    async (kind) => {
      const original = {
        ...account(IDS[0]),
        status: "reauth-required" as const,
        issue: {
          code: "refresh-rejected" as const,
          source: "credential-refresh" as const,
          observedAt: NOW,
        },
      };
      const state = service(
        [original],
        { probe: vi.fn(() => new Promise<never>(() => {})) },
        { shutdownGraceMs: 1 },
      );
      await state.coordinator.recordUpstreamFailure({ accountId: IDS[0], kind });
      expect(state.repository.records.get(IDS[0])?.entity).toEqual(original);
      await state.coordinator.dispose();
    },
  );

  it("honors attention or disabled state committed while a quota probe is pending", async () => {
    for (const status of ["reauth-required", "disabled"] as const) {
      let release!: (result: ProbeResult) => void;
      const probe = vi.fn(
        () =>
          new Promise<ProbeResult>((resolve) => {
            release = resolve;
          }),
      );
      const state = service([account(IDS[0])], { probe });
      const pending = state.coordinator.refresh(IDS[0]);
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
      const concurrent = {
        ...account(IDS[0], status !== "disabled"),
        status,
        issue: {
          code: "refresh-rejected" as const,
          source: "credential-refresh" as const,
          observedAt: NOW,
        },
      };
      await state.repository.update(concurrent, 1);
      release({ snapshot: snapshot(IDS[0]), httpStatus: 200 });
      await pending;
      expect(state.repository.records.get(IDS[0])?.entity).toEqual(concurrent);
      await state.coordinator.dispose();
    }
  });

  it("does not mutate attention on cancellation or an overall probe deadline", async () => {
    for (const cancel of [true, false]) {
      const original = {
        ...account(IDS[0]),
        status: "reauth-required" as const,
        issue: {
          code: "refresh-rejected" as const,
          source: "credential-refresh" as const,
          observedAt: NOW,
        },
      };
      const probe = vi.fn(
        ({ signal }: Parameters<QuotaRefreshProbe["probe"]>[0]) =>
          new Promise<ProbeResult>((_, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new QuotaRefreshProbeError("cancelled", "fixture")),
              { once: true },
            );
          }),
      );
      const state = service([original], { probe }, { timeoutMs: 100, shutdownGraceMs: 1 });
      const pending = state.coordinator.refresh(IDS[0]);
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
      if (cancel) state.coordinator.cancel(IDS[0]);
      await expect(pending).resolves.toMatchObject({ status: cancel ? "cancelled" : "timed-out" });
      expect(state.repository.records.get(IDS[0])?.entity).toEqual(original);
      await state.coordinator.dispose();
    }
  });

  it("drains admitted local health feedback before disposal without starting a late probe", async () => {
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(() => new Promise<never>(() => {}));
    const state = service([account(IDS[0])], { probe }, { shutdownGraceMs: 5 });
    const originalUpdate = state.repository.update.bind(state.repository);
    let release!: () => void;
    const update = vi.spyOn(state.repository, "update").mockImplementation(async (...args) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return originalUpdate(...args);
    });
    const feedback = state.coordinator.recordUpstreamFailure({
      accountId: IDS[0],
      kind: "quota-exhausted",
    });
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
    let disposed = false;
    const stopping = state.coordinator.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    expect(disposed).toBe(false);
    release();
    await Promise.all([feedback, stopping]);
    expect(state.repository.records.get(IDS[0])?.entity.status).toBe("quota-exhausted");
    expect(probe).not.toHaveBeenCalled();
    await state.coordinator.recordUpstreamFailure({ accountId: IDS[0], kind: "rate-limit" });
    expect(update).toHaveBeenCalledOnce();
  });

  it("settles health feedback independently of an uncooperative reconciliation probe", async () => {
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(() => new Promise<never>(() => {}));
    const state = service([account(IDS[0])], { probe }, { shutdownGraceMs: 5, timeoutMs: 100 });
    await state.coordinator.recordUpstreamFailure({ accountId: IDS[0], kind: "rate-limit" });
    expect(state.repository.records.get(IDS[0])?.entity.status).toBe("cooldown");
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
    await state.coordinator.dispose();
    expect(state.coordinator.activeCount).toBe(0);
  });

  it("synchronizes a Codex-owned token before every quota probe", async () => {
    const probe = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const holder: { vault?: FakeVault } = {};
    const beforeCredentialRead = vi.fn((id: AccountId) => {
      holder.vault!.records.set(id, { ...credential(id), accessToken: "native-rotated-token" });
      return Promise.resolve();
    });
    const state = service([account(IDS[0])], { probe }, { beforeCredentialRead });
    holder.vault = state.vault;
    await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({ status: "refreshed" });
    expect(beforeCredentialRead).toHaveBeenCalledWith(IDS[0]);
    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "native-rotated-token" }),
    );
    await state.coordinator.dispose();
  });
  it("persists a normalized observation, updates availability, and schedules reset refresh", async () => {
    const clock = new MutableClock();
    const probeMock = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const probe: QuotaRefreshProbe = { probe: probeMock };
    const state = service(
      [
        {
          ...account(IDS[0]),
          issue: {
            code: "network-unavailable",
            observedAt: NOW,
            source: "quota-refresh",
          },
          status: "cooldown",
        },
      ],
      probe,
      { clock },
    );

    await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({
      status: "refreshed",
      attempts: 1,
      rateLimited: false,
    });
    expect(state.quotaSnapshots.saved).toEqual([snapshot(IDS[0])]);
    expect(state.repository.records.get(IDS[0])?.entity).toMatchObject({ status: "ready" });
    expect(state.repository.records.get(IDS[0])?.entity.issue).toBeUndefined();
    expect(state.resetScheduler.scheduled).toHaveLength(1);

    clock.milliseconds = Date.parse("2026-07-22T05:00:00.000Z");
    state.resetScheduler.scheduled[0]?.onReset({
      accountId: IDS[0],
      windowKind: "short",
      resetAt: "2026-07-22T05:00:00.000Z",
      firedAt: "2026-07-22T05:00:00.000Z",
    });
    await vi.waitFor(() => expect(probeMock).toHaveBeenCalledTimes(2));
    await state.coordinator.dispose();
  });

  it("prepares automatic cycles and reports their safe trigger and outcome", async () => {
    const beforeAutomaticCycle = vi.fn().mockResolvedValue(undefined);
    const onOutcome = vi.fn<(observation: QuotaRefreshObservation) => void>();
    const probe: QuotaRefreshProbe = {
      probe: vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
        Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
      ),
    };
    const state = service([account(IDS[0])], probe, { beforeAutomaticCycle, onOutcome });

    state.coordinator.start(30_000);
    await vi.waitFor(() => expect(onOutcome).toHaveBeenCalledOnce());

    expect(beforeAutomaticCycle).toHaveBeenCalledOnce();
    const observation = onOutcome.mock.calls[0]?.[0];
    expect(observation?.accountId).toBe(IDS[0]);
    expect(observation?.durationMs).toBeGreaterThanOrEqual(0);
    expect(observation?.trigger).toBe("background");
    expect(observation?.outcome.status).toBe("refreshed");
    await state.coordinator.dispose();
  });

  it("preserves an explicit visibility trigger in diagnostics", async () => {
    const onOutcome = vi.fn<(observation: QuotaRefreshObservation) => void>();
    const probe: QuotaRefreshProbe = {
      probe: vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
        Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
      ),
    };
    const state = service([account(IDS[0])], probe, { onOutcome });

    await state.coordinator.refresh(IDS[0], undefined, "window-focus");

    expect(onOutcome).toHaveBeenCalledWith(expect.objectContaining({ trigger: "window-focus" }));
    await state.coordinator.dispose();
  });

  it("keeps account snapshots independent and maps rate limits to cooldown", async () => {
    const probeMock = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({
        snapshot: snapshot(id, {
          windows: [
            {
              kind: id === IDS[0] ? "short" : "weekly",
              usedPercent: id === IDS[0] ? 100 : 10,
              remainingPercent: id === IDS[0] ? 0 : 90,
              resetsAt: id === IDS[0] ? "2026-07-22T05:00:00.000Z" : "2026-07-29T00:00:00.000Z",
              observedAt: NOW,
              source: "response-headers",
              confidence: "exact",
            },
          ],
        }),
        httpStatus: id === IDS[0] ? 429 : 200,
      }),
    );
    const probe: QuotaRefreshProbe = { probe: probeMock };
    const state = service([account(IDS[0]), account(IDS[1])], probe);
    await Promise.all([state.coordinator.refresh(IDS[0]), state.coordinator.refresh(IDS[1])]);

    expect(state.repository.records.get(IDS[0])?.entity.status).toBe("cooldown");
    expect(state.repository.records.get(IDS[1])?.entity.status).toBe("ready");
    expect(await state.quotaSnapshots.latestForAccount(IDS[0])).toMatchObject({
      accountId: IDS[0],
      windows: [{ kind: "short", usedPercent: 100 }],
    });
    expect(await state.quotaSnapshots.latestForAccount(IDS[1])).toMatchObject({
      accountId: IDS[1],
      windows: [{ kind: "weekly", usedPercent: 10 }],
    });
    await state.coordinator.dispose();
  });

  it("records an upstream quota failure, probes immediately, and restores ready state", async () => {
    const onOutcome = vi.fn<(observation: QuotaRefreshObservation) => void>();
    let finishProbe: ((result: ProbeResult) => void) | undefined;
    const probeMock = vi.fn<QuotaRefreshProbe["probe"]>(
      () =>
        new Promise<ProbeResult>((resolve) => {
          finishProbe = resolve;
        }),
    );
    const state = service([account(IDS[0])], { probe: probeMock }, { onOutcome });

    await state.coordinator.recordUpstreamFailure({
      accountId: IDS[0],
      kind: "quota-exhausted",
    });

    await vi.waitFor(() => expect(probeMock).toHaveBeenCalledOnce());
    expect(state.repository.records.get(IDS[0])?.entity.status).toBe("quota-exhausted");
    finishProbe?.({ snapshot: snapshot(IDS[0]), httpStatus: 200 });
    await vi.waitFor(() =>
      expect(state.repository.records.get(IDS[0])?.entity.status).toBe("ready"),
    );
    expect(state.repository.records.get(IDS[0])?.entity.status).toBe("ready");
    const observation = onOutcome.mock.calls[0]?.[0];
    expect(observation?.accountId).toBe(IDS[0]);
    expect(observation?.trigger).toBe("upstream-failure");
    expect(observation?.outcome.status).toBe("refreshed");
    await state.coordinator.dispose();
  });

  it("single-flights accounts and enforces concurrency and queue bounds", async () => {
    const releases: Array<() => void> = [];
    let active = 0;
    let maximum = 0;
    const probeMock = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise<ProbeResult>((resolve) => {
          active += 1;
          maximum = Math.max(maximum, active);
          releases.push(() => {
            active -= 1;
            resolve({ snapshot: snapshot(id), httpStatus: 200 });
          });
        }),
    );
    const probe: QuotaRefreshProbe = { probe: probeMock };
    const state = service([account(IDS[0]), account(IDS[1]), account(IDS[2])], probe, {
      maxConcurrent: 1,
      maxPending: 1,
    });
    const first = state.coordinator.refresh(IDS[0]);
    const duplicate = state.coordinator.refresh(IDS[0]);
    const queued = state.coordinator.refresh(IDS[1]);
    await expect(state.coordinator.refresh(IDS[2])).resolves.toMatchObject({
      status: "queue-full",
    });
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()?.();
    await Promise.all([first, duplicate]);
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()?.();
    await queued;
    expect(probeMock).toHaveBeenCalledTimes(2);
    expect(maximum).toBe(1);
    await state.coordinator.dispose();
  });

  it("uses bounded exponential backoff for retryable failures", async () => {
    const sleeps: number[] = [];
    const probe: QuotaRefreshProbe = {
      probe: vi.fn(() => Promise.reject(new QuotaRefreshProbeError("server", "temporary"))),
    };
    const state = service([account(IDS[0])], probe, {
      maxAttempts: 3,
      sleep: (delay) => {
        sleeps.push(delay);
        return Promise.resolve();
      },
    });
    await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({
      status: "retry-scheduled",
      attempts: 3,
      retryAt: "2026-07-22T00:00:00.400Z",
    });
    expect(sleeps).toEqual([100, 200]);
    expect(state.repository.records.get(IDS[0])?.entity.status).toBe("cooldown");
    await state.coordinator.dispose();
  });

  it("maps invalid credentials to reauthentication without exposing secrets", async () => {
    const probe: QuotaRefreshProbe = {
      probe: vi.fn(() => Promise.reject(new QuotaRefreshProbeError("auth", "rejected"))),
    };
    const state = service([account(IDS[0])], probe);
    const result = await state.coordinator.refresh(IDS[0]);
    expect(result).toEqual({
      accountId: IDS[0],
      status: "reauth-required",
      attempts: 1,
      reason: "probe-auth-failure",
    });
    expect(JSON.stringify(result)).not.toContain("access-");
    expect(state.repository.records.get(IDS[0])?.entity).toMatchObject({
      status: "reauth-required",
      issue: {
        code: "authentication-rejected",
        source: "quota-refresh",
      },
    });
    await state.coordinator.dispose();
  });

  it("does not persist a late probe result after timeout", async () => {
    const probeMock = vi.fn<QuotaRefreshProbe["probe"]>(
      ({ accountId: id }) =>
        new Promise<ProbeResult>((resolve) =>
          setTimeout(() => resolve({ snapshot: snapshot(id), httpStatus: 200 }), 20),
        ),
    );
    const probe: QuotaRefreshProbe = { probe: probeMock };
    const state = service([account(IDS[0])], probe, { timeoutMs: 5 });
    await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({
      status: "timed-out",
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(state.quotaSnapshots.saved).toHaveLength(0);
    await state.coordinator.dispose();
  });

  it("fails closed for missing credentials and skips disabled accounts in background cycles", async () => {
    const probeMock = vi.fn<QuotaRefreshProbe["probe"]>(({ accountId: id }) =>
      Promise.resolve({ snapshot: snapshot(id), httpStatus: 200 }),
    );
    const probe: QuotaRefreshProbe = { probe: probeMock };
    const state = service([account(IDS[0]), account(IDS[1], false)], probe);
    state.vault.records.delete(IDS[0]);
    await expect(state.coordinator.refresh(IDS[0])).resolves.toMatchObject({
      status: "missing-credential",
    });
    const outcomes = await state.coordinator.refreshAll();
    expect(outcomes).toHaveLength(1);
    expect(probeMock).not.toHaveBeenCalled();
    await state.coordinator.dispose();
  });

  it("validates bounds and finishes shutdown when a probe ignores cancellation", async () => {
    const probeMock = vi.fn<QuotaRefreshProbe["probe"]>(() => new Promise<never>(() => undefined));
    const probe: QuotaRefreshProbe = { probe: probeMock };
    expect(() => service([account(IDS[0])], probe, { maxAttempts: Number.NaN })).toThrow(
      "maxAttempts",
    );
    const state = service([account(IDS[0])], probe, { shutdownGraceMs: 5, timeoutMs: 100 });
    const work = state.coordinator.refresh(IDS[0]);
    await vi.waitFor(() => expect(probeMock).toHaveBeenCalledTimes(1));
    await state.coordinator.dispose();
    await expect(work).resolves.toMatchObject({ status: "cancelled", reason: "shutdown-timeout" });
    expect(state.coordinator.activeCount).toBe(0);
    expect(state.resetScheduler.disposed).toBe(true);
  });
});
