import type { AccountQuotaSnapshot, QuotaWindow, QuotaWindowKind } from "../domain/quota.js";
import { validateQuotaWindow } from "../domain/quota.js";
import type { AccountId } from "../domain/ids.js";
import type { Clock } from "../time/clock.js";
import type { SleepTimer } from "../time/abortable-sleep.js";
import { assessQuotaSnapshot } from "./snapshot-assessment.js";

const DEFAULT_MAX_PENDING = 64;
const DEFAULT_MIN_DELAY_MS = 250;
const DEFAULT_MAX_TIMER_DELAY_MS = 24 * 60 * 60_000;
const HARD_MAX_TIMER_DELAY_MS = 2_147_000_000;
const FUTURE_SKEW_TOLERANCE_MS = 5 * 60_000;

export type QuotaResetScheduleSkipReason =
  | "capacity"
  | "duplicate-window"
  | "invalid-reset"
  | "low-confidence"
  | "missing-reset"
  | "past-reset"
  | "snapshot-contradictory"
  | "snapshot-stale";

export interface QuotaResetEvent {
  readonly accountId: AccountId;
  readonly windowKind: QuotaWindowKind;
  readonly resetAt: string;
  readonly firedAt: string;
}

export interface QuotaResetScheduleInput {
  readonly accountId: AccountId;
  readonly snapshot: AccountQuotaSnapshot;
  readonly onReset: (event: QuotaResetEvent) => void;
}

export interface QuotaResetScheduleEntry {
  readonly accountId: AccountId;
  readonly windowKind: QuotaWindowKind;
  readonly resetAt: string;
  readonly delayMs: number;
}

export interface QuotaResetScheduleSkip {
  readonly windowKind: QuotaWindowKind;
  readonly reason: QuotaResetScheduleSkipReason;
}

export interface QuotaResetScheduleResult {
  readonly scheduled: readonly QuotaResetScheduleEntry[];
  readonly skipped: readonly QuotaResetScheduleSkip[];
}

export interface QuotaResetSchedulerOptions {
  readonly clock: Clock;
  readonly timer?: SleepTimer;
  readonly maxPending?: number;
  readonly minDelayMs?: number;
  readonly maxTimerDelayMs?: number;
}

interface PendingEntry {
  readonly key: string;
  readonly accountId: AccountId;
  readonly windowKind: QuotaWindowKind;
  readonly resetAt: string;
  readonly resetAtMs: number;
  readonly onReset: (event: QuotaResetEvent) => void;
  cancelTimer: (() => void) | undefined;
}

interface Candidate {
  readonly window: QuotaWindow;
  readonly resetAtMs: number;
}

function defaultTimer(): SleepTimer {
  return {
    schedule(callback, delayMs) {
      const handle = setTimeout(callback, delayMs);
      return () => clearTimeout(handle);
    },
  };
}

function keyFor(accountId: AccountId, windowKind: QuotaWindowKind): string {
  return `${accountId}:${windowKind}`;
}

