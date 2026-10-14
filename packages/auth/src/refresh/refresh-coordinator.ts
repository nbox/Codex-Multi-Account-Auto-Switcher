import {
  accountId,
  normalizeAccountEmail,
  withAccountAvailabilityObservation,
  type AccountId,
  type AccountIssue,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";

import { OAuthRefreshClientError, type OAuthRefreshClient } from "../oauth/refresh-client.js";
import type { OAuthTokenCredential } from "../oauth/token-exchange.js";
import type {
  OAuthCredentialVaultPort,
  OAuthStoredCredential,
} from "../accounts/account-enrollment.js";
import { mergeAccountIdentityMetadata } from "../accounts/account-metadata-reconciler.js";
import {
  credentialUnchanged,
  withCredentialMutationLock,
} from "../accounts/credential-mutation-lock.js";
import { extractOAuthIdentity } from "../identity/identity-extractor.js";

const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;
const DEFAULT_EXPIRY_SKEW_MS = 5 * 60_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;
const DEFAULT_TRANSITION_DRAIN_TIMEOUT_MS = 45_000;

export type RefreshOutcome =
  | {
      readonly accountId: AccountId;
      readonly status: "refreshed";
      readonly accessToken: string;
      readonly expiresAt: string;
      readonly attempts: number;
      readonly refreshTokenRotated: boolean;
    }
  | {
      readonly accountId: AccountId;
      readonly status:
        | "account-not-found"
        | "disabled"
        | "missing-credential"
        | "reauth-required"
        | "retry-scheduled"
        | "queue-full"
        | "timed-out"
        | "cancelled"
        | "failed";
      readonly attempts: number;
      readonly reason: string;
      readonly retryAt?: string;
    };

export type RefreshCoordinatorErrorCode =
  "DISPOSED" | "INVALID_CONFIGURATION" | "ROLLBACK_REQUIRED" | "TRANSITION_DRAIN_TIMEOUT";

export type RefreshTransitionBarrierState = "idle" | "draining" | "frozen";

export class RefreshCoordinatorError extends Error {
  public constructor(
    public readonly code: RefreshCoordinatorErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RefreshCoordinatorError";
  }
}

export interface RefreshCoordinatorOptions {
  readonly repository: AccountRepository;
  readonly vault: OAuthCredentialVaultPort;
  readonly client: OAuthRefreshClient;
  readonly clock: Clock;
  readonly maxConcurrent?: number;
  readonly maxPending?: number;
  readonly maxAttempts?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly expirySkewMs?: number;
  readonly refreshTimeoutMs?: number;
  readonly shutdownGraceMs?: number;
  readonly sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>;
  readonly jitter?: (maxExclusiveMs: number) => number;
  /** A native Codex session may own a rotating refresh token instead. */
  readonly mayRefresh?: (accountId: AccountId) => boolean;
  readonly onTransitionBarrierStateChanged?: (state: RefreshTransitionBarrierState) => void;
}

interface RefreshTask {
  readonly accountId: AccountId;
  readonly controller: AbortController;
  readonly promise: Promise<RefreshOutcome>;
  resolve: (outcome: RefreshOutcome) => void;
  reject: (error: unknown) => void;
  state: "queued" | "running" | "done";
}

function defaultSleep(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("Refresh cancelled"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new Error("Refresh cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function abortMessage(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "AbortError" || error.message === "Refresh cancelled")
  );
}

function expiresAt(clock: Clock, expiresInSeconds: number): string {
  return new Date(clock.now().getTime() + expiresInSeconds * 1_000).toISOString();
}

function safeProviderCode(error: OAuthRefreshClientError): string | undefined {
  const diagnostic = error.responseDiagnostic;
  if (diagnostic === undefined || !("responseBody" in diagnostic)) return undefined;
  const body = diagnostic.responseBody;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const raw = (body as Record<string, unknown>)["error"];
  const candidate =
    typeof raw === "string"
      ? raw
      : typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)["code"]
        : undefined;
  if (typeof candidate !== "string") return undefined;
  const normalized = candidate.trim();
  return normalized.length > 0 && normalized.length <= 128 && /^[A-Za-z0-9_.:-]+$/u.test(normalized)
    ? normalized
    : undefined;
}

function credentialWithRefresh(
  credential: OAuthTokenCredential,
  previous: OAuthStoredCredential,
  nextExpiresAt: string,
): OAuthStoredCredential {
  return {
    accessToken: credential.accessToken,
    refreshToken: credential.refreshToken,
    ...(credential.idToken === undefined
      ? previous.idToken === undefined
        ? {}
        : { idToken: previous.idToken }
      : { idToken: credential.idToken }),
    expiresAt: nextExpiresAt,
    ...(previous.accountId === undefined ? {} : { accountId: previous.accountId }),
    ...(previous.workspaceId === undefined ? {} : { workspaceId: previous.workspaceId }),
    tokenVersion: previous.tokenVersion + 1,
  };
}

function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(new Error("Refresh cancelled"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(new Error("Refresh cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error("Refresh operation failed"));
      },
    );
  });
}

