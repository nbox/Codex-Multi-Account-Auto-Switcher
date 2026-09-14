import {
  assessQuotaSnapshot,
  classifyAccountPlan,
  presentQuotaWindow,
  type AccountId,
  type AccountQuotaSnapshot,
  type AccountRepository,
  type AutomaticAccountPoolMode,
  type AutomaticRoutingPolicyRepository,
  type Clock,
  type ManagedAccount,
  type ManualPinRepository,
  type ModelAccessState,
  type QuotaSnapshotRepository,
  type QuotaWindow,
} from "@codex-switcher/core";

import type { AccountModelAccessPort } from "./account-model-catalog.js";

const MAX_MODEL_LENGTH = 256;

export interface AutomaticPoolQuotaWindow {
  readonly remainingPercent: number;
  readonly coveredAccountCount: number;
  /** The first account-specific replenishment, not a reset of the entire pool. */
  readonly nextPartialResetAt: string | null;
}

export interface AutomaticPoolQuotaProjection {
  readonly poolMode: AutomaticAccountPoolMode;
  readonly pinned: boolean;
  readonly model: string | null;
  readonly accountCount: number;
  readonly routableAccountCount: number;
  readonly freshAccountCount: number;
  readonly staleAccountCount: number;
  readonly short: AutomaticPoolQuotaWindow | null;
  readonly weekly: AutomaticPoolQuotaWindow | null;
  readonly generatedAt: string;
}

export interface AutomaticPoolQuotaProjectionSource {
  read(): Promise<AutomaticPoolQuotaProjection>;
}

export class AutomaticPoolModelContext {
  #model: string | null = null;

  public observe(model: string): void {
    const value = model.trim();
    if (value.length > 0 && value.length <= MAX_MODEL_LENGTH) this.#model = value;
  }

  public current(): string | null {
    return this.#model;
  }
}

interface ProjectedAccount {
  readonly account: ManagedAccount;
  readonly snapshot: AccountQuotaSnapshot | null;
  readonly selectionSnapshot: AccountQuotaSnapshot | null;
}

function isCredentialUsable(account: ManagedAccount): boolean {
  return (
    account.enabled &&
    account.status !== "disabled" &&
    account.status !== "reauth-required" &&
    account.status !== "error" &&
    account.status !== "unknown"
  );
}

function isRoutable(account: ManagedAccount): boolean {
  return account.status === "ready" || account.status === "refreshing";
}

function hasStageCapacity(
  item: ProjectedAccount,
  strategy: "active-first" | "quota-aware" | "round-robin",
  now: Date,
): boolean {
  if (!isRoutable(item.account)) return false;
  if (strategy !== "quota-aware") return true;
  const assessment = assessQuotaSnapshot(item.selectionSnapshot, now);
  return assessment.state === "fresh" && assessment.capacityAvailability === "available";
}

function isInConfiguredPool(
  account: ManagedAccount,
  mode: AutomaticAccountPoolMode,
  customIds: ReadonlySet<AccountId>,
): boolean {
  if (mode === "custom") return customIds.has(account.id);
  if (mode === "paid" || mode === "free") return classifyAccountPlan(account.plan) === mode;
  if (mode === "free-first") return classifyAccountPlan(account.plan) !== "unknown";
  return true;
}

function usableRemainingPercent(window: QuotaWindow): number | null {
  const presented = presentQuotaWindow(window, 0);
  if (presented.state === "contradictory" || presented.confidence === "unknown") return null;
  const value =
    presented.remainingPercent ??
    (presented.usedPercent === null ? null : 100 - presented.usedPercent);
  return value === null || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, value));
}

function preferredWindow(
  snapshot: AccountQuotaSnapshot | null,
  kind: "short" | "weekly",
): QuotaWindow | null {
  if (snapshot === null) return null;
  const candidates = snapshot.windows.filter((window) => window.kind === kind);
  if (candidates.length === 0) return null;
  const expectedDuration = kind === "short" ? 5 * 60 * 60 : 7 * 24 * 60 * 60;
  return (
    candidates.toSorted((left, right) => {
      const leftDistance = Math.abs((left.durationSeconds ?? expectedDuration) - expectedDuration);
      const rightDistance = Math.abs(
        (right.durationSeconds ?? expectedDuration) - expectedDuration,
      );
      if (leftDistance !== rightDistance) return leftDistance - rightDistance;
      return Date.parse(right.observedAt) - Date.parse(left.observedAt);
    })[0] ?? null
  );
}

