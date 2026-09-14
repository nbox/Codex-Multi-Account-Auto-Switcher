import { describe, expect, it } from "vitest";

import { accountId, type AccountId } from "../domain/ids.js";
import type { AccountQuotaSnapshot } from "../domain/quota.js";
import { selectQuotaAwareAccount, type AutomaticQuotaCandidate } from "./quota-selector.js";

const NOW = new Date("2026-07-22T12:00:00.000Z");
const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000061");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000062");
const ACCOUNT_C = accountId("00000000-0000-4000-8000-000000000063");

function snapshot(
  account: AccountId,
  remainingPercent: number,
  staleAfter = "2026-07-22T13:00:00.000Z",
): AccountQuotaSnapshot {
  return {
    accountId: account,
    windows: [
      {
        kind: "short",
        remainingPercent,
        usedPercent: 100 - remainingPercent,
        observedAt: "2026-07-22T11:59:00.000Z",
        source: "upstream",
        confidence: "exact",
      },
    ],
    capturedAt: "2026-07-22T11:59:00.000Z",
    staleAfter,
  };
}

function candidate(
  id: AccountId,
  quota: AccountQuotaSnapshot | null,
  status: "ready" | "refreshing" | "cooldown" = "ready",
  routingPriority: 1 | 2 | 3 | 4 | 5 = 3,
): AutomaticQuotaCandidate {
  return {
    account: { id, enabled: true, status, routingPriority },
    snapshot: quota,
  };
}

