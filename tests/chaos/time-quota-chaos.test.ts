import {
  accountId,
  AccountCircuitBreaker,
  QuotaResetScheduler,
  type AccountQuotaSnapshot,
  type Clock,
  type QuotaWindow,
} from "../../packages/core/src/index.js";
import { describe, expect, it, vi } from "vitest";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000731");

class ChaosTimer {
  public readonly callbacks: Array<() => void> = [];

  public readonly timer = {
    schedule: (callback: () => void) => {
      this.callbacks.push(callback);
      return () => {
        const index = this.callbacks.indexOf(callback);
        if (index >= 0) this.callbacks.splice(index, 1);
      };
    },
  };

  public fireNext(): void {
    const callback = this.callbacks.shift();
    if (callback === undefined) throw new Error("No scheduled chaos timer");
    callback();
  }
}

function snapshot(capturedAt: string, resetsAt: string): AccountQuotaSnapshot {
  const window: QuotaWindow = {
    kind: "short",
    usedPercent: 100,
    remainingPercent: 0,
    resetsAt,
    observedAt: capturedAt,
    source: "response-headers",
    confidence: "exact",
  };
  return {
    accountId: ACCOUNT_ID,
    windows: [window],
    capturedAt,
    staleAfter: new Date(Date.parse(capturedAt) + 10 * 60_000).toISOString(),
  };
}

describe("chaos: clock jumps and active quota reset", () => {
  it("re-arms on a backwards clock jump and fires one reset while requests stay active", () => {
    let current = new Date("2026-07-23T00:00:00.000Z");
    const clock: Clock = { now: () => current };
    const timer = new ChaosTimer();
    const onReset = vi.fn();
    let activeRequests = 3;
    const scheduler = new QuotaResetScheduler({
      clock,
      timer: timer.timer,
      minDelayMs: 10,
      maxTimerDelayMs: 1_000,
    });
    scheduler.schedule({
      accountId: ACCOUNT_ID,
      snapshot: snapshot(current.toISOString(), "2026-07-23T00:00:02.000Z"),
      onReset: (event) => {
        expect(activeRequests).toBe(3);
        onReset(event);
      },
    });

    current = new Date("2026-07-22T23:00:00.000Z");
    timer.fireNext();
    expect(onReset).not.toHaveBeenCalled();
    expect(timer.callbacks).toHaveLength(1);
    expect(activeRequests).toBe(3);

    current = new Date("2026-07-23T00:00:02.000Z");
    timer.fireNext();
    expect(onReset).toHaveBeenCalledOnce();
    expect(scheduler.pendingCount).toBe(0);
    expect(timer.callbacks).toHaveLength(0);
    activeRequests = 0;
  });

  it("does not close a circuit early when the wall clock jumps backwards", () => {
    let now = new Date("2026-07-23T00:00:00.000Z");
    const breaker = new AccountCircuitBreaker(
      ACCOUNT_ID,
      { now: () => now },
      {
        failureThreshold: 1,
        resetTimeoutMs: 1_000,
      },
    );
    expect(breaker.recordFailure("network").state).toBe("open");

    now = new Date("2026-07-22T23:00:00.000Z");
    expect(breaker.tryAcquire()).toMatchObject({ allowed: false, reason: "circuit-open" });
    now = new Date("2026-07-23T00:00:01.000Z");
    expect(breaker.tryAcquire()).toMatchObject({ allowed: true, probe: true });
  });
});
