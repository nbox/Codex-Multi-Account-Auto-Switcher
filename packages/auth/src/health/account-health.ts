import {
  withAccountAvailabilityObservation,
  type AccountId,
  type AccountIssue,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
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
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 5_000;

export type AccountHealthProbeFailureKind = "auth" | "rate-limited" | "network" | "protocol";

export class AccountHealthProbeError extends Error {
  public constructor(
    public readonly kind: AccountHealthProbeFailureKind,
    message: string,
  ) {
    super(message);
    this.name = "AccountHealthProbeError";
  }
}

export interface AccountHealthProbe {
  probe(input: {
    readonly accountId: AccountId;
    readonly accessToken: string;
    readonly signal: AbortSignal;
  }): Promise<void>;
}

export type AccountHealthResult =
  | {
      readonly accountId: AccountId;
      readonly status: "healthy";
      readonly checkedAt: string;
      readonly latencyMs: number;
    }
  | {
      readonly accountId: AccountId;
      readonly status:
        | "not-found"
        | "disabled"
        | "missing-credential"
        | "reauth-required"
        | "degraded"
        | "cancelled"
        | "failed";
      readonly checkedAt: string;
      readonly reason: string;
    };

export interface AccountHealthServiceOptions {
  readonly repository: AccountRepository;
  readonly vault: OAuthCredentialVaultPort;
  readonly probe: AccountHealthProbe;
  readonly clock: Clock;
  readonly maxConcurrent?: number;
  readonly maxPending?: number;
  readonly timeoutMs?: number;
  readonly shutdownGraceMs?: number;
}

interface HealthTask {
  readonly accountId: AccountId;
  readonly controller: AbortController;
  readonly promise: Promise<AccountHealthResult>;
  resolve: (result: AccountHealthResult) => void;
  reject: (error: unknown) => void;
  state: "queued" | "running" | "done";
}

interface HealthObservationContext {
  readonly account: { readonly entity: ManagedAccount; readonly revision: number };
  readonly credential: OAuthStoredCredential | null;
}

function checkedAt(clock: Clock): string {
  return clock.now().toISOString();
}

function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(new Error("Health test cancelled"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(new Error("Health test cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error("Health test failed"));
      },
    );
  });
}

/** Main-process account health test; quota scoring and presentation remain separate. */
export class AccountHealthService {
  readonly #repository: AccountRepository;
  readonly #vault: OAuthCredentialVaultPort;
  readonly #probe: AccountHealthProbe;
  readonly #clock: Clock;
  readonly #maxConcurrent: number;
  readonly #maxPending: number;
  readonly #timeoutMs: number;
  readonly #shutdownGraceMs: number;
  readonly #tasks = new Map<AccountId, HealthTask>();
  readonly #queue: HealthTask[] = [];
  readonly #active = new Set<AccountId>();
  #disposed = false;

