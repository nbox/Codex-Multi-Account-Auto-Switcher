import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import {
  buildStreamFailoverCandidateOrder,
  capStreamFailoverMax,
  computeOutboundRequestAttemptBudget,
} from "./attempt-budget.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000101");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000102");
const ACCOUNT_C = accountId("00000000-0000-4000-8000-000000000103");

describe("request attempt budget", () => {
  it("caps stream failover and the total request budget", () => {
    expect(capStreamFailoverMax(10)).toBe(1);
    expect(capStreamFailoverMax(-1)).toBe(0);
    expect(capStreamFailoverMax(Number.NaN)).toBe(0);
    expect(
      computeOutboundRequestAttemptBudget({
        accountCount: 100,
        maxSameAccountRetries: 100,
        emptyResponseMaxRetries: 100,
        streamFailoverMax: 100,
      }),
    ).toBe(6);
  });

  it("returns a positive finite budget for malformed or empty inputs", () => {
    expect(
      computeOutboundRequestAttemptBudget({
        accountCount: 0,
        maxSameAccountRetries: Number.NaN,
        emptyResponseMaxRetries: -1,
        streamFailoverMax: Number.POSITIVE_INFINITY,
      }),
    ).toBe(1);
  });

  it("orders one distinct alternate after the primary stable ID", () => {
    expect(
      buildStreamFailoverCandidateOrder(ACCOUNT_A, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_B, ACCOUNT_C]),
    ).toEqual([ACCOUNT_A, ACCOUNT_B]);
  });
});
