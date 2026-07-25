import { describe, expect, it, vi } from "vitest";

import { accountId, type AccountQuotaSnapshot, type Clock, type QuotaWindow } from "../index.js";
import { QuotaResetScheduler, type QuotaResetScheduleInput } from "./reset-scheduler.js";
import type { SleepTimer } from "../time/abortable-sleep.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000031");
const NOW = new Date("2026-07-22T00:00:00.000Z");

function snapshot(
  windows: readonly QuotaWindow[],
  staleAfter = "2026-07-22T00:10:00.000Z",
  capturedAt = "2026-07-22T00:00:00.000Z",
): AccountQuotaSnapshot {
  return {
    accountId: ACCOUNT_ID,
    windows,
    capturedAt,
    staleAfter,
  };
}

function window(
  kind: QuotaWindow["kind"],
  resetsAt: string | undefined,
  overrides: Partial<QuotaWindow> = {},
): QuotaWindow {
  return {
    kind,
    usedPercent: 20,
    remainingPercent: 80,
    ...(resetsAt === undefined ? {} : { resetsAt }),
    observedAt: "2026-07-22T00:00:00.000Z",
    source: "response-headers",
    confidence: "exact",
    ...overrides,
  };
}

function input(
  windows: readonly QuotaWindow[],
  onReset = vi.fn(),
  staleAfter = "2026-07-22T00:10:00.000Z",
  capturedAt = "2026-07-22T00:00:00.000Z",
): QuotaResetScheduleInput {
  return { accountId: ACCOUNT_ID, snapshot: snapshot(windows, staleAfter, capturedAt), onReset };
}

function fakeTimer() {
  const callbacks: Array<() => void> = [];
  const timer: SleepTimer = {
    schedule(callback) {
      callbacks.push(callback);
      return () => {
        const index = callbacks.indexOf(callback);
        if (index >= 0) callbacks.splice(index, 1);
      };
    },
  };
  return { timer, callbacks };
}

describe("QuotaResetScheduler", () => {
  it("schedules only future, known reset windows and skips unsafe inputs", () => {
    const { timer, callbacks } = fakeTimer();
    const clock: Clock = { now: () => NOW };
    const scheduler = new QuotaResetScheduler({ clock, timer });
    const result = scheduler.schedule(
      input([
        window("short", "2026-07-22T00:05:00.000Z"),
        window("weekly", "2026-07-21T23:59:00.000Z"),
        window("monthly", undefined),
        window("other", "not-a-date"),
        window("other", "2026-07-22T00:20:00.000Z", { confidence: "unknown" }),
      ]),
    );
    expect(result.scheduled).toEqual([
      {
        accountId: ACCOUNT_ID,
        windowKind: "short",
        resetAt: "2026-07-22T00:05:00.000Z",
        delayMs: 300_000,
      },
    ]);
    expect(result.skipped).toEqual([
      { windowKind: "weekly", reason: "past-reset" },
      { windowKind: "monthly", reason: "missing-reset" },
      { windowKind: "other", reason: "invalid-reset" },
      { windowKind: "other", reason: "low-confidence" },
    ]);
    expect(callbacks).toHaveLength(1);
  });

  it("replaces an account's old schedule and cancellation is idempotent", () => {
    const { timer, callbacks } = fakeTimer();
    const scheduler = new QuotaResetScheduler({ clock: { now: () => NOW }, timer });
    scheduler.schedule(input([window("short", "2026-07-22T00:05:00.000Z")]));
    expect(scheduler.pendingCount).toBe(1);
    scheduler.schedule(input([window("short", "2026-07-22T00:06:00.000Z")]));
    expect(scheduler.pendingCount).toBe(1);
    expect(callbacks).toHaveLength(1);
    expect(scheduler.cancel(ACCOUNT_ID)).toBe(1);
    expect(scheduler.cancel(ACCOUNT_ID)).toBe(0);
    expect(scheduler.pendingCount).toBe(0);
    expect(callbacks).toHaveLength(0);
  });

  it("bounds pending schedules and keeps long timers in safe chunks", () => {
    const { timer, callbacks } = fakeTimer();
    const scheduler = new QuotaResetScheduler({
      clock: { now: () => NOW },
      timer,
      maxPending: 1,
      minDelayMs: 100,
      maxTimerDelayMs: 1_000,
    });
    const result = scheduler.schedule(
      input([
        window("weekly", "2026-07-22T00:00:01.000Z"),
        window("monthly", "2026-07-23T00:00:00.000Z"),
      ]),
    );
    expect(result.scheduled).toHaveLength(1);
    expect(result.skipped).toEqual([{ windowKind: "monthly", reason: "capacity" }]);
    expect(scheduler.pendingCount).toBe(1);
    expect(callbacks).toHaveLength(1);
    // The 1-second deadline is scheduled with the injected minimum delay and
    // cannot turn into a zero-delay spin.
    expect(result.scheduled[0]?.delayMs).toBe(1_000);
  });

  it("re-arms a long deadline and fires once when the clock reaches reset", () => {
    const { timer, callbacks } = fakeTimer();
    let current = NOW;
    const clock: Clock = { now: () => current };
    const onReset = vi.fn();
    const scheduler = new QuotaResetScheduler({
      clock,
      timer,
      maxTimerDelayMs: 1_000,
      minDelayMs: 100,
    });
    scheduler.schedule(input([window("short", "2026-07-22T00:00:02.500Z")], onReset));
    expect(callbacks).toHaveLength(1);
    callbacks.shift()?.();
    expect(callbacks).toHaveLength(1);
    expect(onReset).not.toHaveBeenCalled();
    current = new Date("2026-07-22T00:00:02.500Z");
    callbacks.shift()?.();
    expect(onReset).toHaveBeenCalledOnce();
    expect(scheduler.pendingCount).toBe(0);
    expect(callbacks).toHaveLength(0);
  });

  it("does not schedule stale or contradictory snapshots", () => {
    const { timer } = fakeTimer();
    const scheduler = new QuotaResetScheduler({ clock: { now: () => NOW }, timer });
    expect(
      scheduler.schedule(
        input(
          [window("short", "2026-07-22T00:05:00.000Z")],
          vi.fn(),
          "2026-07-21T23:59:00.000Z",
          "2026-07-21T23:00:00.000Z",
        ),
      ),
    ).toMatchObject({
      scheduled: [],
      skipped: [{ windowKind: "short", reason: "snapshot-stale" }],
    });
    expect(
      scheduler.schedule(
        input([window("short", "2026-07-22T00:05:00.000Z", { usedPercent: 101 })]),
      ),
    ).toMatchObject({
      scheduled: [],
      skipped: [{ windowKind: "short", reason: "invalid-reset" }],
    });
    expect(
      scheduler.schedule({
        accountId: ACCOUNT_ID,
        snapshot: {
          ...snapshot([window("short", "2026-07-22T00:05:00.000Z")]),
          capturedAt: "2026-07-22T02:00:00.000Z",
          staleAfter: "2026-07-22T02:05:00.000Z",
        },
        onReset: vi.fn(),
      }),
    ).toMatchObject({
      scheduled: [],
      skipped: [{ windowKind: "short", reason: "snapshot-contradictory" }],
    });
  });
});