/** Main-process-owned refresh scheduler with bounded work and per-account single-flight. */
export class RefreshCoordinator {
  readonly #repository: AccountRepository;
  readonly #vault: OAuthCredentialVaultPort;
  readonly #client: OAuthRefreshClient;
  readonly #clock: Clock;
  readonly #maxConcurrent: number;
  readonly #maxPending: number;
  readonly #maxAttempts: number;
  readonly #baseBackoffMs: number;
  readonly #maxBackoffMs: number;
  readonly #expirySkewMs: number;
  readonly #refreshTimeoutMs: number;
  readonly #shutdownGraceMs: number;
  readonly #sleep: (delayMs: number, signal: AbortSignal) => Promise<void>;
  readonly #jitter: (maxExclusiveMs: number) => number;
  readonly #mayRefresh: (accountId: AccountId) => boolean;
  readonly #onTransitionBarrierStateChanged:
    ((state: RefreshTransitionBarrierState) => void) | undefined;
  readonly #tasks = new Map<AccountId, RefreshTask>();
  readonly #temporaryAdmissions = new Map<AccountId, number>();
  readonly #queue: RefreshTask[] = [];
  readonly #active = new Set<AccountId>();
  readonly #idleWaiters = new Set<() => void>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #cycleRunning = false;
  #disposed = false;
  #admissionFreezeCount = 0;
  #publishedTransitionBarrierState: RefreshTransitionBarrierState = "idle";

