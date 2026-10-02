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

describe("QuotaRefreshCoordinator", () => {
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
    const jobs = await state.coordinator.refreshAll();
    expect(jobs).toHaveLength(1);
    await Promise.all(jobs);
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