function poolWindow(
  accounts: readonly ProjectedAccount[],
  kind: "short" | "weekly",
  now: Date,
): AutomaticPoolQuotaWindow | null {
  const values: number[] = [];
  const resetTimes: number[] = [];
  for (const item of accounts) {
    const window = preferredWindow(item.snapshot, kind);
    if (window === null) continue;
    const remaining = usableRemainingPercent(window);
    if (remaining === null) continue;
    values.push(remaining);
    if (window.resetsAt !== undefined) {
      const resetAt = Date.parse(window.resetsAt);
      if (Number.isFinite(resetAt) && resetAt > now.getTime()) resetTimes.push(resetAt);
    }
  }
  if (values.length === 0) return null;
  return {
    // Pool percentages are additive: 250% means that the eligible accounts
    // have two and a half full-account quotas left between them.
    remainingPercent: values.reduce((total, value) => total + value, 0),
    coveredAccountCount: values.length,
    nextPartialResetAt:
      resetTimes.length === 0 ? null : new Date(Math.min(...resetTimes)).toISOString(),
  };
}

async function modelState(
  modelAccess: AccountModelAccessPort | undefined,
  accountId: AccountId,
  model: string | null,
): Promise<ModelAccessState> {
  if (modelAccess === undefined || model === null) return "supported";
  try {
    return await modelAccess.access(accountId, model, AbortSignal.timeout(10_000));
  } catch {
    return "unknown";
  }
}

/**
 * Builds the read-only quota projection shown inside Codex. Percentages are
 * summed account-equivalents and are deliberately labelled as a pool; they never
 * replace the native account's own quota values.
 */
export class RepositoryAutomaticPoolQuotaProjectionSource implements AutomaticPoolQuotaProjectionSource {
  public constructor(
    private readonly options: {
      readonly accounts: AccountRepository;
      readonly manualPins: ManualPinRepository;
      readonly quotaSnapshots: QuotaSnapshotRepository;
      readonly automaticPolicy: AutomaticRoutingPolicyRepository;
      readonly clock: Clock;
      readonly modelContext: AutomaticPoolModelContext;
      readonly modelAccess?: AccountModelAccessPort;
    },
  ) {}

  public async read(): Promise<AutomaticPoolQuotaProjection> {
    const now = this.options.clock.now();
    const [records, policy, globalPin] = await Promise.all([
      this.options.accounts.list(),
      this.options.automaticPolicy.get(),
      this.options.manualPins.getGlobalManualPin(),
    ]);
    const poolMode = policy.accountPoolMode ?? "compatible";
    const customIds = new Set(policy.customAccountIds ?? []);
    const configured = records
      .map(({ entity }) => entity)
      .filter((account) =>
        globalPin === null
          ? isInConfiguredPool(account, poolMode, customIds)
          : account.id === globalPin,
      )
      .filter(isCredentialUsable);
    const model = this.options.modelContext.current();
    const accessStates = await Promise.all(
      configured.map((account) =>
        modelState(this.options.modelAccess, account.id, model).then((state) => ({
          account,
          state,
        })),
      ),
    );
    const requireCompatibility = policy.requireModelCompatibility ?? true;
    const compatible = accessStates
      .filter(({ state }) =>
        requireCompatibility ? state === "supported" : state !== "unsupported",
      )
      .map(({ account }) => account);
    const projected = await Promise.all(
      compatible.map(async (account) => {
        const selectionSnapshot = await this.options.quotaSnapshots.latestForAccount(
          account.id,
          model ?? undefined,
        );
        return {
          account,
          selectionSnapshot,
          snapshot:
            selectionSnapshot ??
            (model === null
              ? null
              : await this.options.quotaSnapshots.latestForAccount(account.id)),
        };
      }),
    );
    const stagedProjected =
      poolMode === "free-first"
        ? (() => {
            const free = projected.filter(
              ({ account }) => classifyAccountPlan(account.plan) === "free",
            );
            const paid = projected.filter(
              ({ account }) => classifyAccountPlan(account.plan) === "paid",
            );
            const freeHasCapacity = free.some((item) =>
              hasStageCapacity(item, policy.strategy, now),
            );
            return freeHasCapacity ? free : paid;
          })()
        : projected;
    const freshAccountCount = stagedProjected.filter(
      ({ snapshot }) => snapshot !== null && Date.parse(snapshot.staleAfter) > now.getTime(),
    ).length;
    const observedAccountCount = stagedProjected.filter(({ snapshot }) => snapshot !== null).length;
    return {
      poolMode,
      pinned: globalPin !== null,
      model,
      accountCount: stagedProjected.length,
      routableAccountCount: stagedProjected.filter(({ account }) => isRoutable(account)).length,
      freshAccountCount,
      staleAccountCount: Math.max(0, observedAccountCount - freshAccountCount),
      short: poolWindow(stagedProjected, "short", now),
      weekly: poolWindow(stagedProjected, "weekly", now),
      generatedAt: now.toISOString(),
    };
  }
}