  public constructor(options: RefreshCoordinatorOptions) {
    if (
      !Number.isInteger(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT) ||
      (options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT) < 1
    ) {
      throw new RefreshCoordinatorError(
        "INVALID_CONFIGURATION",
        "maxConcurrent must be a positive integer",
      );
    }
    this.#repository = options.repository;
    this.#vault = options.vault;
    this.#client = options.client;
    this.#clock = options.clock;
    this.#maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.#maxPending = Math.max(0, Math.floor(options.maxPending ?? 32));
    this.#maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS));
    this.#baseBackoffMs = Math.max(0, Math.floor(options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS));
    this.#maxBackoffMs = Math.max(
      this.#baseBackoffMs,
      Math.floor(options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS),
    );
    this.#expirySkewMs = Math.max(0, Math.floor(options.expirySkewMs ?? DEFAULT_EXPIRY_SKEW_MS));
    this.#refreshTimeoutMs = Math.max(1, Math.floor(options.refreshTimeoutMs ?? 30_000));
    this.#shutdownGraceMs = Math.max(
      0,
      Math.floor(options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS),
    );
    this.#sleep = options.sleep ?? defaultSleep;
    this.#jitter =
      options.jitter ??
      ((maxExclusiveMs) => (maxExclusiveMs <= 0 ? 0 : Math.floor(Math.random() * maxExclusiveMs)));
    this.#mayRefresh = options.mayRefresh ?? (() => true);
    this.#onTransitionBarrierStateChanged = options.onTransitionBarrierStateChanged;
  }

  public refresh(id: AccountId, signal?: AbortSignal): Promise<RefreshOutcome> {
    if (this.#disposed) {
      return Promise.reject(
        new RefreshCoordinatorError("DISPOSED", "Refresh coordinator is disposed"),
      );
    }
    if (this.#admissionFreezeCount > 0) {
      return Promise.resolve({
        accountId: id,
        status: "cancelled",
        attempts: 0,
        reason: "transition-in-progress",
      });
    }
    if (!this.#mayRefresh(id) && !this.#temporaryAdmissions.has(id)) {
      return Promise.resolve({
        accountId: id,
        status: "cancelled",
        attempts: 0,
        reason: "native-codex-owned",
      });
    }
    const existing = this.#tasks.get(id);
    if (existing !== undefined) return withAbort(existing.promise, signal);
    if (this.#tasks.size >= this.#maxConcurrent + this.#maxPending) {
      return Promise.resolve({
        accountId: id,
        status: "queue-full",
        attempts: 0,
        reason: "refresh-queue-capacity",
      });
    }

    let resolveTask!: (outcome: RefreshOutcome) => void;
    let rejectTask!: (error: unknown) => void;
    const promise = new Promise<RefreshOutcome>((resolve, reject) => {
      resolveTask = resolve;
      rejectTask = reject;
    });
    const task: RefreshTask = {
      accountId: id,
      controller: new AbortController(),
      promise,
      resolve: resolveTask,
      reject: rejectTask,
      state: "queued",
    };
    this.#tasks.set(id, task);
    this.#queue.push(task);
    this.#pump();
    return withAbort(promise, signal);
  }

  public async refreshExpiring(signal?: AbortSignal): Promise<readonly Promise<RefreshOutcome>[]> {
    if (this.#admissionFreezeCount > 0) return [];
    const accounts = await this.#repository.list();
    const now = this.#clock.now().getTime();
    const jobs: Promise<RefreshOutcome>[] = [];
    for (const versioned of accounts) {
      if (this.#admissionFreezeCount > 0) break;
      if (!versioned.entity.enabled) continue;
      if (!this.#mayRefresh(versioned.entity.id)) continue;
      const credential = await this.#vault.get(versioned.entity.id);
      if (this.#admissionFreezeCount > 0) break;
      if (credential === null || credential.expiresAt === undefined) continue;
      const expiry = Date.parse(credential.expiresAt);
      if (!Number.isFinite(expiry) || expiry > now + this.#expirySkewMs) continue;
      jobs.push(this.refresh(versioned.entity.id, signal));
    }
    return jobs;
  }

  /** Freeze new admissions and wait for accepted work, including timed-out executions, to settle. */
  public async acquireTransitionBarrier(
    timeoutMs = DEFAULT_TRANSITION_DRAIN_TIMEOUT_MS,
  ): Promise<() => void> {
    if (this.#disposed) {
      throw new RefreshCoordinatorError("DISPOSED", "Refresh coordinator is disposed");
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1) {
      throw new RefreshCoordinatorError(
        "INVALID_CONFIGURATION",
        "Transition drain timeout must be positive and finite",
      );
    }
    this.#admissionFreezeCount += 1;
    this.#publishTransitionBarrierState();
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.#admissionFreezeCount -= 1;
      this.#publishTransitionBarrierState();
    };
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let notifyIdle: (() => void) | undefined;
    try {
      if (this.#tasks.size > 0) {
        await Promise.race([
          new Promise<void>((resolve) => {
            notifyIdle = resolve;
            this.#idleWaiters.add(resolve);
          }),
          new Promise<never>((_, reject) => {
            timeoutId = setTimeout(
              () =>
                reject(
                  new RefreshCoordinatorError(
                    "TRANSITION_DRAIN_TIMEOUT",
                    "Credential refresh did not settle before the mode transition deadline",
                  ),
                ),
              timeoutMs,
            );
          }),
        ]);
      }
      return release;
    } catch (error) {
      release();
      throw error;
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      if (notifyIdle !== undefined) this.#idleWaiters.delete(notifyIdle);
    }
  }

  public get admissionFrozen(): boolean {
    return this.#admissionFreezeCount > 0;
  }

  /** One-account permit for a caller that has independently verified native ownership. */
  public async withNativeRestoreRefreshAdmission<T>(
    id: AccountId,
    action: () => Promise<T>,
  ): Promise<T> {
    if (this.#disposed) {
      throw new RefreshCoordinatorError("DISPOSED", "Refresh coordinator is disposed");
    }
    this.#temporaryAdmissions.set(id, (this.#temporaryAdmissions.get(id) ?? 0) + 1);
    try {
      return await action();
    } finally {
      const count = this.#temporaryAdmissions.get(id);
      if (count === 1) this.#temporaryAdmissions.delete(id);
      else if (count !== undefined) this.#temporaryAdmissions.set(id, count - 1);
    }
  }

  public get transitionBarrierState(): RefreshTransitionBarrierState {
    if (this.#admissionFreezeCount === 0) return "idle";
    return this.#tasks.size > 0 ? "draining" : "frozen";
  }

  #publishTransitionBarrierState(): void {
    const state = this.transitionBarrierState;
    if (state === this.#publishedTransitionBarrierState) return;
    this.#publishedTransitionBarrierState = state;
    try {
      this.#onTransitionBarrierStateChanged?.(state);
    } catch {
      // Presentation observers cannot alter refresh or transition safety.
    }
  }

  public cancel(id: AccountId): boolean {
    const task = this.#tasks.get(id);
    if (task === undefined) return false;
    task.controller.abort();
    return true;
  }

  public get pendingCount(): number {
    return this.#queue.length;
  }
  public get activeCount(): number {
    return this.#active.size;
  }

  public start(intervalMs = 60_000): void {
    if (this.#disposed || this.#timer !== undefined) return;
    const safeInterval = Math.max(1_000, Math.floor(intervalMs));
    this.#timer = setInterval(() => {
      void this.#runScheduledCycle();
    }, safeInterval);
    if (
      typeof this.#timer === "object" &&
      "unref" in this.#timer &&
      typeof this.#timer.unref === "function"
    ) {
      this.#timer.unref();
    }
    void this.#runScheduledCycle();
  }

  public stop(): void {
    if (this.#timer === undefined) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  public async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.stop();
    const activeTasks = [...this.#tasks.values()].filter((task) => task.state === "running");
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
    const pending = activeTasks.map((task) => task.promise.catch(() => undefined));
    await Promise.race([
      Promise.all(pending),
      new Promise<void>((resolve) => setTimeout(resolve, this.#shutdownGraceMs)),
    ]);
    for (const task of activeTasks) {
      if (task.state !== "done") {
        task.state = "done";
        task.resolve({
          accountId: task.accountId,
          status: "cancelled",
          attempts: 0,
          reason: "shutdown-timeout",
        });
      }
    }
  }

  async #runScheduledCycle(): Promise<void> {
    if (this.#cycleRunning || this.#disposed) return;
    this.#cycleRunning = true;
    try {
      const jobs = await this.refreshExpiring();
      await Promise.allSettled(jobs);
    } finally {
      this.#cycleRunning = false;
    }
  }

  #pump(): void {
    while (!this.#disposed && this.#active.size < this.#maxConcurrent) {
      const task = this.#queue.shift();
      if (task === undefined) return;
      task.state = "running";
      this.#active.add(task.accountId);
      void this.#run(task);
    }
  }

  async #run(task: RefreshTask): Promise<void> {
    const execution = this.#refreshAccount(task.accountId, task.controller.signal);
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = new Promise<RefreshOutcome>((resolve) => {
        timeoutId = setTimeout(() => {
          resolve({
            accountId: task.accountId,
            status: "timed-out",
            attempts: 0,
            reason: "refresh-timeout",
          });
          task.controller.abort();
        }, this.#refreshTimeoutMs);
      });
      const outcome = await Promise.race([execution, timedOut]);
      task.resolve(outcome);
    } catch (error) {
      task.reject(error);
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      // A timeout resolves the caller, not the underlying async operation. Keep
      // it active until any late provider response or vault write has settled.
      await execution.catch(() => undefined);
      task.state = "done";
      this.#active.delete(task.accountId);
      this.#tasks.delete(task.accountId);
      if (this.#tasks.size === 0) {
        this.#publishTransitionBarrierState();
        for (const notify of this.#idleWaiters) notify();
        this.#idleWaiters.clear();
      }
      this.#pump();
    }
  }

  async #refreshAccount(id: AccountId, signal: AbortSignal): Promise<RefreshOutcome> {
    const account = await this.#repository.findById(id);
    if (account === null)
      return {
        accountId: id,
        status: "account-not-found",
        attempts: 0,
        reason: "account-not-found",
      };
    if (!account.entity.enabled)
      return { accountId: id, status: "disabled", attempts: 0, reason: "account-disabled" };
    if (signal.aborted)
      return { accountId: id, status: "cancelled", attempts: 0, reason: "cancelled" };

    const previous = await this.#vault.get(id);
    if (previous === null || previous.refreshToken.length === 0) {
      if (
        !(await this.#setStatus(
          account,
          "reauth-required",
          {
            code: "credential-missing",
            source: "credential-refresh",
            observedAt: this.#clock.now().toISOString(),
          },
          previous,
          signal,
        ))
      )
        return { accountId: id, status: "cancelled", attempts: 0, reason: "observation-obsolete" };
      return {
        accountId: id,
        status: "missing-credential",
        attempts: 0,
        reason: "missing-refresh-token",
      };
    }

    let attempts = 0;
    while (attempts < this.#maxAttempts) {
      attempts += 1;
      if (signal.aborted)
        return { accountId: id, status: "cancelled", attempts, reason: "cancelled" };
      try {
        const refreshed = await this.#client.refresh(previous.refreshToken, signal);
        if (signal.aborted)
          return { accountId: id, status: "cancelled", attempts, reason: "cancelled" };
        const nextExpiresAt = expiresAt(this.#clock, refreshed.expiresInSeconds);
        if (!(await this.#commit(account, previous, refreshed, nextExpiresAt, signal))) {
          return { accountId: id, status: "cancelled", attempts, reason: "credential-changed" };
        }
        return {
          accountId: id,
          status: "refreshed",
          accessToken: refreshed.accessToken,
          expiresAt: nextExpiresAt,
          attempts,
          refreshTokenRotated: refreshed.refreshToken !== previous.refreshToken,
        };
      } catch (error) {
        if (signal.aborted || abortMessage(error))
          return { accountId: id, status: "cancelled", attempts, reason: "cancelled" };
        if (error instanceof RefreshCoordinatorError) throw error;
        if (error instanceof OAuthRefreshClientError && error.kind === "invalid-grant") {
          const providerCode = safeProviderCode(error);
          if (
            !(await this.#setStatus(
              account,
              "reauth-required",
              {
                code: "refresh-rejected",
                source: "credential-refresh",
                observedAt: this.#clock.now().toISOString(),
                ...(error.statusCode === undefined ? {} : { httpStatus: error.statusCode }),
                ...(providerCode === undefined ? {} : { providerCode }),
              },
              previous,
              signal,
            ))
          )
            return { accountId: id, status: "cancelled", attempts, reason: "observation-obsolete" };
          return {
            accountId: id,
            status: "reauth-required",
            attempts,
            reason: "invalid-refresh-token",
          };
        }
        if (error instanceof OAuthRefreshClientError && error.kind === "ambiguous-outcome") {
          if (
            !(await this.#setStatus(
              account,
              "cooldown",
              {
                code: "service-unavailable",
                source: "credential-refresh",
                observedAt: this.#clock.now().toISOString(),
              },
              previous,
              signal,
            ))
          )
            return { accountId: id, status: "cancelled", attempts, reason: "observation-obsolete" };
          return {
            accountId: id,
            status: "retry-scheduled",
            attempts,
            reason: "ambiguous-refresh-outcome",
            retryAt: new Date(
              this.#clock.now().getTime() + this.#backoffDelay(attempts),
            ).toISOString(),
          };
        }
        const retryable = error instanceof OAuthRefreshClientError && error.kind === "transient";
        if (!retryable || attempts >= this.#maxAttempts) {
          if (retryable) {
            if (
              !(await this.#setStatus(
                account,
                "cooldown",
                {
                  code: "service-unavailable",
                  source: "credential-refresh",
                  observedAt: this.#clock.now().toISOString(),
                  ...(error instanceof OAuthRefreshClientError && error.statusCode !== undefined
                    ? { httpStatus: error.statusCode }
                    : {}),
                },
                previous,
                signal,
              ))
            )
              return {
                accountId: id,
                status: "cancelled",
                attempts,
                reason: "observation-obsolete",
              };
            const retryAt = new Date(
              this.#clock.now().getTime() + this.#backoffDelay(attempts),
            ).toISOString();
            return {
              accountId: id,
              status: "retry-scheduled",
              attempts,
              reason: "transient-refresh-failure",
              retryAt,
            };
          }
          if (
            !(await this.#setStatus(
              account,
              "error",
              {
                code: "response-invalid",
                source: "credential-refresh",
                observedAt: this.#clock.now().toISOString(),
              },
              previous,
              signal,
            ))
          )
            return { accountId: id, status: "cancelled", attempts, reason: "observation-obsolete" };
          return {
            accountId: id,
            status: "failed",
            attempts,
            reason: "refresh-protocol-failure",
          };
        }
        try {
          await this.#sleep(this.#backoffDelay(attempts), signal);
        } catch {
          return { accountId: id, status: "cancelled", attempts, reason: "cancelled" };
        }
      }
    }
    return { accountId: id, status: "failed", attempts, reason: "refresh-attempt-limit" };
  }

  async #commit(
    versioned: VersionedEntity<ManagedAccount>,
    previous: OAuthStoredCredential,
    refreshed: OAuthTokenCredential,
    nextExpiresAt: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const id = versioned.entity.id;
    const replacement = credentialWithRefresh(refreshed, previous, nextExpiresAt);
    // A rotating refresh token is consumed by the provider as soon as the
    // refresh response is issued. Persist the replacement before touching
    // mutable account metadata and never compensate by restoring `previous`.
    // Restoring it after a metadata conflict would put an already-consumed
    // refresh token back in the vault and make the next request unauthentic.
    // Once a successful response has arrived, cancellation must not discard
    // its replacement while waiting for the credential mutation lock.
    return withCredentialMutationLock(this.#vault, id, async () => {
      if (!credentialUnchanged(previous, await this.#vault.get(id))) return false;
      await this.#vault.put(id, replacement);
      // Metadata is secondary to the credential chain. Re-read it after the
      // vault commit so a concurrent quota/status update does not cause a
      // revision conflict. If metadata remains unavailable, keep the new
      // credential authoritative; startup reconciliation can repair metadata
      // later without invalidating the rotated token.
      const refreshedIdentity = extractOAuthIdentity(replacement.accessToken, replacement.idToken);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (signal.aborted) return true;
        let current: VersionedEntity<ManagedAccount> | null;
        try {
          current = await this.#repository.findById(id);
        } catch {
          return true;
        }
        if (current === null) return true;
        if (!current.entity.enabled || current.entity.status === "disabled") return true;
        const enriched =
          mergeAccountIdentityMetadata(current.entity, refreshedIdentity, replacement.accountId) ??
          current.entity;
        const updated: ManagedAccount = {
          ...withAccountAvailabilityObservation(
            enriched,
            "ready",
            current.revision === versioned.revision ? "credential-refresh" : "failure",
          ),
          updatedAt: this.#clock.now().toISOString(),
        };
        try {
          await this.#repository.update(updated, current.revision);
          return true;
        } catch {
          // Re-read and retry. This covers optimistic revision conflicts and
          // harmlessly bounds other transient metadata failures as well.
        }
      }
      return true;
    });
  }

  async #setStatus(
    versioned: VersionedEntity<ManagedAccount>,
    target: ManagedAccount["status"],
    issue: AccountIssue,
    credential: OAuthStoredCredential | null,
    signal: AbortSignal,
  ): Promise<boolean> {
    return withCredentialMutationLock(this.#vault, versioned.entity.id, async () => {
      const current = await this.#repository.findById(versioned.entity.id);
      const currentCredential = await this.#vault.get(versioned.entity.id);
      if (
        signal.aborted ||
        current === null ||
        current.revision !== versioned.revision ||
        (credential === null
          ? currentCredential !== null
          : !credentialUnchanged(credential, currentCredential))
      )
        return false;
      const observed = withAccountAvailabilityObservation(current.entity, target, "failure", issue);
      if (observed === current.entity) return true;
      await this.#repository.update(
        { ...observed, updatedAt: this.#clock.now().toISOString() },
        current.revision,
      );
      return true;
    });
  }

  #backoffDelay(attempt: number): number {
    const exponential = Math.min(
      this.#maxBackoffMs,
      this.#baseBackoffMs * 2 ** Math.max(0, attempt - 1),
    );
    return Math.min(
      this.#maxBackoffMs,
      exponential + this.#jitter(Math.max(0, Math.floor(exponential / 2))),
    );
  }
}

export function toAccountId(value: string): AccountId {
  return accountId(value);
}

export function isExpiringCredential(
  credential: OAuthStoredCredential,
  clock: Clock,
  skewMs = DEFAULT_EXPIRY_SKEW_MS,
): boolean {
  if (credential.expiresAt === undefined) return false;
  const parsed = Date.parse(credential.expiresAt);
  return Number.isFinite(parsed) && parsed <= clock.now().getTime() + Math.max(0, skewMs);
}

export function normalizeRefreshIdentity(email: string): string {
  return normalizeAccountEmail(email);
}
