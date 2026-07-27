import { describe, expect, it } from "vitest";

import { effectiveQuotaRemainingPercent } from "./effective-remaining.js";

describe("effectiveQuotaRemainingPercent", () => {
  it("uses the most restrictive known quota window", () => {
    expect(
      effectiveQuotaRemainingPercent([
        { remainingPercent: 92 },
        { remainingPercent: null },
        { remainingPercent: 37.5 },
      ]),
    ).toBe(37.5);
  });

  it("does not present unknown or invalid values as capacity", () => {
    expect(
      effectiveQuotaRemainingPercent([
        { remainingPercent: undefined },
        { remainingPercent: Number.NaN },
        { remainingPercent: 101 },
      ]),
    ).toBeNull();
  });
});
