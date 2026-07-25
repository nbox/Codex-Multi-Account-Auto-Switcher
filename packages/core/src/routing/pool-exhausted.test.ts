import { describe, expect, it } from "vitest";

import { accountId } from "../domain/ids.js";
import { createPoolExhaustedResult, PoolExhaustedError } from "./pool-exhausted.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000141");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000142");
const NOW = new Date("2026-07-22T00:00:00.000Z");

describe("pool exhaustion result", () => {
  it("returns typed skip reasons and the earliest future reset hint", () => {
    const result = createPoolExhaustedResult({
      now: NOW,
      skipped: [
        { accountId: ACCOUNT_A, reason: "cooldown-active" },
        { accountId: ACCOUNT_B, reason: "quota-exhausted" },
      ],
      resetHints: [
        { accountId: ACCOUNT_A, reason: "cooldown", resetAt: "2026-07-22T00:05:00.000Z" },
        { accountId: ACCOUNT_B, reason: "quota-reset", resetAt: "2026-07-22T00:02:00.000Z" },
      ],
    });
    expect(result).toEqual({
      kind: "pool-exhausted",
      code: "no-eligible-account",
      skipped: [
        { accountId: ACCOUNT_A, reason: "cooldown-active" },
        { accountId: ACCOUNT_B, reason: "quota-exhausted" },
      ],
      nextResetAt: "2026-07-22T00:02:00.000Z",
      nextResetInMs: 120_000,
    });
    expect(JSON.stringify(result)).not.toContain("token");
  });

  it("omits past hints and supports a safe no-reset response", () => {
    expect(
      createPoolExhaustedResult({
        now: NOW,
        skipped: [{ accountId: ACCOUNT_A, reason: "availability-unknown" }],
        resetHints: [
          { accountId: ACCOUNT_A, reason: "refresh", resetAt: "2026-07-21T23:59:00.000Z" },
        ],
      }),
    ).toMatchObject({ nextResetAt: null, nextResetInMs: null });
  });

  it("rejects duplicate/unbounded or malformed public fields", () => {
    expect(() =>
      createPoolExhaustedResult({
        now: NOW,
        skipped: [
          { accountId: ACCOUNT_A, reason: "x" },
          { accountId: ACCOUNT_A, reason: "y" },
        ],
      }),
    ).toThrow(TypeError);
    expect(() =>
      createPoolExhaustedResult({
        now: NOW,
        skipped: [{ accountId: ACCOUNT_A, reason: "x".repeat(97) }],
        resetHints: [{ accountId: ACCOUNT_A, reason: "refresh", resetAt: "invalid" }],
      }),
    ).toThrow(TypeError);
    expect(() =>
      createPoolExhaustedResult({
        now: NOW,
        skipped: [],
        resetHints: Array.from({ length: 1_025 }, () => ({
          accountId: ACCOUNT_A,
          reason: "refresh" as const,
          resetAt: "2026-07-22T00:01:00.000Z",
        })),
      }),
    ).toThrow(RangeError);
  });

  it("exposes the result without secrets through a typed error", () => {
    const result = createPoolExhaustedResult({ now: NOW, skipped: [] });
    const error = new PoolExhaustedError(result);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("NO_ELIGIBLE_ACCOUNT");
    expect(error.result).toEqual(result);
  });
});
