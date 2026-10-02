import { describe, expect, it, vi } from "vitest";

import { accountId } from "@codex-switcher/core";

import type { AccountSelectionPort, SelectedAccount } from "../upstream/account-aware-responses.js";
import { SessionAffinityStore } from "./affinity.js";
import {
  SessionAffinitySelector,
  type EligibleSessionAccountPort,
} from "./session-affinity-selector.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000091");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000092");

function selected(accountIdValue: typeof ACCOUNT_A): SelectedAccount {
  return { accountId: accountIdValue, providerAccountId: `provider-${accountIdValue}` };
}

function input(sessionKey = "session-a", signal = new AbortController().signal) {
  return { requestId: "request-a", model: "gpt-5.6-sol", sessionKey, signal };
}

function setup(now = 1_000): {
  store: SessionAffinityStore;
  selector: SessionAffinitySelector;
  fallback: ReturnType<typeof vi.fn<AccountSelectionPort["select"]>>;
  resolveEligible: ReturnType<typeof vi.fn<EligibleSessionAccountPort["resolveEligible"]>>;
} {
  const store = new SessionAffinityStore({ ttlMs: 10_000, now: () => now });
  const fallback = vi.fn<AccountSelectionPort["select"]>().mockResolvedValue(selected(ACCOUNT_B));
  const resolveEligible = vi
    .fn<EligibleSessionAccountPort["resolveEligible"]>()
    .mockResolvedValue(selected(ACCOUNT_B));
  return {
    store,
    fallback,
    resolveEligible,
    selector: new SessionAffinitySelector({
      store,
      fallback: { select: fallback },
      eligibleAccounts: { resolveEligible },
    }),
  };
}

function feedbackFixture(hook?: AccountSelectionPort["recordModelUnsupported"]) {
  const store = new SessionAffinityStore();
  store.remember("session-a", ACCOUNT_A);
  const selector: AccountSelectionPort = new SessionAffinitySelector({
    store,
    fallback: {
      select: () => Promise.resolve(null),
      ...(hook === undefined ? {} : { recordModelUnsupported: hook }),
    },
    eligibleAccounts: { resolveEligible: () => Promise.resolve(null) },
  });
  const feedback = { accountId: ACCOUNT_A, model: "gpt-fixture", providerCode: "model_not_found" };
  return { store, selector, feedback };
}