  public constructor(options: AccountHealthServiceOptions) {
    if (
      !Number.isInteger(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT) ||
      (options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT) < 1
    ) {
      throw new TypeError("maxConcurrent must be a positive integer");
    }
    this.#repository = options.repository;
    this.#vault = options.vault;
    this.#probe = options.probe;
    this.#clock = options.clock;
    this.#maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.#maxPending = Math.max(0, Math.floor(options.maxPending ?? DEFAULT_MAX_PENDING));
    this.#timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    this.#shutdownGraceMs = Math.max(
      0,
      Math.floor(options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS),
    );
  }

  public testAccount(id: AccountId, signal?: AbortSignal): Promise<AccountHealthResult> {
    if (this.#disposed) return Promise.reject(new Error("Health service is disposed"));
    const existing = this.#tasks.get(id);
    if (existing !== undefined) return withAbort(existing.promise, signal);
    if (this.#tasks.size >= this.#maxConcurrent + this.#maxPending) {
      return Promise.resolve({
        accountId: id,
        status: "failed",
        checkedAt: checkedAt(this.#clock),
        reason: "health-queue-capacity",
      });
    }

    let resolveTask!: (result: AccountHealthResult) => void;
    let rejectTask!: (error: unknown) => void;
    const promise = new Promise<AccountHealthResult>((resolve, reject) => {
      resolveTask = resolve;
      rejectTask = reject;
    });
    const task: HealthTask = {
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

  public async testAll(signal?: AbortSignal): Promise<readonly Promise<AccountHealthResult>[]> {
    const accounts = await this.#repository.list();
    return accounts
      .filter((versioned) => versioned.entity.enabled)
      .map((versioned) => this.testAccount(versioned.entity.id, signal));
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

  public async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    const activeTasks = [...this.#tasks.values()].filter((task) => task.state === "running");
    for (const task of this.#tasks.values()) {
      task.controller.abort();
      if (task.state === "queued") {
        task.state = "done";
        task.resolve({
          accountId: task.accountId,
          status: "cancelled",
          checkedAt: checkedAt(this.#clock),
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
          checkedAt: checkedAt(this.#clock),
          reason: "shutdown-timeout",
        });
      }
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

  async #run(task: HealthTask): Promise<void> {
    try {
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<AccountHealthResult>((resolve) => {
        timeoutId = setTimeout(() => {
          resolve({
            accountId: task.accountId,
            status: "degraded",
            checkedAt: checkedAt(this.#clock),
            reason: "timeout",
          });
          task.controller.abort();
        }, this.#timeoutMs);
      });
      let context: HealthObservationContext | undefined;
      const execution = this.#test(task.accountId, task.controller.signal, (admission) => {
        context = admission;
      });
      let result = await Promise.race([execution, timedOut]);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      void execution.catch(() => undefined);
      if (result.status === "degraded" && result.reason === "timeout") {
        if (
          context !== undefined &&
          !(await this.#setStatus(
            context.account,
            "error",
            {
              code: "request-timeout",
              source: "account-check",
              observedAt: this.#clock.now().toISOString(),
            },
            context.credential,
          ))
        ) {
          result = {
            accountId: task.accountId,
            status: "failed",
            checkedAt: checkedAt(this.#clock),
            reason: "metadata-conflict",
          };
        }
      }
      task.resolve(result);
    } catch (error) {
      task.reject(error);
    } finally {
      task.state = "done";
      this.#active.delete(task.accountId);
      this.#tasks.delete(task.accountId);
      this.#pump();
    }
  }

  async #test(
    id: AccountId,
    signal: AbortSignal,
    onContext: (context: HealthObservationContext) => void,
  ): Promise<AccountHealthResult> {
    const account = await this.#repository.findById(id);
    if (account === null) {
      return {
        accountId: id,
        status: "not-found",
        checkedAt: checkedAt(this.#clock),
        reason: "account-not-found",
      };
    }
    if (!account.entity.enabled) {
      return {
        accountId: id,
        status: "disabled",
        checkedAt: checkedAt(this.#clock),
        reason: "account-disabled",
      };
    }
    if (signal.aborted) {
      return {
        accountId: id,
        status: "cancelled",
        checkedAt: checkedAt(this.#clock),
        reason: "cancelled",
      };
    }
    const credential = await this.#vault.get(id);
    onContext({ account, credential });
    if (signal.aborted)
      return {
        accountId: id,
        status: "cancelled",
        checkedAt: checkedAt(this.#clock),
        reason: "cancelled",
      };
    if (credential === null || credential.accessToken.length === 0) {
      if (
        !(await this.#setStatus(
          account,
          "reauth-required",
          {
            code: "credential-missing",
            source: "account-check",
            observedAt: checkedAt(this.#clock),
          },
          credential,
          signal,
        ))
      ) {
        return {
          accountId: id,
          status: "failed",
          checkedAt: checkedAt(this.#clock),
          reason: "metadata-conflict",
        };
      }
      return {
        accountId: id,
        status: "missing-credential",
        checkedAt: checkedAt(this.#clock),
        reason: "missing-access-token",
      };
    }
    const startedAt = this.#clock.now().getTime();
    try {
      await this.#probe.probe({ accountId: id, accessToken: credential.accessToken, signal });
      if (signal.aborted) {
        return {
          accountId: id,
          status: "cancelled",
          checkedAt: checkedAt(this.#clock),
          reason: "cancelled",
        };
      }
      const now = checkedAt(this.#clock);
      try {
        if (account.entity.enabled && account.entity.status !== "disabled") {
          await this.#updateAccount(
            account,
            {
              ...withAccountAvailabilityObservation(account.entity, "ready", "account-check"),
              lastSuccessfulRequestAt: now,
              updatedAt: now,
            },
            credential,
            signal,
          );
        }
      } catch {
        return {
          accountId: id,
          status: "failed",
          checkedAt: now,
          reason: "metadata-conflict",
        };
      }
      return {
        accountId: id,
        status: "healthy",
        checkedAt: now,
        latencyMs: Math.max(0, this.#clock.now().getTime() - startedAt),
      };
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        return {
          accountId: id,
          status: "cancelled",
          checkedAt: checkedAt(this.#clock),
          reason: "cancelled",
        };
      }
      const kind = error instanceof AccountHealthProbeError ? error.kind : "protocol";
      if (kind === "auth") {
        if (
          !(await this.#setStatus(
            account,
            "reauth-required",
            {
              code: "authentication-rejected",
              source: "account-check",
              observedAt: checkedAt(this.#clock),
            },
            credential,
            signal,
          ))
        ) {
          return {
            accountId: id,
            status: "failed",
            checkedAt: checkedAt(this.#clock),
            reason: "metadata-conflict",
          };
        }
        return {
          accountId: id,
          status: "reauth-required",
          checkedAt: checkedAt(this.#clock),
          reason: "probe-auth-failure",
        };
      }
      if (
        !(await this.#setStatus(
          account,
          kind === "rate-limited" || kind === "network" ? "cooldown" : "error",
          {
            code:
              kind === "network"
                ? "network-unavailable"
                : kind === "rate-limited"
                  ? "service-unavailable"
                  : "response-invalid",
            source: "account-check",
            observedAt: checkedAt(this.#clock),
          },
          credential,
          signal,
        ))
      ) {
        return {
          accountId: id,
          status: "failed",
          checkedAt: checkedAt(this.#clock),
          reason: "metadata-conflict",
        };
      }
      return {
        accountId: id,
        status: "degraded",
        checkedAt: checkedAt(this.#clock),
        reason:
          kind === "rate-limited"
            ? "probe-rate-limited"
            : kind === "network"
              ? "probe-network-failure"
              : "probe-protocol-failure",
      };
    }
  }

  async #setStatus(
    versioned: { readonly entity: ManagedAccount; readonly revision: number },
    status: ManagedAccount["status"],
    issue: AccountIssue,
    credential: OAuthStoredCredential | null,
    signal?: AbortSignal,
  ): Promise<boolean> {
    try {
      const observed = withAccountAvailabilityObservation(
        versioned.entity,
        status,
        "failure",
        issue,
      );
      await this.#updateAccount(
        versioned,
        observed === versioned.entity
          ? observed
          : { ...observed, updatedAt: checkedAt(this.#clock) },
        credential,
        signal,
      );
      return true;
    } catch {
      return false;
    }
  }

  async #updateAccount(
    versioned: { readonly entity: ManagedAccount; readonly revision: number },
    updated: ManagedAccount,
    credential: OAuthStoredCredential | null,
    signal?: AbortSignal,
  ): Promise<void> {
    await withCredentialMutationLock(this.#vault, versioned.entity.id, async () => {
      const current = await this.#repository.findById(versioned.entity.id);
      const currentCredential = await this.#vault.get(versioned.entity.id);
      if (
        signal?.aborted ||
        current === null ||
        current.revision !== versioned.revision ||
        (credential === null
          ? currentCredential !== null
          : !credentialUnchanged(credential, currentCredential))
      ) {
        throw new Error("Health observation is obsolete");
      }
      if (updated === versioned.entity) return;
      // A cleared issue must stay absent, not be merged back from the previous row.
      await this.#repository.update(updated, versioned.revision);
    });
  }
}
