import {
  assessQuotaSnapshot,
  planQuotaCapacity,
  QuotaResetScheduler,
  withAccountAvailabilityObservation,
  type AccountAvailabilityEvidence,
  type AccountId,
  type AccountIssue,
  type AccountQuotaSnapshot,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
  type QuotaResetScheduleInput,
  type QuotaSnapshotRepository,
} from "@codex-switcher/core";

import type {
  OAuthCredentialVaultPort,
  OAuthStoredCredential,
} from "../accounts/account-enrollment.js";
import {
  credentialUnchanged,
  withCredentialMutationLock,
} from "../accounts/credential-mutation-lock.js";

const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_PENDING = 32;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_INTERVAL_MS = 60_000;
const REFRESH_AHEAD_MS = 60_000;
const AUTOMATIC_RETRY_DELAY_MS = 5 * 60_000;
const FOCUS_REVALIDATION_INTERVAL_MS = 60_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;

export type QuotaRefreshProbeFailureKind =
  "auth" | "cancelled" | "entitlement" | "network" | "no-data" | "protocol" | "server" | "timeout";

export type QuotaRefreshTrigger =
  | "account-change"
  | "background"
  | "manual"
  | "manual-all"
  | "native-import"
  | "quota-reset"
  | "tray-open"
  | "window-focus"
  | "upstream-failure";

export class QuotaRefreshProbeError extends Error {
  public constructor(
    public readonly kind: QuotaRefreshProbeFailureKind,
    message: string,
  ) {
    super(message);
    this.name = "QuotaRefreshProbeError";
  }
}

export interface QuotaRefreshProbe {
  probe(input: {
    readonly accountId: AccountId;
    readonly providerAccountId: string;
    readonly accessToken: string;
    readonly signal: AbortSignal;
  }): Promise<{ readonly snapshot: AccountQuotaSnapshot; readonly httpStatus: number }>;
}

export type QuotaRefreshOutcome =
  | {
      readonly accountId: AccountId;
      readonly status: "refreshed";
      readonly attempts: number;
      readonly capturedAt: string;
      readonly rateLimited: boolean;
    }
  | {
      readonly accountId: AccountId;
      readonly status:
        | "account-not-found"
        | "cancelled"
        | "disabled"
        | "failed"
        | "missing-credential"
        | "queue-full"
        | "reauth-required"
        | "retry-scheduled"
        | "timed-out";
      readonly attempts: number;
      readonly reason: string;
      readonly retryAt?: string;
    };

export interface QuotaResetSchedulePort {
  schedule(input: QuotaResetScheduleInput): unknown;
  cancel(accountId?: AccountId): number;
  dispose(): void;
}

export interface QuotaRefreshCoordinatorOptions {
  /** Disables provider probes and scheduling, not authoritative upstream health feedback. */
  readonly enabled?: boolean;
  readonly repository: AccountRepository;
  readonly quotaSnapshots: QuotaSnapshotRepository;
  readonly vault: OAuthCredentialVaultPort;
  readonly probe: QuotaRefreshProbe;
  readonly clock: Clock;
  readonly resetScheduler?: QuotaResetSchedulePort;
  readonly maxConcurrent?: number;
  readonly maxPending?: number;
  readonly maxAttempts?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly timeoutMs?: number;
  readonly shutdownGraceMs?: number;
  readonly sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>;
  readonly jitter?: (maxExclusiveMs: number) => number;
  readonly beforeAutomaticCycle?: () => Promise<void>;
  readonly beforeCredentialRead?: (accountId: AccountId) => Promise<void>;
  readonly onOutcome?: (observation: QuotaRefreshObservation) => void;
  readonly onStateChanged?: () => void;
}

export interface QuotaRefreshObservation {
  readonly accountId: AccountId;
  readonly durationMs: number;
  readonly outcome: QuotaRefreshOutcome;
  readonly trigger: QuotaRefreshTrigger;
}

export interface QuotaRefreshStatus {
  readonly state: "idle" | "queued" | "checking" | "paused";
  /** Background eligibility estimate, not a completion promise; focus/manual checks may run earlier. */
  readonly nextCheckNotBefore: string | null;
}

interface QuotaRefreshTask {
  readonly accountId: AccountId;
  readonly controller: AbortController;
  readonly promise: Promise<QuotaRefreshOutcome>;
  readonly trigger: QuotaRefreshTrigger;
  resolve: (outcome: QuotaRefreshOutcome) => void;
  reject: (error: unknown) => void;
  state: "done" | "queued" | "running";
}

interface QuotaRefreshSweep {
  readonly controller: AbortController;
  readonly promise: Promise<readonly QuotaRefreshOutcome[]>;
}

