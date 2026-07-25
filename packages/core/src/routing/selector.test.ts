import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import { selectManualAccount, type ManualSelectionCandidate } from "./selector.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000051");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000052");

function candidate(
  id: ManualSelectionCandidate["id"],
  overrides: Partial<ManualSelectionCandidate> = {},
): ManualSelectionCandidate {
  return { id, enabled: true, status: "ready", ...overrides };
}

describe("selectManualAccount", () => {
  it("leaves selection to the automatic policy when no manual pin exists", () => {
    expect(selectManualAccount([candidate(ACCOUNT_A)], {})).toEqual({ kind: "automatic" });
  });

  it("selects the exact healthy global pin", () => {
    expect(
      selectManualAccount([candidate(ACCOUNT_A), candidate(ACCOUNT_B)], {
        global: { accountId: ACCOUNT_B },
      }),
    ).toEqual({
      kind: "selected",
      accountId: ACCOUNT_B,
      scope: "global",
      reason: "manual-pin",
    });
  });

  it("allows a usable account while its background refresh is in progress", () => {
    expect(
      selectManualAccount([candidate(ACCOUNT_A, { status: "refreshing" })], {
        global: { accountId: ACCOUNT_A },
      }),
    ).toMatchObject({ kind: "selected", accountId: ACCOUNT_A });
  });

  it("gives a one-run pin precedence over the global pin", () => {
    expect(
      selectManualAccount([candidate(ACCOUNT_A), candidate(ACCOUNT_B)], {
        global: { accountId: ACCOUNT_A },
        oneRun: { accountId: ACCOUNT_B },
      }),
    ).toEqual({
      kind: "selected",
      accountId: ACCOUNT_B,
      scope: "one-run",
      reason: "manual-pin",
    });
  });

  it("fails hard on an unavailable one-run pin instead of using the healthy global pin", () => {
    expect(
      selectManualAccount([candidate(ACCOUNT_A), candidate(ACCOUNT_B, { status: "cooldown" })], {
        global: { accountId: ACCOUNT_A },
        oneRun: { accountId: ACCOUNT_B },
      }),
    ).toEqual({
      kind: "unavailable",
      accountId: ACCOUNT_B,
      scope: "one-run",
      reason: "cooldown-active",
      fallbackAllowed: false,
    });
  });

  it("reports explicit unavailability reasons without selecting another account", () => {
    const scenarios = [
      [candidate(ACCOUNT_A, { enabled: false, status: "ready" }), "account-disabled"],
      [candidate(ACCOUNT_A, { status: "unknown" }), "availability-unknown"],
      [candidate(ACCOUNT_A, { status: "quota-exhausted" }), "quota-exhausted"],
      [candidate(ACCOUNT_A, { status: "reauth-required" }), "reauth-required"],
      [candidate(ACCOUNT_A, { status: "error" }), "account-error"],
    ] as const;

    for (const [account, reason] of scenarios) {
      expect(
        selectManualAccount([account, candidate(ACCOUNT_B)], {
          global: { accountId: ACCOUNT_A },
        }),
      ).toMatchObject({ kind: "unavailable", accountId: ACCOUNT_A, reason });
    }
  });

  it("keeps explicit fallback permission visible but does not perform fallback", () => {
    expect(
      selectManualAccount([candidate(ACCOUNT_B)], {
        global: { accountId: ACCOUNT_A, fallbackAllowed: true },
      }),
    ).toEqual({
      kind: "unavailable",
      accountId: ACCOUNT_A,
      scope: "global",
      reason: "account-not-found",
      fallbackAllowed: true,
    });
  });

  it("rejects ambiguous or unbounded snapshots", () => {
    expect(() =>
      selectManualAccount([candidate(ACCOUNT_A), candidate(ACCOUNT_A)], {
        global: { accountId: ACCOUNT_A },
      }),
    ).toThrow(TypeError);

    const tooMany = Array.from({ length: 1_025 }, () => candidate(ACCOUNT_A));
    expect(() => selectManualAccount(tooMany, {})).toThrow(RangeError);
  });
});