function parseTimestamp(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function hasInvalidSnapshotEnvelope(snapshot: AccountQuotaSnapshot, nowMs: number): boolean {
  const capturedAtMs = parseTimestamp(snapshot.capturedAt);
  const staleAfterMs = parseTimestamp(snapshot.staleAfter);
  return (
    !Number.isFinite(nowMs) ||
    capturedAtMs === null ||
    staleAfterMs === null ||
    staleAfterMs <= capturedAtMs ||
    capturedAtMs > nowMs + FUTURE_SKEW_TOLERANCE_MS
  );
}

function safeLimit(value: number | undefined, fallback: number, minimum: number): number {
  if (!Number.isFinite(value) || value === undefined) return fallback;
  return Math.max(minimum, Math.floor(value));
}

function isValidResetCandidate(
  window: QuotaWindow,
  nowMs: number,
): { readonly candidate: Candidate } | { readonly reason: QuotaResetScheduleSkipReason } {
  if (window.resetsAt === undefined) return { reason: "missing-reset" };
  if (window.confidence === "unknown") return { reason: "low-confidence" };
  if (validateQuotaWindow(window).length > 0) return { reason: "invalid-reset" };
  const resetAtMs = parseTimestamp(window.resetsAt);
  if (resetAtMs === null) return { reason: "invalid-reset" };
  if (resetAtMs <= nowMs) return { reason: "past-reset" };
  return { candidate: { window, resetAtMs } };
}

/**
 * Schedules quota-reset notifications without owning refresh or routing policy.
 *
 * The timer and clock are injected so reset handling stays deterministic and
 * runtime-neutral. A long deadline is re-armed in bounded chunks instead of
 * passing an unsafe or platform-specific delay to the timer implementation.
 */
export class QuotaResetScheduler {
  readonly #clock: Clock;
  readonly #timer: SleepTimer;
  readonly #maxPending: number;
  readonly #minDelayMs: number;
  readonly #maxTimerDelayMs: number;
  readonly #pending = new Map<string, PendingEntry>();
  #disposed = false;

  public constructor(options: QuotaResetSchedulerOptions) {
    this.#clock = options.clock;
    this.#timer = options.timer ?? defaultTimer();
    this.#maxPending = safeLimit(options.maxPending, DEFAULT_MAX_PENDING, 1);
    this.#minDelayMs = safeLimit(options.minDelayMs, DEFAULT_MIN_DELAY_MS, 1);
    this.#maxTimerDelayMs = Math.min(
      HARD_MAX_TIMER_DELAY_MS,
      safeLimit(options.maxTimerDelayMs, DEFAULT_MAX_TIMER_DELAY_MS, this.#minDelayMs),
    );
  }

  public schedule(input: QuotaResetScheduleInput): QuotaResetScheduleResult {
    if (this.#disposed) return { scheduled: [], skipped: [] };
    const nowMs = this.#clock.now().getTime();
    if (hasInvalidSnapshotEnvelope(input.snapshot, nowMs)) {
      return {
        scheduled: [],
        skipped: input.snapshot.windows.map((window) => ({
          windowKind: window.kind,
          reason: "snapshot-contradictory" as const,
        })),
      };
    }
    const assessment = assessQuotaSnapshot(input.snapshot, new Date(nowMs));
    const previous = [...this.#pending.values()].filter(
      (entry) => entry.accountId === input.accountId,
    );
    for (const entry of previous) this.#remove(entry);

    if (assessment.isStale) {
      return {
        scheduled: [],
        skipped: input.snapshot.windows.map((window) => ({
          windowKind: window.kind,
          reason: "snapshot-stale" as const,
        })),
      };
    }
    const candidates: Candidate[] = [];
    const skipped: QuotaResetScheduleSkip[] = [];
    for (const window of input.snapshot.windows) {
      const result = isValidResetCandidate(window, nowMs);
      if ("reason" in result) {
        skipped.push({ windowKind: window.kind, reason: result.reason });
      } else {
        candidates.push(result.candidate);
      }
    }
    candidates.sort((left, right) => left.resetAtMs - right.resetAtMs);

    const selected = new Set<QuotaWindowKind>();
    for (const candidate of candidates) {
      if (selected.has(candidate.window.kind)) {
        skipped.push({ windowKind: candidate.window.kind, reason: "duplicate-window" });
        continue;
      }
      if (this.#pending.size >= this.#maxPending) {
        skipped.push({ windowKind: candidate.window.kind, reason: "capacity" });
        continue;
      }
      selected.add(candidate.window.kind);
      this.#add(input.accountId, candidate, input.onReset);
    }

    const scheduled = [...this.#pending.values()]
      .filter((entry) => entry.accountId === input.accountId)
      .sort((left, right) => left.resetAtMs - right.resetAtMs)
      .map((entry) => ({
        accountId: entry.accountId,
        windowKind: entry.windowKind,
        resetAt: entry.resetAt,
        delayMs: Math.max(0, entry.resetAtMs - nowMs),
      }));
    return { scheduled, skipped };
  }

  public cancel(accountId?: AccountId): number {
    let cancelled = 0;
    for (const entry of [...this.#pending.values()]) {
      if (accountId !== undefined && entry.accountId !== accountId) continue;
      this.#remove(entry);
      cancelled += 1;
    }
    return cancelled;
  }

  public dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.cancel();
  }

  public get pendingCount(): number {
    return this.#pending.size;
  }

  #add(
    accountId: AccountId,
    candidate: Candidate,
    onReset: (event: QuotaResetEvent) => void,
  ): void {
    const entry: PendingEntry = {
      key: keyFor(accountId, candidate.window.kind),
      accountId,
      windowKind: candidate.window.kind,
      resetAt: candidate.window.resetsAt as string,
      resetAtMs: candidate.resetAtMs,
      onReset,
      cancelTimer: undefined,
    };
    this.#pending.set(entry.key, entry);
    this.#arm(entry);
  }

  #arm(entry: PendingEntry): void {
    if (this.#disposed || !this.#pending.has(entry.key)) return;
    const nowMs = this.#clock.now().getTime();
    const remainingMs = entry.resetAtMs - nowMs;
    if (!Number.isFinite(nowMs) || !Number.isFinite(remainingMs) || remainingMs <= 0) {
      if (remainingMs <= 0 && Number.isFinite(nowMs)) this.#fire(entry, nowMs);
      else this.#remove(entry);
      return;
    }
    const delayMs = Math.max(
      this.#minDelayMs,
      Math.min(this.#maxTimerDelayMs, Math.floor(remainingMs)),
    );
    entry.cancelTimer = this.#timer.schedule(() => {
      entry.cancelTimer = undefined;
      const currentMs = this.#clock.now().getTime();
      if (Number.isFinite(currentMs) && currentMs >= entry.resetAtMs) {
        this.#fire(entry, currentMs);
      } else {
        this.#arm(entry);
      }
    }, delayMs);
  }

  #fire(entry: PendingEntry, firedAtMs: number): void {
    this.#remove(entry);
    entry.onReset({
      accountId: entry.accountId,
      windowKind: entry.windowKind,
      resetAt: entry.resetAt,
      firedAt: new Date(firedAtMs).toISOString(),
    });
  }

  #remove(entry: PendingEntry): void {
    entry.cancelTimer?.();
    entry.cancelTimer = undefined;
    this.#pending.delete(entry.key);
  }
}