type QuotaRefreshSweepScope = "background" | "focus" | "manual";

interface QuotaObservationContext {
  readonly revision: number;
  readonly credential: OAuthStoredCredential | null;
  readonly signal: AbortSignal;
}

function defaultSleep(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("Quota refresh cancelled"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new Error("Quota refresh cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(new Error("Quota refresh cancelled"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("Quota refresh cancelled"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error("Quota refresh failed"));
      },
    );
  });
}

function isRetryable(kind: QuotaRefreshProbeFailureKind): boolean {
  return kind === "network" || kind === "server" || kind === "timeout";
}

function issueForFailure(kind: QuotaRefreshProbeFailureKind, observedAt: string): AccountIssue {
  const code: AccountIssue["code"] =
    kind === "auth"
      ? "authentication-rejected"
      : kind === "entitlement"
        ? "entitlement-required"
        : kind === "network"
          ? "network-unavailable"
          : kind === "server"
            ? "service-unavailable"
            : kind === "timeout"
              ? "request-timeout"
              : "response-invalid";
  return { code, source: "quota-refresh", observedAt };
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  name: string,
): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < minimum) {
    throw new RangeError(`${name} must be an integer greater than or equal to ${minimum}`);
  }
  return selected;
}

/** Main-process quota refresh orchestration with bounded work and no secret-bearing results. */
export class QuotaRefreshCoordinator {
  readonly #enabled: boolean;
  readonly #repository: AccountRepository;
  readonly #quotaSnapshots: QuotaSnapshotRepository;
  readonly #vault: OAuthCredentialVaultPort;
  readonly #probe: QuotaRefreshProbe;
  readonly #clock: Clock;
  readonly #resetScheduler: QuotaResetSchedulePort;
  readonly #maxConcurrent: number;
  readonly #maxPending: number;
  readonly #maxAttempts: number;
  readonly #baseBackoffMs: number;
  readonly #maxBackoffMs: number;
  readonly #timeoutMs: number;
  readonly #shutdownGraceMs: number;
  readonly #sleep: (delayMs: number, signal: AbortSignal) => Promise<void>;
  readonly #jitter: (maxExclusiveMs: number) => number;
  readonly #beforeAutomaticCycle: () => Promise<void>;
  readonly #beforeCredentialRead: (accountId: AccountId) => Promise<void>;
  readonly #onOutcome: (observation: QuotaRefreshObservation) => void;
  readonly #onStateChanged: () => void;
  readonly #tasks = new Map<AccountId, QuotaRefreshTask>();
  readonly #queue: QuotaRefreshTask[] = [];
  readonly #active = new Set<AccountId>();
  readonly #healthCommits = new Set<Promise<void>>();
  readonly #sweeps = new Map<QuotaRefreshSweepScope, QuotaRefreshSweep>();
  readonly #capacityWaiters = new Set<() => void>();
  readonly #automaticRetryAt = new Map<AccountId, number>();
  readonly #lastAttemptAt = new Map<AccountId, number>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #automaticPaused = false;
  #cycleGeneration = 0;
  #sweepCursor: AccountId | undefined;
  #cycleRunning = false;
  #disposed = false;

