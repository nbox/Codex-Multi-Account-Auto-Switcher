import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import {
  DEFAULT_HEALTH_SCORE_CONFIG,
  HealthScoreTracker,
  type HealthScoreConfig,
} from "./health-score.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000041");
const START = new Date("2026-07-22T00:00:00.000Z");

describe("HealthScoreTracker", () => {
  it("starts every account at the configured maximum without credentials", () => {
    const tracker = new HealthScoreTracker();
    expect(tracker.get(ACCOUNT_ID, START)).toEqual({
      accountId: ACCOUNT_ID,
      score: DEFAULT_HEALTH_SCORE_CONFIG.maxScore,
      consecutiveFailures: 0,
      lastUpdatedAt: null,
      reason: "initial",
    });
  });

  it("applies success, rate-limit and failure deltas with bounded scores", () => {
    const tracker = new HealthScoreTracker({
      maxScore: 10,
      minScore: 0,
      successDelta: 2,
      rateLimitDelta: -3,
      failureDelta: -5,
    });
    expect(tracker.record(ACCOUNT_ID, "failure", START)).toMatchObject({
      score: 5,
      consecutiveFailures: 1,
      reason: "failure",
    });
    expect(tracker.record(ACCOUNT_ID, "rate-limited", START)).toMatchObject({
      score: 2,
      consecutiveFailures: 2,
      reason: "rate-limit",
    });
    expect(tracker.record(ACCOUNT_ID, "failure", START)).toMatchObject({
      score: 0,
      consecutiveFailures: 3,
    });
    expect(tracker.record(ACCOUNT_ID, "success", START)).toMatchObject({
      score: 2,
      consecutiveFailures: 0,
      reason: "success",
    });
  });

  it("recovers passively by elapsed time without mutating failure history", () => {
    const tracker = new HealthScoreTracker({ passiveRecoveryPerHour: 10 });
    tracker.record(ACCOUNT_ID, "failure", START);
    expect(tracker.get(ACCOUNT_ID, new Date("2026-07-22T01:00:00.000Z"))).toMatchObject({
      score: 90,
      consecutiveFailures: 1,
      lastUpdatedAt: "2026-07-22T00:00:00.000Z",
      reason: "failure",
    });
  });

  it("does not recover for a backwards clock and supports reset/clear", () => {
    const tracker = new HealthScoreTracker();
    tracker.record(ACCOUNT_ID, "failure", START);
    expect(tracker.get(ACCOUNT_ID, new Date("2026-07-21T23:00:00.000Z")).score).toBe(80);
    expect(tracker.reset(ACCOUNT_ID)).toBe(true);
    expect(tracker.reset(ACCOUNT_ID)).toBe(false);
    tracker.record(ACCOUNT_ID, "failure", START);
    tracker.clear();
    expect(tracker.size).toBe(0);
  });

  it("rejects invalid configuration and timestamps", () => {
    expect(() => new HealthScoreTracker({ minScore: 10, maxScore: 0 })).toThrow(RangeError);
    expect(() => new HealthScoreTracker({ passiveRecoveryPerHour: -1 })).toThrow(RangeError);
    expect(() => new HealthScoreTracker({ successDelta: -1 })).toThrow(RangeError);
    expect(() => new HealthScoreTracker({ failureDelta: 1 })).toThrow(RangeError);
    const tracker = new HealthScoreTracker();
    expect(() => tracker.get(ACCOUNT_ID, new Date("invalid"))).toThrow(RangeError);
  });

  it("accepts a fully explicit finite configuration", () => {
    const config: HealthScoreConfig = {
      successDelta: 1,
      rateLimitDelta: -2,
      failureDelta: -4,
      maxScore: 100,
      minScore: 0,
      passiveRecoveryPerHour: 1,
    };
    expect(new HealthScoreTracker(config).size).toBe(0);
  });
});