describe("selectQuotaAwareAccount", () => {
  it("selects the account with the greatest known remaining quota", () => {
    expect(
      selectQuotaAwareAccount(
        [
          candidate(ACCOUNT_A, snapshot(ACCOUNT_A, 35)),
          candidate(ACCOUNT_B, snapshot(ACCOUNT_B, 80)),
        ],
        NOW,
      ),
    ).toEqual({
      kind: "selected",
      accountId: ACCOUNT_B,
      reason: "highest-available-quota",
      remainingPercent: 80,
      remainingAbsolute: null,
      skipped: [],
    });
  });

  it("ranks percentage-only accounts by the most restrictive independent window", () => {
    const multiWindow = (
      account: AccountId,
      short: number,
      weekly: number,
    ): AccountQuotaSnapshot => ({
      accountId: account,
      windows: [
        {
          kind: "short",
          remainingPercent: short,
          usedPercent: 100 - short,
          observedAt: "2026-07-22T11:59:00.000Z",
          source: "response-headers",
          confidence: "estimated",
        },
        {
          kind: "weekly",
          remainingPercent: weekly,
          usedPercent: 100 - weekly,
          observedAt: "2026-07-22T11:59:00.000Z",
          source: "response-headers",
          confidence: "estimated",
        },
      ],
      capturedAt: "2026-07-22T11:59:00.000Z",
      staleAfter: "2026-07-22T13:00:00.000Z",
    });

    expect(
      selectQuotaAwareAccount(
        [
          candidate(ACCOUNT_A, multiWindow(ACCOUNT_A, 100, 1)),
          candidate(ACCOUNT_B, multiWindow(ACCOUNT_B, 50, 50)),
        ],
        NOW,
      ),
    ).toMatchObject({ kind: "selected", accountId: ACCOUNT_B, remainingPercent: 50 });
  });

  it("selects by priority before comparing remaining quota", () => {
    const result = selectQuotaAwareAccount(
      [
        candidate(ACCOUNT_A, snapshot(ACCOUNT_A, 95), "ready", 3),
        candidate(ACCOUNT_B, snapshot(ACCOUNT_B, 20), "ready", 5),
      ],
      NOW,
    );
    expect(result).toMatchObject({ kind: "selected", accountId: ACCOUNT_B });
    expect(result.kind === "selected" ? result.skipped : []).toContainEqual({
      accountId: ACCOUNT_A,
      reason: "lower-routing-priority",
    });
  });

  it("falls back when a higher-priority account has no usable quota", () => {
    const result = selectQuotaAwareAccount(
      [
        candidate(ACCOUNT_A, null, "ready", 5),
        candidate(ACCOUNT_B, snapshot(ACCOUNT_B, 70), "ready", 3),
      ],
      NOW,
    );
    expect(result).toMatchObject({ kind: "selected", accountId: ACCOUNT_B });
    expect(result.kind === "selected" ? result.skipped : []).toContainEqual({
      accountId: ACCOUNT_A,
      reason: "quota-missing",
    });
  });

  it("prefers a fresher equal-balance snapshot, then the nearest reset", () => {
    const snapshotWithDates = (
      account: AccountId,
      capturedAt: string,
      resetsAt: string,
    ): AccountQuotaSnapshot => ({
      ...snapshot(account, 100),
      capturedAt,
      windows: [{ ...snapshot(account, 100).windows[0]!, resetsAt }],
    });
    const selected = selectQuotaAwareAccount(
      [
        candidate(
          ACCOUNT_A,
          snapshotWithDates(ACCOUNT_A, "2026-07-22T11:59:00.000Z", "2026-07-29T00:00:00.000Z"),
        ),
        candidate(
          ACCOUNT_B,
          snapshotWithDates(ACCOUNT_B, "2026-07-22T12:00:00.000Z", "2026-07-30T00:00:00.000Z"),
        ),
      ],
      NOW,
    );
    expect(selected).toMatchObject({ kind: "selected", accountId: ACCOUNT_B });

    const sameCapture = selectQuotaAwareAccount(
      [
        candidate(
          ACCOUNT_A,
          snapshotWithDates(ACCOUNT_A, "2026-07-22T12:00:00.000Z", "2026-07-30T00:00:00.000Z"),
        ),
        candidate(
          ACCOUNT_B,
          snapshotWithDates(ACCOUNT_B, "2026-07-22T12:00:00.000Z", "2026-07-29T00:00:00.000Z"),
        ),
      ],
      NOW,
    );
    expect(sameCapture).toMatchObject({ kind: "selected", accountId: ACCOUNT_B });
  });

  it("allows a refreshing account but skips stale, unknown and exhausted snapshots", () => {
    const result = selectQuotaAwareAccount(
      [
        candidate(ACCOUNT_A, snapshot(ACCOUNT_A, 50), "refreshing"),
        candidate(ACCOUNT_B, snapshot(ACCOUNT_B, 90, "2026-07-22T11:59:30.000Z")),
        candidate(ACCOUNT_C, null),
      ],
      NOW,
    );
    expect(result).toMatchObject({ kind: "selected", accountId: ACCOUNT_A });
    expect(result.kind === "selected" ? result.skipped : []).toEqual([
      { accountId: ACCOUNT_B, reason: "quota-stale" },
      { accountId: ACCOUNT_C, reason: "quota-missing" },
    ]);
  });

  it("fails closed with explicit reasons when no account is eligible", () => {
    expect(
      selectQuotaAwareAccount(
        [
          candidate(ACCOUNT_A, snapshot(ACCOUNT_A, 0)),
          candidate(ACCOUNT_B, snapshot(ACCOUNT_B, 70), "cooldown"),
        ],
        NOW,
      ),
    ).toEqual({
      kind: "unavailable",
      reason: "pool-exhausted",
      skipped: [
        { accountId: ACCOUNT_A, reason: "quota-exhausted" },
        { accountId: ACCOUNT_B, reason: "cooldown-active" },
      ],
    });
  });

  it("keeps an absolute quota from being compared to an incompatible metric", () => {
    const base = snapshot(ACCOUNT_A, 20);
    const absolute: AccountQuotaSnapshot = {
      ...base,
      windows: [
        {
          kind: "short",
          absolute: { remaining: 10, capacity: 100, unit: "tokens", comparabilityKey: "model-a" },
          observedAt: "2026-07-22T11:59:00.000Z",
          source: "upstream",
          confidence: "exact",
        },
      ],
    };
    expect(
      selectQuotaAwareAccount(
        [candidate(ACCOUNT_A, absolute), candidate(ACCOUNT_B, snapshot(ACCOUNT_B, 90))],
        NOW,
      ),
    ).toMatchObject({ kind: "selected", accountId: ACCOUNT_A });
  });

  it("rejects duplicate or unbounded candidate sets", () => {
    expect(() =>
      selectQuotaAwareAccount(
        [
          candidate(ACCOUNT_A, snapshot(ACCOUNT_A, 50)),
          candidate(ACCOUNT_A, snapshot(ACCOUNT_A, 50)),
        ],
        NOW,
      ),
    ).toThrow(TypeError);
    expect(() =>
      selectQuotaAwareAccount(
        Array.from({ length: 1_025 }, (_, index) => {
          const id = accountId(
            `00000000-0000-4000-8000-${(100 + index).toString(16).padStart(12, "0")}`,
          );
          return candidate(id, snapshot(id, 50));
        }),
        NOW,
      ),
    ).toThrow(RangeError);
  });
});
