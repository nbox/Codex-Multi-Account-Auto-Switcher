import { describe, expect, it } from "vitest";

import {
  accountAvailabilityStates,
  accountId,
  addReplayBarrier,
  areAbsoluteQuotasComparable,
  canTransitionAccountAvailability,
  canTransitionRequestLifecycle,
  isAutomaticReplayEligible,
  normalizeAccountEmail,
  requestId,
  requestLifecycleStates,
  runtimeSessionId,
  transitionAccountAvailability,
  transitionRequestLifecycle,
  validateQuotaWindow,
  type AbsoluteQuota,
  type ManagedAccount,
  type QuotaWindow,
} from "../index.js";

const ACCOUNT_ID = "018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e31";
const REQUEST_ID = "018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e32";
const SESSION_ID = "018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e33";

describe("stable domain identifiers", () => {
  it("accepts canonical UUID values and keeps ID types separated", () => {
    expect(accountId(ACCOUNT_ID)).toBe(ACCOUNT_ID);
    expect(requestId(REQUEST_ID)).toBe(REQUEST_ID);
    expect(runtimeSessionId(SESSION_ID)).toBe(SESSION_ID);
  });

  it.each(["", "account-1", ACCOUNT_ID.toUpperCase(), "00000000-0000-0000-0000-000000000000"])(
    "rejects non-canonical or unversioned ID %s",
    (value) => {
      expect(() => accountId(value)).toThrow("canonical UUID");
    },
  );
});

describe("account domain", () => {
  it("normalizes account identity case-insensitively without carrying credential fields", () => {
    const account: ManagedAccount = {
      id: accountId(ACCOUNT_ID),
      email: " Alice@Example.COM ",
      normalizedEmail: normalizeAccountEmail(" Alice@Example.COM "),
      status: "unknown",
      enabled: true,
      manuallyPinned: false,
      routingPriority: 3,
      createdAt: "2026-07-21T00:00:00.000Z",
      updatedAt: "2026-07-21T00:00:00.000Z",
    };

    expect(account.normalizedEmail).toBe("alice@example.com");
    expect(Object.keys(account)).not.toEqual(
      expect.arrayContaining(["accessToken", "refreshToken", "idToken"]),
    );
  });

  it("defines and evaluates every availability state", () => {
    expect(accountAvailabilityStates).toHaveLength(8);
    for (const from of accountAvailabilityStates) {
      for (const to of accountAvailabilityStates) {
        const allowed = canTransitionAccountAvailability(from, to);
        if (allowed) {
          expect(transitionAccountAvailability(from, to)).toBe(to);
        } else {
          expect(() => transitionAccountAvailability(from, to)).toThrow(
            "account-availability cannot transition",
          );
        }
      }
    }
  });

  it("requires explicit re-enable before a disabled account can become ready", () => {
    expect(canTransitionAccountAvailability("disabled", "ready")).toBe(false);
    expect(transitionAccountAvailability("disabled", "unknown")).toBe("unknown");
  });
});

describe("quota domain", () => {
  const absoluteQuota: AbsoluteQuota = {
    remaining: 12,
    capacity: 100,
    unit: "requests",
    comparabilityKey: "codex:weekly:requests",
  };
  const baseWindow: QuotaWindow = {
    kind: "weekly",
    absolute: absoluteQuota,
    observedAt: "2026-07-21T00:00:00.000Z",
    source: "upstream",
    confidence: "exact",
  };

  it("rejects invalid numeric quota data without deriving missing absolute values", () => {
    expect(
      validateQuotaWindow({
        ...baseWindow,
        usedPercent: Number.NaN,
        absolute: { ...absoluteQuota, remaining: -1 },
      }),
    ).toEqual([
      "usedPercent must be finite and between 0 and 100",
      "absolute.remaining must be finite and non-negative",
    ]);
  });

  it("compares absolute quota only with matching units, keys, and known confidence", () => {
    expect(areAbsoluteQuotasComparable(baseWindow, { ...baseWindow })).toBe(true);
    expect(
      areAbsoluteQuotasComparable(baseWindow, {
        ...baseWindow,
        confidence: "unknown",
      }),
    ).toBe(false);
    expect(
      areAbsoluteQuotasComparable(baseWindow, {
        ...baseWindow,
        absolute: { ...absoluteQuota, unit: "tokens" },
      }),
    ).toBe(false);
  });
});

describe("request lifecycle and replay barrier", () => {
  it("defines and evaluates every request lifecycle state", () => {
    expect(requestLifecycleStates).toHaveLength(8);
    for (const from of requestLifecycleStates) {
      for (const to of requestLifecycleStates) {
        const allowed = canTransitionRequestLifecycle(from, to);
        if (allowed) {
          expect(transitionRequestLifecycle(from, to)).toBe(to);
        } else {
          expect(() => transitionRequestLifecycle(from, to)).toThrow(
            "request-lifecycle cannot transition",
          );
        }
      }
    }
  });

  it("allows retry selection only before visible output", () => {
    expect(transitionRequestLifecycle("upstream-pending", "selecting")).toBe("selecting");
    expect(canTransitionRequestLifecycle("streaming-visible", "selecting")).toBe(false);
  });

  it("advances barriers monotonically and makes replay permanently ineligible", () => {
    const visible = addReplayBarrier([], "visible-output");
    const withTool = addReplayBarrier(visible, "tool-observed");
    const duplicate = addReplayBarrier(withTool, "visible-output");

    expect(visible).toEqual(["visible-output"]);
    expect(withTool).toEqual(["visible-output", "tool-observed"]);
    expect(duplicate).toBe(withTool);
    expect(isAutomaticReplayEligible("upstream-pending", [])).toBe(true);
    expect(isAutomaticReplayEligible("upstream-pending", visible)).toBe(false);
    expect(isAutomaticReplayEligible("interrupted", [])).toBe(false);
  });
});
