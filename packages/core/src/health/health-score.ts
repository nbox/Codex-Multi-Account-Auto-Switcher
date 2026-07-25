import type { AccountId } from "../domain/ids.js";

export type HealthScoreEvent = "failure" | "rate-limited" | "success";
export type HealthScoreReason = "failure" | "initial" | "rate-limit" | "success";

export interface HealthScoreConfig {
  readonly successDelta: number;
  readonly rateLimitDelta: number;
  readonly failureDelta: number;
  readonly maxScore: number;
  readonly minScore: number;
  readonly passiveRecoveryPerHour: number;
}

export const DEFAULT_HEALTH_SCORE_CONFIG: HealthScoreConfig = {
  successDelta: 1,
  rateLimitDelta: -10,
  failureDelta: -20,
  maxScore: 100,
  minScore: 0,
  passiveRecoveryPerHour: 2,
};

export interface AccountHealthScore {
  readonly accountId: AccountId;
  readonly score: number;
  readonly consecutiveFailures: number;
  readonly lastUpdatedAt: string | null;
  readonly reason: HealthScoreReason;
}

interface HealthEntry {
  readonly score: number;
  readonly lastUpdatedMs: number;
  readonly consecutiveFailures: number;
  readonly reason: HealthScoreReason;
}

function finite(value: number): boolean {
  return Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeConfig(input: Partial<HealthScoreConfig>): HealthScoreConfig {
  const config = { ...DEFAULT_HEALTH_SCORE_CONFIG, ...input };
  if (
    !finite(config.successDelta) ||
    !finite(config.rateLimitDelta) ||
    !finite(config.failureDelta) ||
    !finite(config.maxScore) ||
    !finite(config.minScore) ||
    !finite(config.passiveRecoveryPerHour) ||
    config.maxScore < config.minScore ||
    config.successDelta < 0 ||
    config.rateLimitDelta > 0 ||
    config.failureDelta > 0 ||
    config.passiveRecoveryPerHour < 0
  ) {
    throw new RangeError("Health score configuration must be finite and ordered");
  }
  return {
    successDelta: config.successDelta,
    rateLimitDelta: config.rateLimitDelta,
    failureDelta: config.failureDelta,
    maxScore: config.maxScore,
    minScore: config.minScore,
    passiveRecoveryPerHour: config.passiveRecoveryPerHour,
  };
}

function nowMs(now: Date): number {
  const value = now.getTime();
  if (!finite(value)) throw new RangeError("Health score time must be valid");
  return value;
}

function recoveredScore(entry: HealthEntry, atMs: number, config: HealthScoreConfig): number {
  const elapsedMs = Math.max(0, atMs - entry.lastUpdatedMs);
  const recovery = (elapsedMs / 3_600_000) * config.passiveRecoveryPerHour;
  return clamp(entry.score + recovery, config.minScore, config.maxScore);
}

/** Deterministic, credential-free health score state used by routing policy. */
export class HealthScoreTracker {
  readonly #config: HealthScoreConfig;
  readonly #entries = new Map<AccountId, HealthEntry>();

  public constructor(config: Partial<HealthScoreConfig> = {}) {
    this.#config = normalizeConfig(config);
  }

  public get(accountId: AccountId, now: Date): AccountHealthScore {
    const atMs = nowMs(now);
    const entry = this.#entries.get(accountId);
    if (entry === undefined) {
      return {
        accountId,
        score: this.#config.maxScore,
        consecutiveFailures: 0,
        lastUpdatedAt: null,
        reason: "initial",
      };
    }
    return {
      accountId,
      score: recoveredScore(entry, atMs, this.#config),
      consecutiveFailures: entry.consecutiveFailures,
      lastUpdatedAt: new Date(entry.lastUpdatedMs).toISOString(),
      reason: entry.reason,
    };
  }

  public record(accountId: AccountId, event: HealthScoreEvent, now: Date): AccountHealthScore {
    const atMs = nowMs(now);
    const previous = this.#entries.get(accountId);
    const baseScore =
      previous === undefined ? this.#config.maxScore : recoveredScore(previous, atMs, this.#config);
    const delta =
      event === "success"
        ? this.#config.successDelta
        : event === "rate-limited"
          ? this.#config.rateLimitDelta
          : this.#config.failureDelta;
    const next: HealthEntry = {
      score: clamp(baseScore + delta, this.#config.minScore, this.#config.maxScore),
      lastUpdatedMs: atMs,
      consecutiveFailures: event === "success" ? 0 : (previous?.consecutiveFailures ?? 0) + 1,
      reason: event === "success" ? "success" : event === "rate-limited" ? "rate-limit" : "failure",
    };
    this.#entries.set(accountId, next);
    return {
      accountId,
      score: next.score,
      consecutiveFailures: next.consecutiveFailures,
      lastUpdatedAt: new Date(atMs).toISOString(),
      reason: next.reason,
    };
  }

  public reset(accountId: AccountId): boolean {
    return this.#entries.delete(accountId);
  }

  public clear(): void {
    this.#entries.clear();
  }

  public get size(): number {
    return this.#entries.size;
  }
}
