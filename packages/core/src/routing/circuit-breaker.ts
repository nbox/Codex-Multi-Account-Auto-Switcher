import type { AccountId } from "../domain/ids.js";
import type { Clock } from "../time/clock.js";

const MAX_DURATION_MS = 24 * 60 * 60_000;
const MAX_FAILURE_THRESHOLD = 1_000;

export interface CircuitBreakerConfig {
  readonly failureThreshold: number;
  readonly failureWindowMs: number;
  readonly resetTimeoutMs: number;
  readonly halfOpenMaxAttempts: number;
}

export const DEFAULT_CIRCUIT_BREAKER_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 3,
  failureWindowMs: 60_000,
  resetTimeoutMs: 30_000,
  halfOpenMaxAttempts: 1,
};

export type CircuitState = "closed" | "open" | "half-open";
export type CircuitFailureReason = "network" | "rate-limit" | "upstream";
export type CircuitOpenReason = "failure-threshold" | "half-open-failure" | "rate-limit";

export interface CircuitSnapshot {
  readonly accountId: AccountId;
  readonly state: CircuitState;
  readonly failureCount: number;
  readonly halfOpenAttempts: number;
  readonly openReason: CircuitOpenReason | null;
  readonly retryAt: string | null;
}

export type CircuitAttemptDecision =
  | {
      readonly allowed: true;
      readonly probe: boolean;
      readonly snapshot: CircuitSnapshot;
    }
  | {
      readonly allowed: false;
      readonly reason: "circuit-open" | "half-open-probe-limit";
      readonly retryAfterMs: number;
      readonly snapshot: CircuitSnapshot;
    };

export interface RecordCircuitFailureOptions {
  readonly cooldownMs?: number;
}

function boundedPositiveInteger(value: number, label: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new RangeError(`${label} must be a positive bounded integer`);
  }
  return value;
}

function normalizeConfig(input: Partial<CircuitBreakerConfig>): CircuitBreakerConfig {
  const config = { ...DEFAULT_CIRCUIT_BREAKER_CONFIG, ...input };
  return {
    failureThreshold: boundedPositiveInteger(
      config.failureThreshold,
      "failureThreshold",
      MAX_FAILURE_THRESHOLD,
    ),
    failureWindowMs: boundedPositiveInteger(
      config.failureWindowMs,
      "failureWindowMs",
      MAX_DURATION_MS,
    ),
    resetTimeoutMs: boundedPositiveInteger(
      config.resetTimeoutMs,
      "resetTimeoutMs",
      MAX_DURATION_MS,
    ),
    halfOpenMaxAttempts: boundedPositiveInteger(
      config.halfOpenMaxAttempts,
      "halfOpenMaxAttempts",
      MAX_FAILURE_THRESHOLD,
    ),
  };
}

function cooldownDuration(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  return boundedPositiveInteger(value, "cooldownMs", MAX_DURATION_MS);
}

/** Per-account circuit state. Ownership and persistence stay with the routing runtime. */
export class AccountCircuitBreaker {
  readonly #accountId: AccountId;
  readonly #clock: Clock;
  readonly #config: CircuitBreakerConfig;
  #state: CircuitState = "closed";
  #failures: number[] = [];
  #halfOpenAttempts = 0;
  #openReason: CircuitOpenReason | null = null;
  #retryAtMs: number | null = null;
  #halfOpenStartedAtMs: number | null = null;

  public constructor(
    accountId: AccountId,
    clock: Clock,
    config: Partial<CircuitBreakerConfig> = {},
  ) {
    this.#accountId = accountId;
    this.#clock = clock;
    this.#config = normalizeConfig(config);
  }

