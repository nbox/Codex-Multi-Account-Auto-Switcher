import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import {
  selectActiveFirstAccount,
  selectRoundRobinAccount,
  type StrategySelection,
} from "./strategy-selector.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000071");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000072");
const ACCOUNT_C = accountId("00000000-0000-4000-8000-000000000073");

function candidate(id: typeof ACCOUNT_A, status: "ready" | "cooldown" = "ready") {
  return { id, enabled: true, status } as const;
}

function selected(result: StrategySelection): AccountSelection {
  if (result.kind !== "selected") throw new Error("expected selected result");
  return result;
}

type AccountSelection = Extract<StrategySelection, { kind: "selected" }>;

describe("strategy selectors", () => {
  it("round-robins from the account after the explicit cursor and wraps", () => {
    const candidates = [candidate(ACCOUNT_A), candidate(ACCOUNT_B), candidate(ACCOUNT_C)];
    expect(selected(selectRoundRobinAccount(candidates, ACCOUNT_A)).accountId).toBe(ACCOUNT_B);
    expect(selected(selectRoundRobinAccount(candidates, ACCOUNT_C)).accountId).toBe(ACCOUNT_A);
    expect(selected(selectRoundRobinAccount(candidates)).accountId).toBe(ACCOUNT_A);
  });

  it("round-robin skips unavailable accounts and reports the reason", () => {
    const result = selectRoundRobinAccount(
      [candidate(ACCOUNT_A), candidate(ACCOUNT_B, "cooldown"), candidate(ACCOUNT_C)],
      ACCOUNT_A,
    );
    expect(result).toMatchObject({
      kind: "selected",
      accountId: ACCOUNT_C,
      strategy: "round-robin",
    });
    expect(result.kind === "selected" ? result.skipped : []).toEqual([
      { accountId: ACCOUNT_B, reason: "cooldown-active" },
    ]);
  });

  it("active-first keeps the healthy active account regardless of input order", () => {
    expect(
      selectActiveFirstAccount([candidate(ACCOUNT_A), candidate(ACCOUNT_B)], ACCOUNT_B),
    ).toEqual({
      kind: "selected",
      accountId: ACCOUNT_B,
      strategy: "active-first",
      reason: "active-account",
      skipped: [],
    });
  });

  it("falls back to the first eligible account when the active account is unavailable", () => {
    expect(
      selectActiveFirstAccount(
        [candidate(ACCOUNT_A, "cooldown"), candidate(ACCOUNT_B), candidate(ACCOUNT_C)],
        ACCOUNT_A,
      ),
    ).toMatchObject({
      kind: "selected",
      accountId: ACCOUNT_B,
      strategy: "active-first",
      reason: "active-account-unavailable-fallback",
    });
  });

  it("fails closed when every candidate is unavailable", () => {
    expect(selectActiveFirstAccount([candidate(ACCOUNT_A, "cooldown")])).toEqual({
      kind: "unavailable",
      strategy: "active-first",
      reason: "pool-exhausted",
      skipped: [{ accountId: ACCOUNT_A, reason: "cooldown-active" }],
    });
  });

  it("rejects duplicate or unbounded snapshots", () => {
    expect(() => selectRoundRobinAccount([candidate(ACCOUNT_A), candidate(ACCOUNT_A)])).toThrow(
      TypeError,
    );
    expect(() =>
      selectRoundRobinAccount(
        Array.from({ length: 1_025 }, (_, index) =>
          candidate(
            accountId(`00000000-0000-4000-8000-${(200 + index).toString(16).padStart(12, "0")}`),
          ),
        ),
      ),
    ).toThrow(RangeError);
  });
});
