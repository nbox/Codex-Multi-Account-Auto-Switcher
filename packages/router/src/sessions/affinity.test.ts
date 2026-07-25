import { describe, expect, it, vi } from "vitest";

import { accountId } from "@codex-switcher/core";

import { SessionAffinityStore } from "./affinity.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000061");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000062");

describe("SessionAffinityStore", () => {
  it("returns the remembered stable account while the entry is fresh", () => {
    const store = new SessionAffinityStore({ ttlMs: 10_000 });
    expect(store.remember("session-a", ACCOUNT_A, { now: 1_000 })).toBe(true);
    expect(store.getPreferredAccountId("session-a", { now: 5_000 })).toBe(ACCOUNT_A);
  });

  it("expires entries at the TTL boundary and prunes them", () => {
    const store = new SessionAffinityStore({ ttlMs: 1_000 });
    store.remember("session-a", ACCOUNT_A, { now: 1_000 });
    expect(store.getPreferredAccountId("session-a", { now: 2_000 })).toBeNull();
    expect(store.size).toBe(0);
  });

  it("evicts the least recently updated entry at the capacity bound", () => {
    const store = new SessionAffinityStore({ ttlMs: 60_000, maxEntries: 2 });
    store.remember("s1", ACCOUNT_A, { now: 1_000 });
    store.remember("s2", ACCOUNT_B, { now: 2_000 });
    store.remember("s3", ACCOUNT_A, { now: 3_000 });

    expect(store.getPreferredAccountId("s1", { now: 3_100 })).toBeNull();
    expect(store.getPreferredAccountId("s2", { now: 3_100 })).toBe(ACCOUNT_B);
    expect(store.getPreferredAccountId("s3", { now: 3_100 })).toBe(ACCOUNT_A);
  });

  it("does not create an entry for blank or oversized keys", () => {
    const store = new SessionAffinityStore({ ttlMs: 10_000 });
    expect(store.remember("  ", ACCOUNT_A, { now: 1_000 })).toBe(false);
    expect(store.remember("x".repeat(257), ACCOUNT_A, { now: 1_000 })).toBe(false);
    expect(store.size).toBe(0);
  });

  it("drops a sticky preference when the account is no longer eligible", () => {
    const store = new SessionAffinityStore({ ttlMs: 10_000 });
    store.remember("session-a", ACCOUNT_A, { now: 1_000 });
    expect(
      store.getPreferredAccountId("session-a", {
        now: 2_000,
        isAccountEligible: () => false,
      }),
    ).toBeNull();
    expect(store.size).toBe(0);
  });

  it("preserves and refreshes a response ID only for its live owning account", () => {
    const store = new SessionAffinityStore({ ttlMs: 10_000 });
    store.remember("session-a", ACCOUNT_A, { now: 1_000 });
    expect(store.updateLastResponseId("session-a", ACCOUNT_A, "resp_123", { now: 2_000 })).toBe(
      true,
    );
    expect(store.getLastResponseId("session-a", 2_500)).toBe("resp_123");
    expect(store.getResponseAnchor("session-a", 2_500)).toEqual({
      accountId: ACCOUNT_A,
      responseId: "resp_123",
    });
    expect(store.updateLastResponseId("session-a", ACCOUNT_B, "resp_wrong", { now: 2_600 })).toBe(
      false,
    );
    expect(store.remember("session-a", ACCOUNT_B, { now: 3_000 })).toBe(true);
    expect(store.getLastResponseId("session-a", 3_500)).toBeNull();
    expect(store.getResponseAnchor("session-a", 3_500)).toBeNull();
    expect(store.updateLastResponseId("missing", ACCOUNT_A, "resp_missing", { now: 1_000 })).toBe(
      false,
    );
  });

  it("rejects stale overlapping writes using monotonic versions", () => {
    const store = new SessionAffinityStore({ ttlMs: 10_000 });
    store.remember("session-a", ACCOUNT_A, { now: 1_000, writeVersion: 1 });
    store.updateLastResponseId("session-a", ACCOUNT_A, "resp_first", {
      now: 2_000,
      writeVersion: 1,
    });
    store.remember("session-a", ACCOUNT_B, { now: 3_000, writeVersion: 2 });
    store.updateLastResponseId("session-a", ACCOUNT_B, "resp_second", {
      now: 4_000,
      writeVersion: 2,
    });
    expect(store.remember("session-a", ACCOUNT_A, { now: 5_000, writeVersion: 1 })).toBe(false);
    expect(
      store.updateLastResponseId("session-a", ACCOUNT_B, "resp_stale", {
        now: 5_000,
        writeVersion: 1,
      }),
    ).toBe(false);
    expect(store.getPreferredAccountId("session-a", { now: 5_500 })).toBe(ACCOUNT_B);
    expect(store.getLastResponseId("session-a", 5_500)).toBe("resp_second");
  });

  it("generates distinct versions for same-time writes and clears by session/account", () => {
    vi.useFakeTimers();
    try {
      const store = new SessionAffinityStore({ ttlMs: 10_000, maxEntries: 4 });
      store.remember("session-a", ACCOUNT_A, { now: 1_000 });
      store.remember("session-b", ACCOUNT_A, { now: 1_000 });
      expect(store.forgetAccount(ACCOUNT_A)).toBe(2);
      expect(store.forgetSession("session-b")).toBe(false);
      expect(store.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("validates clock, limits, response IDs and supports explicit pruning", () => {
    expect(() => new SessionAffinityStore({ ttlMs: 999 })).toThrow(RangeError);
    expect(() => new SessionAffinityStore({ maxEntries: 0 })).toThrow(RangeError);
    expect(() => new SessionAffinityStore({ now: () => Number.NaN })).toThrow(RangeError);
    const store = new SessionAffinityStore({ ttlMs: 1_000 });
    store.remember("session-a", ACCOUNT_A, { now: 1_000 });
    expect(
      store.updateLastResponseId("session-a", ACCOUNT_A, "x".repeat(513), { now: 1_100 }),
    ).toBe(false);
    expect(store.prune(2_000)).toBe(1);
  });
});