  public constructor(options: QuotaRefreshCoordinatorOptions) {
    const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new RangeError("maxConcurrent must be a positive integer");
    }
    this.#enabled = options.enabled ?? true;
    this.#repository = options.repository;
    this.#quotaSnapshots = options.quotaSnapshots;
    this.#vault = options.vault;
    this.#probe = options.probe;
    this.#clock = options.clock;
    this.#resetScheduler =
      options.resetScheduler ?? new QuotaResetScheduler({ clock: options.clock });
    this.#maxConcurrent = maxConcurrent;
    this.#maxPending = boundedInteger(options.maxPending, DEFAULT_MAX_PENDING, 0, "maxPending");
    this.#maxAttempts = boundedInteger(options.maxAttempts, DEFAULT_MAX_ATTEMPTS, 1, "maxAttempts");
    this.#baseBackoffMs = boundedInteger(
      options.baseBackoffMs,
      DEFAULT_BASE_BACKOFF_MS,
      0,
      "baseBackoffMs",
    );
    this.#maxBackoffMs = boundedInteger(
      options.maxBackoffMs,
      DEFAULT_MAX_BACKOFF_MS,
      this.#baseBackoffMs,
      "maxBackoffMs",
    );
    this.#timeoutMs = boundedInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, 1, "timeoutMs");
    this.#shutdownGraceMs = boundedInteger(
      options.shutdownGraceMs,
      DEFAULT_SHUTDOWN_GRACE_MS,
      0,
      "shutdownGraceMs",
    );
    this.#sleep = options.sleep ?? defaultSleep;
    this.#jitter = options.jitter ?? ((maximum) => Math.floor(Math.random() * maximum));
    this.#beforeAutomaticCycle = options.beforeAutomaticCycle ?? (() => Promise.resolve());
    this.#beforeCredentialRead = options.beforeCredentialRead ?? (() => Promise.resolve());
    this.#onOutcome = options.onOutcome ?? (() => undefined);
    this.#onStateChanged = options.onStateChanged ?? (() => undefined);
  }

  /** Read-only projection using the caller's existing snapshot, with no repository or provider work. */
  public statusFor(
    accountId: AccountId,
    snapshot: AccountQuotaSnapshot | null,
  ): QuotaRefreshStatus {
    if (this.#disposed || !this.#enabled) return { state: "paused", nextCheckNotBefore: null };
    const task = this.#tasks.get(accountId);
    if (task?.state === "queued") return { state: "queued", nextCheckNotBefore: null };
    if (task?.state === "running") return { state: "checking", nextCheckNotBefore: null };
    if (this.#automaticPaused || this.#timer === undefined) {
      return { state: "paused", nextCheckNotBefore: null };
    }
    const now = this.#clock.now();
    return {
      state: "idle",
      nextCheckNotBefore: new Date(
        Math.max(now.getTime(), this.#eligibilityAt(accountId, snapshot, now)),
      ).toISOString(),
    };
  }

  public refresh(
    accountId: AccountId,
    signal?: AbortSignal,
    trigger: QuotaRefreshTrigger = "manual",
  ): Promise<QuotaRefreshOutcome> {
    if (this.#disposed) return Promise.reject(new Error("Quota refresh coordinator is disposed"));
    if (!this.#enabled) {
      return Promise.resolve({
        accountId,
        status: "cancelled",
        attempts: 0,
        reason: "quota-probes-disabled",
      });
    }
    const existing = this.#tasks.get(accountId);
    if (existing !== undefined) return withAbort(existing.promise, signal);
    if (this.#tasks.size >= this.#maxConcurrent + this.#maxPending) {
      const outcome: QuotaRefreshOutcome = {
        accountId,
        status: "queue-full",
        attempts: 0,
        reason: "quota-refresh-queue-capacity",
      };
      this.#observe({ accountId, trigger }, outcome, Date.now());
      return Promise.resolve(outcome);
    }
    let resolveTask!: (outcome: QuotaRefreshOutcome) => void;
    let rejectTask!: (error: unknown) => void;
    const promise = new Promise<QuotaRefreshOutcome>((resolve, reject) => {
      resolveTask = resolve;
      rejectTask = reject;
    });
    const task: QuotaRefreshTask = {
      accountId,
      controller: new AbortController(),
      promise,
      trigger,
      resolve: resolveTask,
      reject: rejectTask,
      state: "queued",
    };
    this.#tasks.set(accountId, task);
    this.#queue.push(task);
    this.#notifyStateChanged();
    this.#pump();
    return withAbort(promise, signal);
  }

  /** A rolling sweep keeps only a fixed number of account requests in flight. */
  public refreshAll(
    signal?: AbortSignal,
    trigger: QuotaRefreshTrigger = "manual-all",
  ): Promise<readonly QuotaRefreshOutcome[]> {
    if (this.#disposed) return Promise.reject(new Error("Quota refresh coordinator is disposed"));
    if (!this.#enabled) return Promise.resolve([]);
    if (trigger === "window-focus") return this.refreshOnFocus(signal);
    // Forced/manual sweeps must remain independent of the automatic schedule.
    const automatic = trigger === "background";
    if (automatic && this.#automaticPaused) return Promise.resolve([]);
    const scope = automatic ? "background" : "manual";
    const existing = this.#sweeps.get(scope);
    if (existing !== undefined) return withAbort(existing.promise, signal);
    const controller = new AbortController();
    const promise = this.#refreshAll(controller.signal, trigger);
    const sweep = { controller, promise };
    this.#sweeps.set(scope, sweep);
    const cleanup = () => {
      if (this.#sweeps.get(scope) === sweep) this.#sweeps.delete(scope);
    };
    void promise.then(cleanup, cleanup);
    // As with refresh(), one caller aborts only its observation of shared work.
    return withAbort(promise, signal);
  }

  /** Revalidate the working pool on application focus without forcing probes or token rotation. */
  public refreshOnFocus(signal?: AbortSignal): Promise<readonly QuotaRefreshOutcome[]> {
    if (this.#disposed) return Promise.reject(new Error("Quota refresh coordinator is disposed"));
    if (!this.#enabled || this.#automaticPaused) return Promise.resolve([]);
    const existing = this.#sweeps.get("focus");
    if (existing !== undefined && !existing.controller.signal.aborted)
      return withAbort(existing.promise, signal);
    const controller = new AbortController();
    const generation = this.#cycleGeneration;
    const promise = (async () => {
      // As with background work, adopt any native access-token rotation before
      // reading credentials. A mode transition invalidates the entire batch.
      await this.#beforeAutomaticCycle();
      if (
        controller.signal.aborted ||
        this.#disposed ||
        this.#automaticPaused ||
        generation !== this.#cycleGeneration
      )
        return [];
      return this.#refreshAll(controller.signal, "window-focus", generation);
    })();
    const sweep = { controller, promise };
    this.#sweeps.set("focus", sweep);
    const cleanup = () => {
      if (this.#sweeps.get("focus") === sweep) this.#sweeps.delete("focus");
    };
    void promise.then(cleanup, cleanup);
    return withAbort(promise, signal);
  }

  async #refreshAll(
    signal: AbortSignal,
    trigger: QuotaRefreshTrigger,
    focusGeneration?: number,
  ): Promise<readonly QuotaRefreshOutcome[]> {
    const isActive = () =>
      !signal.aborted &&
      !this.#disposed &&
      (focusGeneration === undefined ||
        (!this.#automaticPaused && focusGeneration === this.#cycleGeneration));
    const accounts = await this.#repository.list();
    if (!isActive()) return [];
    const enabled = accounts.filter((account) => account.entity.enabled);
    const eligible = enabled.filter(
      (account) =>
        trigger !== "window-focus" ||
        (account.entity.status !== "reauth-required" && account.entity.status !== "error"),
    );
    const enabledIds = new Set(enabled.map((account) => account.entity.id));
    for (const id of this.#automaticRetryAt.keys()) {
      if (!enabledIds.has(id)) this.#automaticRetryAt.delete(id);
    }
    for (const id of this.#lastAttemptAt.keys()) {
      if (!enabledIds.has(id)) this.#lastAttemptAt.delete(id);
    }
    const cursor = eligible.findIndex((account) => account.entity.id === this.#sweepCursor);
    const ordered = [...eligible.slice(cursor + 1), ...eligible.slice(0, cursor + 1)];
    const outcomes: QuotaRefreshOutcome[] = [];
    let next = 0;
    const worker = async () => {
      while (isActive()) {
        const account = ordered[next++];
        if (account === undefined) return;
        const id = account.entity.id;
        try {
          let admitted = false;
          while (isActive()) {
            if (trigger === "background" && !(await this.#isAutomaticallyDue(id))) break;
            if (trigger === "window-focus" && !this.#tasks.has(id) && !(await this.#isFocusDue(id)))
              break;
            if (!isActive()) return;
            if (this.#tasks.has(id) || this.#tasks.size < this.#maxConcurrent + this.#maxPending) {
              admitted = true;
              break;
            }
            await this.#waitForCapacity(signal);
          }
          if (!isActive()) return;
          if (!admitted) continue;
          this.#sweepCursor = id;
          outcomes.push(await this.refresh(id, signal, trigger));
        } catch {
          if (!isActive()) return;
          const outcome: QuotaRefreshOutcome = {
            accountId: id,
            status: "failed",
            attempts: 0,
            reason: "quota-refresh-failed",
          };
          this.#recordAutomaticBackoff(outcome);
          outcomes.push(outcome);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.#maxConcurrent, ordered.length) }, worker),
    );
    return outcomes;
  }

  async #isFocusDue(accountId: AccountId): Promise<boolean> {
    const nowMs = this.#clock.now().getTime();
    if ((this.#automaticRetryAt.get(accountId) ?? 0) > nowMs) return false;
    const snapshot = await this.#quotaSnapshots.latestForAccount(accountId);
    const currentMs = this.#clock.now().getTime();
    if ((this.#automaticRetryAt.get(accountId) ?? 0) > currentMs) return false;
    const capturedAtMs =
      snapshot?.accountId === accountId ? Date.parse(snapshot.capturedAt) : Number.NaN;
    const latestObservation =
      Number.isFinite(capturedAtMs) && capturedAtMs <= currentMs
        ? capturedAtMs
        : Number.NEGATIVE_INFINITY;
    // Focus asks for recent evidence, not the automatic schedule's exhaustion
    // reset date. Shared failure backoff remains authoritative in both paths.
    return (
      currentMs -
        Math.max(
          latestObservation,
          this.#lastAttemptAt.get(accountId) ?? Number.NEGATIVE_INFINITY,
        ) >=
      FOCUS_REVALIDATION_INTERVAL_MS
    );
  }

  async #isAutomaticallyDue(accountId: AccountId): Promise<boolean> {
    if ((this.#automaticRetryAt.get(accountId) ?? 0) > this.#clock.now().getTime()) return false;
    const snapshot = await this.#quotaSnapshots.latestForAccount(accountId);
    const now = this.#clock.now();
    // Another trigger may have completed while the snapshot read was pending.
    if ((this.#automaticRetryAt.get(accountId) ?? 0) > now.getTime()) return false;
    // Eligibility is shared with the read-only status projection.
    return now.getTime() >= this.#eligibilityAt(accountId, snapshot, now);
  }

  #eligibilityAt(accountId: AccountId, snapshot: AccountQuotaSnapshot | null, now: Date): number {
    const nowMs = now.getTime();
    const retryAtMs = this.#automaticRetryAt.get(accountId) ?? 0;
    if (snapshot === null || snapshot.accountId !== accountId) return Math.max(nowMs, retryAtMs);
    const assessment = assessQuotaSnapshot(snapshot, now);
    if (assessment.hasContradiction || assessment.hasLowConfidence)
      return Math.max(nowMs, retryAtMs);
    const capturedAtMs = Date.parse(snapshot.capturedAt);
    const plan = planQuotaCapacity(snapshot);
    if (plan.availability === "exhausted") {
      const resets = plan.windows
        .filter((window) => window.state === "exhausted")
        .map((window) => (window.resetsAt === null ? Number.NaN : Date.parse(window.resetsAt)));
      const lastReset = Math.max(...resets);
      if (resets.length > 0 && resets.every(Number.isFinite) && lastReset > capturedAtMs) {
        // Every independent exhausted window must reset before capacity can recover.
        return Math.max(lastReset, retryAtMs);
      }
      // Missing resets, or a new observation still exhausted after its reported
      // reset, need conservative reconciliation rather than a minute-by-minute loop.
      return Math.max(capturedAtMs + AUTOMATIC_RETRY_DELAY_MS, retryAtMs);
    }
    // A reset callback may have been omitted by the bounded scheduler, or lost
    // during a pause. A known reset is a reason to probe, never proof of quota.
    const nextReset = Math.min(
      ...plan.windows
        .map((window) => (window.resetsAt === null ? Number.NaN : Date.parse(window.resetsAt)))
        .filter((resetAtMs) => resetAtMs > capturedAtMs),
    );
    return Math.max(
      Math.min(Date.parse(snapshot.staleAfter) - REFRESH_AHEAD_MS, nextReset),
      retryAtMs,
    );
  }

  #recordAutomaticBackoff(outcome: QuotaRefreshOutcome): void {
    if (outcome.status === "refreshed" && !outcome.rateLimited) {
      this.#automaticRetryAt.delete(outcome.accountId);
    } else if (
      outcome.status === "refreshed" ||
      outcome.status === "failed" ||
      outcome.status === "missing-credential" ||
      outcome.status === "reauth-required" ||
      outcome.status === "retry-scheduled" ||
      outcome.status === "timed-out"
    ) {
      const retryAt = outcome.status === "retry-scheduled" ? Date.parse(outcome.retryAt ?? "") : 0;
      this.#automaticRetryAt.set(
        outcome.accountId,
        Math.max(
          this.#clock.now().getTime() + AUTOMATIC_RETRY_DELAY_MS,
          Number.isFinite(retryAt) ? retryAt : 0,
        ),
      );
    } else if (outcome.status === "account-not-found" || outcome.status === "disabled") {
      this.#automaticRetryAt.delete(outcome.accountId);
    }
  }

  #scheduleReset(accountId: AccountId, snapshot: AccountQuotaSnapshot): void {
    if (this.#automaticPaused || this.#disposed) return;
    const generation = this.#cycleGeneration;
    this.#resetScheduler.schedule({
      accountId,
      snapshot,
      onReset: () => {
        void this.#refreshAfterReset(accountId, generation).catch(() => undefined);
      },
    });
  }

  async #refreshAfterReset(accountId: AccountId, generation: number): Promise<void> {
    if (this.#automaticPaused || this.#disposed || generation !== this.#cycleGeneration) return;
    if (!(await this.#isAutomaticallyDue(accountId))) return;
    if (this.#automaticPaused || this.#disposed || generation !== this.#cycleGeneration) return;
    await this.refresh(accountId, undefined, "quota-reset");
  }

  #waitForCapacity(signal: AbortSignal): Promise<void> {
    if (
      signal.aborted ||
      this.#disposed ||
      this.#tasks.size < this.#maxConcurrent + this.#maxPending
    ) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const wake = () => {
        this.#capacityWaiters.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      this.#capacityWaiters.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });
  }

  /**
   * Immediately feeds a provider-confirmed quota outcome into persisted
   * account health and schedules a fresh probe. The probe remains authoritative
   * for the eventual state because a plain 429 can also be transient server
   * throttling rather than exhausted quota.
   */
  public recordUpstreamFailure(input: {
    readonly accountId: AccountId;
    readonly kind: "rate-limit" | "quota-exhausted";
  }): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    const commit = (async () => {
      const target = input.kind === "quota-exhausted" ? "quota-exhausted" : "cooldown";
      // A background reconciliation may update the same row concurrently.
      // Regardless of that optimistic-write outcome, still enqueue the probe.
      await this.#updateStatus(input.accountId, target).catch(() => undefined);
      if (!this.#disposed) {
        void this.refresh(input.accountId, undefined, "upstream-failure").catch(() => undefined);
      }
    })().catch(() => undefined);
    this.#healthCommits.add(commit);
    void commit.finally(() => this.#healthCommits.delete(commit));
    return commit;
  }

  public start(intervalMs = DEFAULT_INTERVAL_MS): void {
    if (this.#disposed || !this.#enabled || this.#timer !== undefined) return;
    const interval = boundedInteger(intervalMs, DEFAULT_INTERVAL_MS, 30_000, "intervalMs");
    this.#automaticPaused = false;
    this.#timer = setInterval(() => void this.#runCycle(), interval);
    if (typeof this.#timer === "object" && "unref" in this.#timer) this.#timer.unref();
    this.#notifyStateChanged();
    void this.#runCycle();
  }

  public stop(): void {
    this.#cycleGeneration += 1;
    this.#automaticPaused = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#sweeps.get("background")?.controller.abort();
    this.#sweeps.get("focus")?.controller.abort();
    for (const task of this.#tasks.values()) {
      if (task.trigger === "window-focus") task.controller.abort();
    }
    this.#resetScheduler.cancel();
    this.#notifyStateChanged();
  }

  public cancel(accountId: AccountId): boolean {
    this.#resetScheduler.cancel(accountId);
    const task = this.#tasks.get(accountId);
    if (task === undefined) return false;
    task.controller.abort();
    this.#notifyStateChanged();
    return true;
  }

  public async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.stop();
    for (const sweep of this.#sweeps.values()) sweep.controller.abort();
    this.#resetScheduler.dispose();
    await Promise.allSettled(this.#healthCommits);
    const running = [...this.#tasks.values()].filter((task) => task.state === "running");
    for (const task of this.#tasks.values()) {
      task.controller.abort();
      if (task.state === "queued") {
        task.state = "done";
        task.resolve({
          accountId: task.accountId,
          status: "cancelled",
          attempts: 0,
          reason: "shutdown",
        });
        this.#tasks.delete(task.accountId);
      }
    }
    this.#queue.length = 0;
    await Promise.race([
      Promise.allSettled(running.map((task) => task.promise)),
      new Promise<void>((resolve) => setTimeout(resolve, this.#shutdownGraceMs)),
    ]);
    for (const task of running) {
      if (task.state === "done") continue;
      task.state = "done";
      task.resolve({
        accountId: task.accountId,
        status: "cancelled",
        attempts: 0,
        reason: "shutdown-timeout",
      });
      this.#active.delete(task.accountId);
      this.#tasks.delete(task.accountId);
    }
    this.#notifyStateChanged();
  }

  public get pendingCount(): number {
    return this.#queue.length;
  }

  public get activeCount(): number {
    return this.#active.size;
  }

  async #runCycle(): Promise<void> {
    if (this.#cycleRunning || this.#disposed) return;
    const generation = this.#cycleGeneration;
    this.#cycleRunning = true;
    try {
      await this.#beforeAutomaticCycle();
      if (this.#disposed || generation !== this.#cycleGeneration) return;
      await this.refreshAll(undefined, "background");
    } catch {
      // A failed preparation step skips this cycle without stopping later cycles.
    } finally {
      this.#cycleRunning = false;
      if (!this.#disposed && this.#timer !== undefined && generation !== this.#cycleGeneration) {
        void this.#runCycle();
      }
    }
  }

  #pump(): void {
    while (!this.#disposed && this.#active.size < this.#maxConcurrent) {
      const task = this.#queue.shift();
      if (task === undefined) return;
      task.state = "running";
      this.#active.add(task.accountId);
      this.#notifyStateChanged();
      void this.#run(task);
    }
  }

  async #run(task: QuotaRefreshTask): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    try {
      const execution = this.#refreshAccount(task.accountId, task.controller.signal, task.trigger);
      const timedOut = new Promise<QuotaRefreshOutcome>((resolve) => {
        timeout = setTimeout(() => {
          resolve({
            accountId: task.accountId,
            status: "timed-out",
            attempts: 0,
            reason: "quota-refresh-timeout",
          });
          task.controller.abort();
        }, this.#timeoutMs);
      });
      const outcome = await Promise.race([execution, timedOut]);
      void execution.catch(() => undefined);
      if (outcome.status !== "cancelled" && outcome.attempts > 0) {
        this.#lastAttemptAt.set(task.accountId, this.#clock.now().getTime());
      }
      this.#recordAutomaticBackoff(outcome);
      task.resolve(outcome);
      this.#observe(task, outcome, startedAt);
    } catch (error) {
      if (!task.controller.signal.aborted) {
        this.#recordAutomaticBackoff({
          accountId: task.accountId,
          status: "failed",
          attempts: 0,
          reason: "quota-refresh-failed",
        });
      }
      task.reject(error);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      task.state = "done";
      this.#active.delete(task.accountId);
      this.#tasks.delete(task.accountId);
      this.#pump();
      for (const wake of this.#capacityWaiters) wake();
      this.#notifyStateChanged();
    }
  }

  #notifyStateChanged(): void {
    try {
      this.#onStateChanged();
    } catch {
      // A UI observer must never affect admission, cancellation, or completion.
    }
  }

  #observe(
    task: Pick<QuotaRefreshTask, "accountId" | "trigger">,
    outcome: QuotaRefreshOutcome,
    startedAt: number,
  ): void {
    try {
      this.#onOutcome({
        accountId: task.accountId,
        durationMs: Math.max(0, Date.now() - startedAt),
        outcome,
        trigger: task.trigger,
      });
    } catch {
      // Diagnostics must never affect quota refresh completion.
    }
  }

  async #refreshAccount(
    accountId: AccountId,
    signal: AbortSignal,
    trigger: QuotaRefreshTrigger,
  ): Promise<QuotaRefreshOutcome> {
    const account = await this.#repository.findById(accountId);
    if (account === null) {
      return { accountId, status: "account-not-found", attempts: 0, reason: "account-not-found" };
    }
    if (!account.entity.enabled) {
      return { accountId, status: "disabled", attempts: 0, reason: "account-disabled" };
    }
    if (
      trigger === "window-focus" &&
      (account.entity.status === "reauth-required" || account.entity.status === "error")
    )
      return { accountId, status: "cancelled", attempts: 0, reason: "account-needs-attention" };
    if (signal.aborted) {
      return { accountId, status: "cancelled", attempts: 0, reason: "cancelled" };
    }
    await this.#beforeCredentialRead(accountId);
    const admission = await withCredentialMutationLock(this.#vault, accountId, async () => ({
      account: await this.#repository.findById(accountId),
      credential: await this.#vault.get(accountId),
    }));
    if (signal.aborted) {
      return { accountId, status: "cancelled", attempts: 0, reason: "cancelled" };
    }
    if (
      admission.account === null ||
      !admission.account.entity.enabled ||
      admission.account.entity.status === "disabled" ||
      (trigger === "window-focus" &&
        (admission.account.entity.status === "reauth-required" ||
          admission.account.entity.status === "error"))
    ) {
      return { accountId, status: "cancelled", attempts: 0, reason: "account-changed" };
    }
    const credential = admission.credential;
    const context: QuotaObservationContext = {
      revision: admission.account.revision,
      credential,
      signal,
    };
    if (
      credential === null ||
      credential.accessToken.length === 0 ||
      credential.accountId === undefined ||
      credential.accountId.trim().length === 0
    ) {
      if (
        !(await this.#updateStatus(
          accountId,
          "reauth-required",
          {
            code: "credential-missing",
            source: "quota-refresh",
            observedAt: this.#clock.now().toISOString(),
          },
          { context },
        ))
      )
        return { accountId, status: "cancelled", attempts: 0, reason: "observation-obsolete" };
      return {
        accountId,
        status: "missing-credential",
        attempts: 0,
        reason: "missing-quota-probe-credential",
      };
    }

    let attempts = 0;
    while (attempts < this.#maxAttempts) {
      attempts += 1;
      if (signal.aborted) {
        return { accountId, status: "cancelled", attempts, reason: "cancelled" };
      }
      try {
        const result = await this.#probe.probe({
          accountId,
          providerAccountId: credential.accountId,
          accessToken: credential.accessToken,
          signal,
        });
        if (signal.aborted) {
          return { accountId, status: "cancelled", attempts, reason: "cancelled" };
        }
        const plan = planQuotaCapacity(result.snapshot);
        if (plan.availability === "unknown" || plan.availability === "contradictory") {
          throw new QuotaRefreshProbeError(
            plan.availability === "unknown" ? "no-data" : "protocol",
            "Quota observation does not establish usable capacity data",
          );
        }
        const rateLimited = result.httpStatus === 429;
        const status = rateLimited
          ? "cooldown"
          : plan.availability === "exhausted"
            ? "quota-exhausted"
            : "ready";
        if (
          !(await this.#updateStatus(accountId, status, undefined, {
            context,
            evidence: "quota-refresh",
            snapshot: result.snapshot,
          }))
        ) {
          return { accountId, status: "cancelled", attempts, reason: "observation-obsolete" };
        }
        this.#scheduleReset(accountId, result.snapshot);
        return {
          accountId,
          status: "refreshed",
          attempts,
          capturedAt: result.snapshot.capturedAt,
          rateLimited,
        };
      } catch (error) {
        if (signal.aborted) {
          return { accountId, status: "cancelled", attempts, reason: "cancelled" };
        }
        const kind = error instanceof QuotaRefreshProbeError ? error.kind : "protocol";
        if (kind === "auth") {
          if (
            !(await this.#updateStatus(
              accountId,
              "reauth-required",
              issueForFailure(kind, this.#clock.now().toISOString()),
              { context },
            ))
          )
            return { accountId, status: "cancelled", attempts, reason: "observation-obsolete" };
          return { accountId, status: "reauth-required", attempts, reason: "probe-auth-failure" };
        }
        if (kind === "cancelled") {
          return { accountId, status: "cancelled", attempts, reason: "cancelled" };
        }
        if (!isRetryable(kind)) {
          if (
            !(await this.#updateStatus(
              accountId,
              "error",
              issueForFailure(kind, this.#clock.now().toISOString()),
              { context },
            ))
          )
            return { accountId, status: "cancelled", attempts, reason: "observation-obsolete" };
          return { accountId, status: "failed", attempts, reason: `probe-${kind}` };
        }
        const delayMs = this.#backoff(attempts);
        if (attempts >= this.#maxAttempts) {
          if (
            !(await this.#updateStatus(
              accountId,
              "cooldown",
              issueForFailure(kind, this.#clock.now().toISOString()),
              { context },
            ))
          )
            return { accountId, status: "cancelled", attempts, reason: "observation-obsolete" };
          return {
            accountId,
            status: "retry-scheduled",
            attempts,
            reason: `probe-${kind}`,
            retryAt: new Date(this.#clock.now().getTime() + delayMs).toISOString(),
          };
        }
        try {
          await this.#sleep(delayMs, signal);
        } catch {
          return { accountId, status: "cancelled", attempts, reason: "cancelled" };
        }
      }
    }
    return { accountId, status: "failed", attempts, reason: "attempt-limit" };
  }

  async #updateStatus(
    accountId: AccountId,
    target: ManagedAccount["status"],
    issue?: AccountIssue,
    observation: {
      readonly context?: QuotaObservationContext;
      readonly evidence?: AccountAvailabilityEvidence;
      readonly snapshot?: AccountQuotaSnapshot;
    } = {},
  ): Promise<boolean> {
    return withCredentialMutationLock(this.#vault, accountId, async () => {
      const account = await this.#repository.findById(accountId);
      if (account === null || !account.entity.enabled || account.entity.status === "disabled")
        return false;
      const context = observation.context;
      if (context !== undefined) {
        if (context.signal.aborted || context.revision !== account.revision) return false;
        const current = await this.#vault.get(accountId);
        if (
          context.credential === null
            ? current !== null
            : !credentialUnchanged(context.credential, current)
        )
          return false;
      }
      if (observation.snapshot !== undefined) await this.#quotaSnapshots.save(observation.snapshot);
      const updated = withAccountAvailabilityObservation(
        account.entity,
        target,
        observation.evidence ?? "failure",
        issue,
      );
      if (
        updated === account.entity ||
        (updated.status === account.entity.status && updated.issue === account.entity.issue)
      )
        return true;
      await this.#repository.update(
        { ...updated, updatedAt: this.#clock.now().toISOString() },
        account.revision,
      );
      return true;
    });
  }

  #backoff(attempt: number): number {
    const base = Math.min(this.#maxBackoffMs, this.#baseBackoffMs * 2 ** Math.max(0, attempt - 1));
    return Math.min(this.#maxBackoffMs, base + this.#jitter(Math.max(1, Math.floor(base / 2))));
  }
}