  public tryAcquire(): CircuitAttemptDecision {
    const nowMs = this.#nowMs();
    this.#synchronize(nowMs);
    if (this.#state === "open") {
      const retryAfterMs = Math.max(0, (this.#retryAtMs ?? nowMs) - nowMs);
      return {
        allowed: false,
        reason: "circuit-open",
        retryAfterMs,
        snapshot: this.#snapshot(nowMs),
      };
    }
    if (this.#state === "half-open") {
      if (this.#halfOpenAttempts >= this.#config.halfOpenMaxAttempts) {
        const startedAt = this.#halfOpenStartedAtMs ?? nowMs;
        const retryAfterMs = Math.max(0, startedAt + this.#config.resetTimeoutMs - nowMs);
        return {
          allowed: false,
          reason: "half-open-probe-limit",
          retryAfterMs,
          snapshot: this.#snapshot(nowMs),
        };
      }
      this.#halfOpenAttempts += 1;
      return { allowed: true, probe: true, snapshot: this.#snapshot(nowMs) };
    }
    return { allowed: true, probe: false, snapshot: this.#snapshot(nowMs) };
  }

  public recordSuccess(): CircuitSnapshot {
    const nowMs = this.#nowMs();
    this.#synchronize(nowMs);
    if (this.#state === "half-open" || this.#state === "open") this.#close();
    else this.#pruneFailures(nowMs);
    return this.#snapshot(nowMs);
  }

  public recordFailure(
    reason: CircuitFailureReason,
    options: RecordCircuitFailureOptions = {},
  ): CircuitSnapshot {
    const nowMs = this.#nowMs();
    this.#synchronize(nowMs);
    this.#pruneFailures(nowMs);
    this.#failures.push(nowMs);
    if (this.#failures.length > this.#config.failureThreshold) {
      this.#failures = this.#failures.slice(-this.#config.failureThreshold);
    }

    // A provider Retry-After is a not-before constraint for every retryable
    // failure, not only HTTP 429. Preserve it when a server/network/timeout
    // response carries one; threshold-based feedback remains the fallback
    // when no provider cooldown was supplied.
    if (reason === "rate-limit" || options.cooldownMs !== undefined) {
      this.#open(
        nowMs,
        reason === "rate-limit" ? "rate-limit" : "failure-threshold",
        cooldownDuration(options.cooldownMs, this.#config.resetTimeoutMs),
      );
    } else if (this.#state === "half-open") {
      this.#open(nowMs, "half-open-failure", this.#config.resetTimeoutMs);
    } else if (this.#failures.length >= this.#config.failureThreshold) {
      this.#open(nowMs, "failure-threshold", this.#config.resetTimeoutMs);
    }
    return this.#snapshot(nowMs);
  }

  public getSnapshot(): CircuitSnapshot {
    const nowMs = this.#nowMs();
    this.#synchronize(nowMs);
    return this.#snapshot(nowMs);
  }

  public reset(): CircuitSnapshot {
    const nowMs = this.#nowMs();
    this.#close();
    return this.#snapshot(nowMs);
  }

  #nowMs(): number {
    const value = this.#clock.now().getTime();
    if (!Number.isFinite(value))
      throw new RangeError("Circuit breaker clock must return valid time");
    return value;
  }

  #synchronize(nowMs: number): void {
    this.#pruneFailures(nowMs);
    if (this.#state === "open" && this.#retryAtMs !== null && nowMs >= this.#retryAtMs) {
      this.#state = "half-open";
      this.#halfOpenAttempts = 0;
      this.#retryAtMs = null;
      this.#halfOpenStartedAtMs = nowMs;
    } else if (
      this.#state === "half-open" &&
      this.#halfOpenAttempts >= this.#config.halfOpenMaxAttempts &&
      this.#halfOpenStartedAtMs !== null &&
      nowMs >= this.#halfOpenStartedAtMs + this.#config.resetTimeoutMs
    ) {
      this.#halfOpenAttempts = 0;
      this.#halfOpenStartedAtMs = nowMs;
    }
  }

  #pruneFailures(nowMs: number): void {
    const cutoff = nowMs - this.#config.failureWindowMs;
    this.#failures = this.#failures.filter(
      (timestamp) => timestamp >= cutoff && timestamp <= nowMs,
    );
  }

  #open(nowMs: number, reason: CircuitOpenReason, durationMs: number): void {
    this.#state = "open";
    this.#openReason = reason;
    this.#retryAtMs = Math.max(this.#retryAtMs ?? nowMs, nowMs + durationMs);
    this.#halfOpenAttempts = 0;
    this.#halfOpenStartedAtMs = null;
  }

  #close(): void {
    this.#state = "closed";
    this.#failures = [];
    this.#halfOpenAttempts = 0;
    this.#openReason = null;
    this.#retryAtMs = null;
    this.#halfOpenStartedAtMs = null;
  }

  #snapshot(nowMs: number): CircuitSnapshot {
    return {
      accountId: this.#accountId,
      state: this.#state,
      failureCount: this.#failures.length,
      halfOpenAttempts: this.#halfOpenAttempts,
      openReason: this.#openReason,
      retryAt:
        this.#state === "open" && this.#retryAtMs !== null
          ? new Date(Math.max(nowMs, this.#retryAtMs)).toISOString()
          : null,
    };
  }
}
