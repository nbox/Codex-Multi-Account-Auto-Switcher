import type { AccountId, Clock } from "@codex-switcher/core";
import type { CodexAccountInsights } from "@codex-switcher/codex-integration";

const ACCOUNT_INSIGHTS_CACHE_MS = 5 * 60_000;

export interface AccountInsightsSource {
  get(accountId: AccountId): Promise<CodexAccountInsights>;
}

export interface AccountInsightsSnapshot extends CodexAccountInsights {
  readonly accountId: AccountId;
  readonly fetchedAt: string;
}

export interface AccountInsightsReadOptions {
  readonly bypassCache?: boolean;
}

export interface AccountInsightsCoordinatorPort {
  get(
    accountId: AccountId,
    options?: AccountInsightsReadOptions,
  ): Promise<AccountInsightsSnapshot>;
  invalidate(accountId: AccountId): void;
}

interface CachedSnapshot {
  readonly expiresAt: number;
  readonly generation: number;
  readonly snapshot: AccountInsightsSnapshot;
}

interface PendingSnapshot {
  readonly generation: number;
  readonly promise: Promise<AccountInsightsSnapshot>;
}

export class AccountInsightsCoordinator implements AccountInsightsCoordinatorPort {
  readonly #cache = new Map<AccountId, CachedSnapshot>();
  readonly #requests = new Map<AccountId, PendingSnapshot>();
  readonly #generations = new Map<AccountId, number>();

  public constructor(
    private readonly source: AccountInsightsSource,
    private readonly clock: Clock,
  ) {}

  public get(
    accountId: AccountId,
    options: AccountInsightsReadOptions = {},
  ): Promise<AccountInsightsSnapshot> {
    const generation = this.#generation(accountId);
    const now = this.clock.now();
    const cached = this.#cache.get(accountId);
    if (
      options.bypassCache !== true &&
      cached !== undefined &&
      cached.generation === generation &&
      cached.expiresAt > now.getTime()
    ) {
      return Promise.resolve(cached.snapshot);
    }
    const pending = this.#requests.get(accountId);
    if (pending !== undefined && pending.generation === generation) return pending.promise;

    const promise = this.source
      .get(accountId)
      .then((insights): AccountInsightsSnapshot => {
        const fetchedAt = this.clock.now();
        const snapshot = { accountId, fetchedAt: fetchedAt.toISOString(), ...insights };
        if (this.#generation(accountId) === generation) {
          this.#cache.set(accountId, {
            expiresAt: fetchedAt.getTime() + ACCOUNT_INSIGHTS_CACHE_MS,
            generation,
            snapshot,
          });
        }
        return snapshot;
      })
      .finally(() => {
        if (this.#requests.get(accountId)?.promise === promise) this.#requests.delete(accountId);
      });
    this.#requests.set(accountId, { generation, promise });
    return promise;
  }

  public invalidate(accountId: AccountId): void {
    this.#cache.delete(accountId);
    this.#generations.set(accountId, this.#generation(accountId) + 1);
  }

  #generation(accountId: AccountId): number {
    return this.#generations.get(accountId) ?? 0;
  }
}
