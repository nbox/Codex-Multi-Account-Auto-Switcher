import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import type { AccountQuotaSnapshot, QuotaWindow } from "../domain/quota.js";
import { assessQuotaSnapshot } from "./snapshot-assessment.js";

const NOW = new Date("2026-07-22T00:05:00.000Z");
const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000021");

function window(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
  return {
    kind: "short",
    usedPercent: 20,
    remainingPercent: 80,
    observedAt: "2026-07-22T00:00:00.000Z",
    source: "response-headers",
    confidence: "exact",
    ...overrides,
  };
}

function snapshot(
  windows: readonly QuotaWindow[],
  overrides: Partial<AccountQuotaSnapshot> = {},
): AccountQuotaSnapshot {
  return {
    accountId: ACCOUNT_ID,
    windows,
    capturedAt: "2026-07-22T00:00:00.000Z",
    staleAfter: "2026-07-22T00:10:00.000Z",
    ...overrides,
  };
}

describe("quota snapshot assessment", () => {
  it("distinguishes an absent or empty snapshot from exhausted capacity", () => {
    expect(assessQuotaSnapshot(null, NOW)).toEqual({
      state: "missing",
      capacityAvailability: null,
      ageMs: null,
      staleByMs: null,
      isStale: false,
      hasContradiction: false,
      hasLowConfidence: true,
    });
    expect(assessQuotaSnapshot(snapshot([]), NOW)).toMatchObject({
      state: "missing",
      capacityAvailability: "unknown",
      hasLowConfidence: true,
    });
  });

  it("reports fresh exact data with an injected clock", () => {
    expect(assessQuotaSnapshot(snapshot([window()]), NOW)).toEqual({
      state: "fresh",
      capacityAvailability: "available",
      ageMs: 300_000,
      staleByMs: null,
      isStale: false,
      hasContradiction: false,
      hasLowConfidence: false,
    });
  });

  it("keeps staleness independent from exhausted capacity", () => {
    const exhausted = window({ usedPercent: 100, remainingPercent: 0 });
    const result = assessQuotaSnapshot(
      snapshot([exhausted], { staleAfter: "2026-07-22T00:04:00.000Z" }),
      NOW,
    );
    expect(result).toMatchObject({
      state: "stale",
      capacityAvailability: "exhausted",
      isStale: true,
      staleByMs: 60_000,
    });
  });

  it("keeps low-confidence and contradictory data distinct", () => {
    expect(assessQuotaSnapshot(snapshot([window({ confidence: "unknown" })]), NOW)).toMatchObject({
      state: "low-confidence",
      capacityAvailability: "unknown",
      hasLowConfidence: true,
    });
    expect(
      assessQuotaSnapshot(snapshot([window({ usedPercent: 80, remainingPercent: 40 })]), NOW),
    ).toMatchObject({
      state: "contradictory",
      capacityAvailability: "contradictory",
      hasContradiction: true,
    });
  });

  it("tolerates bounded future skew and rejects invalid or far-future timestamps", () => {
    expect(
      assessQuotaSnapshot(
        snapshot([window({ observedAt: "2026-07-22T00:06:00.000Z" })], {
          capturedAt: "2026-07-22T00:06:00.000Z",
          staleAfter: "2026-07-22T00:11:00.000Z",
        }),
        NOW,
      ),
    ).toMatchObject({ state: "fresh", ageMs: 0 });
    expect(
      assessQuotaSnapshot(
        snapshot([window()], {
          capturedAt: "2026-07-22T02:00:00.000Z",
          staleAfter: "2026-07-22T02:05:00.000Z",
        }),
        NOW,
      ),
    ).toMatchObject({ state: "contradictory", hasContradiction: true });
    expect(
      assessQuotaSnapshot(
        snapshot([window()], { capturedAt: "invalid", staleAfter: "invalid" }),
        NOW,
      ),
    ).toMatchObject({ state: "contradictory", hasContradiction: true });
  });
});
