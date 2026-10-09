import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import type { Clock } from "../time/clock.js";
import { AccountCircuitBreaker } from "./circuit-breaker.js";

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000081");

class MutableClock implements Clock {
  public current = new Date("2026-07-22T00:00:00.000Z");

  public now(): Date {
    return new Date(this.current);
  }

  public advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

describe("AccountCircuitBreaker", () => {
  it("opens after the bounded failure threshold and rejects during cooldown", () => {
    const clock = new MutableClock();
    const breaker = new AccountCircuitBreaker(ACCOUNT, clock, {
      failureThreshold: 2,
      resetTimeoutMs: 1_000,
    });
    expect(breaker.recordFailure("network").state).toBe("closed");
    expect(breaker.recordFailure("upstream")).toMatchObject({
      state: "open",
      openReason: "failure-threshold",
      failureCount: 2,
    });
    expect(breaker.tryAcquire()).toMatchObject({
      allowed: false,
      reason: "circuit-open",
      retryAfterMs: 1_000,
    });
  });

  it("allows a bounded half-open probe and closes after success", () => {
    const clock = new MutableClock();
    const breaker = new AccountCircuitBreaker(ACCOUNT, clock, {
      failureThreshold: 1,
      resetTimeoutMs: 1_000,
    });
    breaker.recordFailure("network");
    clock.advance(1_000);
    expect(breaker.tryAcquire()).toMatchObject({ allowed: true, probe: true });
    expect(breaker.tryAcquire()).toMatchObject({
      allowed: false,
      reason: "half-open-probe-limit",
    });
    expect(breaker.recordSuccess()).toMatchObject({
      state: "closed",
      failureCount: 0,
      openReason: null,
    });
  });

  it("reopens immediately when a half-open probe fails", () => {
    const clock = new MutableClock();
    const breaker = new AccountCircuitBreaker(ACCOUNT, clock, {
      failureThreshold: 1,
      resetTimeoutMs: 500,
    });
    breaker.recordFailure("network");
    clock.advance(500);
    breaker.tryAcquire();
    expect(breaker.recordFailure("upstream")).toMatchObject({
      state: "open",
      openReason: "half-open-failure",
      retryAt: "2026-07-22T00:00:01.000Z",
    });
  });

  it("opens rate-limit cooldown immediately and honors a longer retry delay", () => {
    const clock = new MutableClock();
    const breaker = new AccountCircuitBreaker(ACCOUNT, clock, { resetTimeoutMs: 500 });
    expect(breaker.recordFailure("rate-limit", { cooldownMs: 2_000 })).toMatchObject({
      state: "open",
      openReason: "rate-limit",
      retryAt: "2026-07-22T00:00:02.000Z",
    });
    clock.advance(1_000);
    expect(breaker.tryAcquire()).toMatchObject({ allowed: false, retryAfterMs: 1_000 });
  });

  it("honors provider cooldowns on non-rate-limit failures", () => {
    const clock = new MutableClock();
    const breaker = new AccountCircuitBreaker(ACCOUNT, clock, {
      failureThreshold: 3,
      resetTimeoutMs: 30_000,
    });

    const snapshot = breaker.recordFailure("network", { cooldownMs: 3_600_000 });
    expect(snapshot).toMatchObject({
      state: "open",
      openReason: "failure-threshold",
      retryAt: "2026-07-22T01:00:00.000Z",
    });
    expect(breaker.tryAcquire()).toMatchObject({
      allowed: false,
      retryAfterMs: 3_600_000,
    });
  });

  it("prunes failures outside the configured window and handles backwards time safely", () => {
    const clock = new MutableClock();
    const breaker = new AccountCircuitBreaker(ACCOUNT, clock, {
      failureThreshold: 2,
      failureWindowMs: 100,
    });
    breaker.recordFailure("network");
    clock.advance(101);
    expect(breaker.recordFailure("network")).toMatchObject({ state: "closed", failureCount: 1 });
    clock.advance(-50);
    expect(breaker.getSnapshot().failureCount).toBe(0);
  });

  it("keeps state instance-owned and supports explicit reset", () => {
    const clock = new MutableClock();
    const first = new AccountCircuitBreaker(ACCOUNT, clock, { failureThreshold: 1 });
    const second = new AccountCircuitBreaker(ACCOUNT, clock, { failureThreshold: 1 });
    first.recordFailure("network");
    expect(first.getSnapshot().state).toBe("open");
    expect(second.getSnapshot().state).toBe("closed");
    expect(first.reset()).toMatchObject({ state: "closed", failureCount: 0 });
  });

  it("rejects unbounded configuration, cooldowns and invalid clock values", () => {
    const clock = new MutableClock();
    expect(() => new AccountCircuitBreaker(ACCOUNT, clock, { failureThreshold: 0 })).toThrow(
      RangeError,
    );
    expect(() => new AccountCircuitBreaker(ACCOUNT, clock, { resetTimeoutMs: 86_400_001 })).toThrow(
      RangeError,
    );
    const breaker = new AccountCircuitBreaker(ACCOUNT, clock);
    expect(() => breaker.recordFailure("rate-limit", { cooldownMs: 0 })).toThrow(RangeError);
    clock.current = new Date("invalid");
    expect(() => breaker.getSnapshot()).toThrow(RangeError);
  });
});