describe("SessionAffinitySelector", () => {
  it("forwards the exact unsupported-model input without mutating session affinity", () => {
    const hook = vi.fn<NonNullable<AccountSelectionPort["recordModelUnsupported"]>>();
    const state = feedbackFixture(hook);
    expect(state.selector.recordModelUnsupported?.(state.feedback)).toBeUndefined();
    expect(hook).toHaveBeenCalledExactlyOnceWith(state.feedback);
    expect(hook.mock.calls[0]?.[0]).toBe(state.feedback);
    expect(state.store.getPreferredAccountId("session-a")).toBe(ACCOUNT_A);
  });

  it("preserves the pending feedback Promise and its completion", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = feedbackFixture(() => pending);
    const forwarded = state.selector.recordModelUnsupported?.(state.feedback);
    expect(forwarded).toBe(pending);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(state.store.getPreferredAccountId("session-a")).toBe(ACCOUNT_A);
    release();
    await forwarded;
    expect(settled).toBe(true);
  });

  it("preserves a rejected feedback Promise for the handler's error boundary", async () => {
    const fault = new Error("synthetic capability persistence failure");
    const pending = Promise.reject(fault);
    // Keep the synthetic rejected Promise observed even on the failing baseline.
    void pending.catch(() => undefined);
    const state = feedbackFixture(() => pending);
    const forwarded = state.selector.recordModelUnsupported?.(state.feedback);
    expect(forwarded).toBe(pending);
    await expect(forwarded).rejects.toBe(fault);
    expect(state.store.getPreferredAccountId("session-a")).toBe(ACCOUNT_A);
  });

  it("preserves synchronous feedback errors without changing affinity", () => {
    const fault = new Error("synthetic synchronous capability failure");
    const state = feedbackFixture(() => {
      throw fault;
    });
    expect(() => state.selector.recordModelUnsupported?.(state.feedback)).toThrow(fault);
    expect(state.store.getPreferredAccountId("session-a")).toBe(ACCOUNT_A);
  });

  it("allows a fallback without the optional unsupported-model hook", () => {
    const state = feedbackFixture();
    expect(state.selector.recordModelUnsupported?.(state.feedback)).toBeUndefined();
    expect(state.store.getPreferredAccountId("session-a")).toBe(ACCOUNT_A);
  });

  it("uses the fallback before acceptance, then keeps the accepted healthy account", async () => {
    const state = setup();
    expect(await state.selector.select(input())).toEqual(selected(ACCOUNT_B));
    expect(state.fallback).toHaveBeenCalledTimes(1);

    await state.selector.recordAccepted({
      requestId: "request-a",
      accountId: ACCOUNT_B,
      sessionKey: "session-a",
      responseStatus: 200,
    });
    const stickyInput = input();
    expect(await state.selector.select(stickyInput)).toEqual(selected(ACCOUNT_B));
    expect(state.resolveEligible).toHaveBeenCalledWith(ACCOUNT_B, stickyInput);
    expect(state.fallback).toHaveBeenCalledTimes(1);
  });

  it("drops an ineligible or mismatched preference before automatic fallback", async () => {
    const state = setup();
    state.store.remember("session-a", ACCOUNT_A);
    state.resolveEligible.mockResolvedValueOnce(null);
    expect(await state.selector.select(input())).toEqual(selected(ACCOUNT_B));
    expect(state.store.getPreferredAccountId("session-a")).toBeNull();

    state.store.remember("session-a", ACCOUNT_A);
    state.resolveEligible.mockResolvedValueOnce(selected(ACCOUNT_B));
    expect(await state.selector.select(input())).toEqual(selected(ACCOUNT_B));
    expect(state.store.getPreferredAccountId("session-a")).toBeNull();
  });

  it("does not bind non-success responses or requests without a usable session key", async () => {
    const state = setup();
    await state.selector.recordAccepted({
      requestId: "request-a",
      accountId: ACCOUNT_A,
      sessionKey: "session-a",
      responseStatus: 429,
    });
    await state.selector.recordAccepted({
      requestId: "request-b",
      accountId: ACCOUNT_B,
      responseStatus: 200,
    });
    expect(state.store.size).toBe(0);
  });

  it("gives a one-run account precedence without persisting it as session affinity", async () => {
    const state = setup();
    state.store.remember("session-a", ACCOUNT_A);
    const pinnedInput = { ...input(), oneRunAccountId: ACCOUNT_B };

    await expect(state.selector.select(pinnedInput)).resolves.toEqual(selected(ACCOUNT_B));
    expect(state.resolveEligible).not.toHaveBeenCalled();
    expect(state.fallback).toHaveBeenCalledWith(pinnedInput);

    await state.selector.recordAccepted({
      requestId: "request-a",
      accountId: ACCOUNT_B,
      sessionKey: "session-a",
      oneRunAccountId: ACCOUNT_B,
      responseStatus: 200,
    });
    expect(state.store.getPreferredAccountId("session-a")).toBe(ACCOUNT_A);
  });

  it("does not call fallback after cancellation", async () => {
    const state = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(state.selector.select(input("session-a", controller.signal))).resolves.toBeNull();
    expect(state.fallback).not.toHaveBeenCalled();
  });

  it("drops an excluded sticky owner before bounded failover selection", async () => {
    const state = setup();
    state.store.remember("session-a", ACCOUNT_A);
    const failoverInput = { ...input(), excludeAccountIds: [ACCOUNT_A] };

    await expect(state.selector.select(failoverInput)).resolves.toEqual(selected(ACCOUNT_B));
    expect(state.resolveEligible).not.toHaveBeenCalled();
    expect(state.fallback).toHaveBeenCalledWith(failoverInput);
    expect(state.store.getPreferredAccountId("session-a")).toBeNull();
  });

  it("forwards circuit feedback without mutating affinity directly", () => {
    const store = new SessionAffinityStore();
    store.remember("session-a", ACCOUNT_A);
    const recordFailure = vi.fn();
    const selector = new SessionAffinitySelector({
      store,
      fallback: { select: vi.fn().mockResolvedValue(null), recordFailure },
      eligibleAccounts: { resolveEligible: vi.fn().mockResolvedValue(null) },
    });

    selector.recordFailure({
      requestId: "request-a",
      accountId: ACCOUNT_A,
      reason: "rate-limit",
      cooldownMs: 2_000,
    });

    expect(recordFailure).toHaveBeenCalledOnce();
    expect(store.getPreferredAccountId("session-a")).toBe(ACCOUNT_A);
  });

  it("forwards typed quota feedback without mutating affinity directly", async () => {
    const store = new SessionAffinityStore();
    store.remember("session-a", ACCOUNT_A);
    const recordQuotaFailure = vi.fn().mockResolvedValue(undefined);
    const selector = new SessionAffinitySelector({
      store,
      fallback: { select: vi.fn().mockResolvedValue(null), recordQuotaFailure },
      eligibleAccounts: { resolveEligible: vi.fn().mockResolvedValue(null) },
    });

    await selector.recordQuotaFailure({
      requestId: "request-a",
      accountId: ACCOUNT_A,
      model: "gpt-5.6-sol",
      kind: "quota-exhausted",
    });

    expect(recordQuotaFailure).toHaveBeenCalledOnce();
    expect(store.getPreferredAccountId("session-a")).toBe(ACCOUNT_A);
  });
});
