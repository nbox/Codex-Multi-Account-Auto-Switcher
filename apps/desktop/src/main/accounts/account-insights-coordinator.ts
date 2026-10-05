import type { AccountId, Clock } from "@codex-switcher/core";
import type { CodexAccountInsights } from "@codex-switcher/codex-integration";

const ACCOUNT_INSIGHTS_CACHE_MS = 5 * 60_000;
const ACCOUNT_INSIGHTS_TIMEOUT_MS = 10_000;

export class AccountInsightsTimeoutError extends Error {
  public constructor() {
    super("Account insights timed out");
    this.name = "AccountInsightsTimeoutError";
  }
}

export interface AccountInsightsSource {
  get(accountId: AccountId, signal?: AbortSignal): Promise<CodexAccountInsights>;
}

export interface AccountInsightsSnapshot extends CodexAccountInsights {
  readonly accountId: AccountId;
  readonly fetchedAt: string;
}

export interface AccountInsightsReadOptions {
  readonly bypassCache?: boolean;
}

export interface AccountInsightsCoordinatorPort {
  get(accountId: AccountId, options?: AccountInsightsReadOptions): Promise<AccountInsightsSnapshot>;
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
  readonly #controllers = new Set<AbortController>();
  #closed = false;

  public constructor(
    private readonly source: AccountInsightsSource,
    private readonly clock: Clock,
    private readonly timeoutMs = ACCOUNT_INSIGHTS_TIMEOUT_MS,
  ) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
      throw new TypeError("Invalid insights timeout");
  }

  public get(
    accountId: AccountId,
    options: AccountInsightsReadOptions = {},
  ): Promise<AccountInsightsSnapshot> {
    if (this.#closed) return Promise.reject(new Error("Account insights are closed"));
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

    const controller = new AbortController();
    this.#controllers.add(controller);
    const timer = setTimeout(
      () => controller.abort(new AccountInsightsTimeoutError()),
      this.timeoutMs,
    );
    const bounded = new Promise<CodexAccountInsights>((resolve, reject) => {
      controller.signal.addEventListener(
        "abort",
        () =>
          reject(
            controller.signal.reason instanceof Error
              ? controller.signal.reason
              : new Error("Account read cancelled"),
          ),
        {
          once: true,
        },
      );
      // Abort is propagated into credential admission and network reads. The race
      // also bounds a dependency that does not honour cancellation.
      try {
        this.source.get(accountId, controller.signal).then(resolve, reject);
      } catch (error) {
        reject(error instanceof Error ? error : new Error("Account read failed"));
      }
    });
    const promise = bounded
      .then((insights): AccountInsightsSnapshot => {
        if (controller.signal.aborted) throw controller.signal.reason;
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
        clearTimeout(timer);
        this.#controllers.delete(controller);
        if (this.#requests.get(accountId)?.promise === promise) this.#requests.delete(accountId);
      });
    this.#requests.set(accountId, { generation, promise });
    return promise;
  }

  public close(): void {
    this.#closed = true;
    for (const controller of this.#controllers)
      controller.abort(new Error("Account insights are closed"));
    this.#cache.clear();
  }

  public invalidate(accountId: AccountId): void {
    this.#cache.delete(accountId);
    this.#generations.set(accountId, this.#generation(accountId) + 1);
  }

  #generation(accountId: AccountId): number {
    return this.#generations.get(accountId) ?? 0;
  }
}
