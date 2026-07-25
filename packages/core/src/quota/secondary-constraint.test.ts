import { describe, expect, it } from "vitest";

import type { QuotaWindow } from "../domain/quota.js";
import { applySecondaryQuotaConstraint } from "./secondary-constraint.js";

function window(remaining: number, overrides: Partial<QuotaWindow> = {}): QuotaWindow {
  return {
    kind: "short",
    remainingPercent: 50,
    absolute: {
      remaining,
      capacity: 200,
      unit: "requests",
      comparabilityKey: "responses-standard",
    },
    observedAt: "2026-07-22T00:00:00.000Z",
    source: "response-headers",
    confidence: "exact",
    ...overrides,
  };
}

describe("secondary quota constraint", () => {
  it("caps a primary absolute value and scales its presentation percentage", () => {
    const primary = window(100);
    const secondary = window(40, { kind: "weekly" });
    const result = applySecondaryQuotaConstraint(primary, secondary);
    expect(result).toEqual({
      applied: true,
      effective: {
        remaining: 40,
        capacity: 200,
        unit: "requests",
        comparabilityKey: "responses-standard",
      },
      effectiveRemainingPercent: 20,
      reason: "applied",
    });
    expect(primary.absolute?.remaining).toBe(100);
  });

  it("does not constrain percentage-only or incompatible windows", () => {
    const primary = window(100);
    const percentageOnly: QuotaWindow = {
      kind: "weekly",
      remainingPercent: 1,
      observedAt: "2026-07-22T00:00:00.000Z",
      source: "response-headers",
      confidence: "exact",
    };
    expect(applySecondaryQuotaConstraint(primary, percentageOnly)).toMatchObject({
      applied: false,
      reason: "not-comparable",
    });
    expect(
      applySecondaryQuotaConstraint(
        primary,
        window(1, {
          absolute: {
            remaining: 1,
            unit: "tokens",
            comparabilityKey: "responses-standard",
          },
        }),
      ),
    ).toMatchObject({ applied: false, reason: "not-comparable" });
    expect(
      applySecondaryQuotaConstraint(primary, window(1, { confidence: "unknown" })),
    ).toMatchObject({ applied: false, reason: "not-comparable" });
  });

  it("keeps primary capacity when the comparable secondary window is not lower", () => {
    expect(applySecondaryQuotaConstraint(window(50), window(75))).toMatchObject({
      applied: false,
      effective: { remaining: 50 },
      reason: "not-lower",
    });
  });
});
