import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import type { AccountQuotaSnapshot, QuotaWindow } from "../domain/quota.js";
import { planQuotaCapacity, presentQuotaWindow } from "./capacity-plan.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000021");

function snapshot(windows: readonly QuotaWindow[]): AccountQuotaSnapshot {
  return {
    accountId: ACCOUNT_ID,
    windows,
    capturedAt: "2026-07-22T00:00:00.000Z",
    staleAfter: "2026-07-22T00:05:00.000Z",
  };
}

function window(kind: QuotaWindow["kind"], remaining: number): QuotaWindow {
  return {
    kind,
    usedPercent: 50,
    remainingPercent: 50,
    absolute: {
      remaining,
      capacity: 200,
      unit: "requests",
      comparabilityKey: "responses-standard",
    },
    resetsAt: "2026-07-29T00:00:00.000Z",
    observedAt: "2026-07-22T00:00:00.000Z",
    source: "response-headers",
    confidence: "exact",
  };
}

describe("quota capacity presentation and planner", () => {
  it("preserves independent windows and applies the lower comparable constraint", () => {
    const plan = planQuotaCapacity(snapshot([window("short", 100), window("weekly", 40)]));
    expect(plan).toMatchObject({
      availability: "available",
      reason: "capacity-available",
      primaryWindowIndex: 0,
      constrainedByWindowIndex: 1,
      effectiveAbsolute: { remaining: 40, unit: "requests" },
      effectiveRemainingPercent: 20,
    });
    expect(plan.windows).toHaveLength(2);
    expect(plan.windows.map((item) => item.kind)).toEqual(["short", "weekly"]);
  });

  it("keeps percentage-only windows independent without inventing absolute capacity", () => {
    const percentOnly: QuotaWindow[] = [
      {
        kind: "short",
        usedPercent: 20,
        remainingPercent: 80,
        observedAt: "2026-07-22T00:00:00.000Z",
        source: "response-headers",
        confidence: "estimated",
      },
      {
        kind: "weekly",
        usedPercent: 99,
        remainingPercent: 1,
        observedAt: "2026-07-22T00:00:00.000Z",
        source: "response-headers",
        confidence: "estimated",
      },
    ];
    const plan = planQuotaCapacity(snapshot(percentOnly));
    expect(plan.availability).toBe("available");
    expect(plan.effectiveAbsolute).toBeNull();
    expect(plan.effectiveRemainingPercent).toBe(80);
    expect(plan.constrainedByWindowIndex).toBeNull();
  });

  it("distinguishes empty, missing, contradictory, and exhausted data", () => {
    expect(planQuotaCapacity(snapshot([]))).toMatchObject({
      availability: "unknown",
      reason: "incomplete-window-data",
    });
    const missing = presentQuotaWindow(
      {
        kind: "other",
        observedAt: "2026-07-22T00:00:00.000Z",
        source: "response-headers",
        confidence: "unknown",
      },
      0,
    );
    expect(missing.state).toBe("unknown");
    const contradictory = presentQuotaWindow(
      {
        kind: "short",
        usedPercent: 80,
        remainingPercent: 40,
        observedAt: "2026-07-22T00:00:00.000Z",
        source: "response-headers",
        confidence: "exact",
      },
      0,
    );
    expect(contradictory.state).toBe("contradictory");
    const exhausted = planQuotaCapacity(
      snapshot([
        {
          ...window("short", 0),
          usedPercent: 100,
          remainingPercent: 0,
        },
        window("weekly", 50),
      ]),
    );
    expect(exhausted).toMatchObject({
      availability: "exhausted",
      reason: "window-exhausted",
    });
  });

  it("marks out-of-range percentages and impossible absolute capacity contradictory", () => {
    expect(
      presentQuotaWindow(
        {
          ...window("short", 150),
          usedPercent: 120,
          absolute: {
            remaining: 150,
            capacity: 100,
            unit: "requests",
            comparabilityKey: "responses-standard",
          },
        },
        0,
      ).state,
    ).toBe("contradictory");
  });
});
