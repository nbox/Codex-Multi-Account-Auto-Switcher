import { accountId, type Clock } from "@codex-switcher/core";
import type { CodexAccountInsights } from "@codex-switcher/codex-integration";
import { describe, expect, it, vi } from "vitest";

import { AccountInsightsCoordinator } from "./account-insights-coordinator.js";

const ACCOUNT_A = accountId("11111111-1111-4111-8111-111111111111");
const ACCOUNT_B = accountId("22222222-2222-4222-8222-222222222222");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("AccountInsightsCoordinator", () => {
  it("coalesces reads and reuses each account snapshot for five minutes", async () => {
    let now = new Date("2026-09-04T10:00:00.000Z");
    const clock: Clock = { now: () => now };
    const pending = deferred<CodexAccountInsights>();
    const get = vi.fn(() => pending.promise);
    const coordinator = new AccountInsightsCoordinator({ get }, clock);

    const first = coordinator.get(ACCOUNT_A);
    const second = coordinator.get(ACCOUNT_A);
    expect(get).toHaveBeenCalledOnce();
    pending.resolve({ profile: { lifetimeTokens: 100 } });
    await expect(Promise.all([first, second])).resolves.toEqual([
      {
        accountId: ACCOUNT_A,
        fetchedAt: "2026-09-04T10:00:00.000Z",
        profile: { lifetimeTokens: 100 },
      },
      {
        accountId: ACCOUNT_A,
        fetchedAt: "2026-09-04T10:00:00.000Z",
        profile: { lifetimeTokens: 100 },
      },
    ]);

    now = new Date("2026-09-04T10:04:59.999Z");
    await coordinator.get(ACCOUNT_A);
    expect(get).toHaveBeenCalledOnce();
  });

  it("supports bypass, expiry, independent accounts and rejected-request cleanup", async () => {
    let now = new Date("2026-09-04T10:00:00.000Z");
    const clock: Clock = { now: () => now };
    const get = vi
      .fn<(id: typeof ACCOUNT_A) => Promise<CodexAccountInsights>>()
      .mockResolvedValueOnce({ profile: { lifetimeTokens: 100 } })
      .mockResolvedValueOnce({ profile: { lifetimeTokens: 200 } })
      .mockResolvedValueOnce({ profile: { lifetimeTokens: 300 } })
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce({ profile: { lifetimeTokens: 400 } });
    const coordinator = new AccountInsightsCoordinator({ get }, clock);

    await expect(coordinator.get(ACCOUNT_A)).resolves.toMatchObject({
      profile: { lifetimeTokens: 100 },
    });
    await expect(coordinator.get(ACCOUNT_A, { bypassCache: true })).resolves.toMatchObject({
      profile: { lifetimeTokens: 200 },
    });
    await expect(coordinator.get(ACCOUNT_B)).resolves.toMatchObject({
      accountId: ACCOUNT_B,
      profile: { lifetimeTokens: 300 },
    });
    now = new Date("2026-09-04T10:05:00.000Z");
    await expect(coordinator.get(ACCOUNT_A)).rejects.toThrow("temporary");
    await expect(coordinator.get(ACCOUNT_A)).resolves.toMatchObject({
      profile: { lifetimeTokens: 400 },
    });
    expect(get).toHaveBeenCalledTimes(5);
  });

  it("invalidates cached and in-flight generations", async () => {
    const clock: Clock = { now: () => new Date("2026-09-04T10:00:00.000Z") };
    const stale = deferred<CodexAccountInsights>();
    const get = vi
      .fn<(id: typeof ACCOUNT_A) => Promise<CodexAccountInsights>>()
      .mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce({ profile: { lifetimeTokens: 200 } });
    const coordinator = new AccountInsightsCoordinator({ get }, clock);

    const first = coordinator.get(ACCOUNT_A);
    coordinator.invalidate(ACCOUNT_A);
    const second = coordinator.get(ACCOUNT_A);
    stale.resolve({ profile: { lifetimeTokens: 100 } });

    await expect(first).resolves.toMatchObject({ profile: { lifetimeTokens: 100 } });
    await expect(second).resolves.toMatchObject({ profile: { lifetimeTokens: 200 } });
    await expect(coordinator.get(ACCOUNT_A)).resolves.toMatchObject({
      profile: { lifetimeTokens: 200 },
    });
    expect(get).toHaveBeenCalledTimes(2);
  });
});
