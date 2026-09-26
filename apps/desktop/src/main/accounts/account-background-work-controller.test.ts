import { RefreshCoordinatorError } from "@codex-switcher/auth";
import { accountId } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import { AccountBackgroundWorkController } from "./account-runtime.js";

const ID = accountId("00000000-0000-4000-8000-000000000741");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((finish, fail) => {
    resolve = finish;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup(barrier: Promise<() => void>) {
  const accounts = {
    list: vi.fn().mockResolvedValue([{ entity: { id: ID } }]),
  };
  const authorization = { cancelAll: vi.fn() };
  const refresh = {
    acquireTransitionBarrier: vi.fn(() => barrier),
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
    dispose: vi.fn().mockResolvedValue(undefined),
  };
  const quotaRefresh = {
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
    dispose: vi.fn().mockResolvedValue(undefined),
    activeCount: 0,
    pendingCount: 0,
  };
  const controller = new AccountBackgroundWorkController(
    accounts as unknown as ConstructorParameters<typeof AccountBackgroundWorkController>[0],
    authorization as unknown as ConstructorParameters<typeof AccountBackgroundWorkController>[1],
    refresh as unknown as ConstructorParameters<typeof AccountBackgroundWorkController>[2],
    quotaRefresh as unknown as ConstructorParameters<typeof AccountBackgroundWorkController>[3],
  );
  return { controller, accounts, authorization, refresh, quotaRefresh };
}

describe("AccountBackgroundWorkController", () => {
  it("freezes admissions before pausing and holds the barrier until resume", async () => {
    const pendingBarrier = deferred<() => void>();
    const release = vi.fn();
    const state = setup(pendingBarrier.promise);
    state.controller.resume();

    const paused = state.controller.pause();
    expect(state.refresh.acquireTransitionBarrier).toHaveBeenCalledOnce();
    expect(state.refresh.stop).toHaveBeenCalledOnce();
    expect(state.quotaRefresh.stop).toHaveBeenCalledOnce();
    expect(state.refresh.cancel).not.toHaveBeenCalled();
    expect(state.accounts.list).not.toHaveBeenCalled();
    pendingBarrier.resolve(release);
    await paused;
    expect(state.quotaRefresh.cancel).toHaveBeenCalledWith(ID);
    expect(release).not.toHaveBeenCalled();

    state.controller.resumeQuota();
    expect(release).toHaveBeenCalledOnce();
    expect(state.refresh.start).toHaveBeenCalledOnce();
    expect(state.quotaRefresh.start).toHaveBeenCalledTimes(2);
    await state.controller.dispose();
  });

  it("restores the previous scheduler mode when draining times out", async () => {
    const pendingBarrier = deferred<() => void>();
    const state = setup(pendingBarrier.promise);
    state.controller.resume();
    const paused = state.controller.pause();
    pendingBarrier.reject(
      new RefreshCoordinatorError("TRANSITION_DRAIN_TIMEOUT", "refresh did not settle"),
    );

    await expect(paused).rejects.toThrow("Account background work did not stop in time");
    expect(state.refresh.start).toHaveBeenCalledTimes(2);
    expect(state.quotaRefresh.start).toHaveBeenCalledTimes(2);
    expect(state.refresh.cancel).not.toHaveBeenCalled();
    await state.controller.dispose();
  });

  it("single-flights concurrent pauses and releases the held barrier on dispose", async () => {
    const pendingBarrier = deferred<() => void>();
    const release = vi.fn();
    const state = setup(pendingBarrier.promise);
    state.controller.resume();

    const first = state.controller.pause();
    const second = state.controller.pause();
    expect(second).toBe(first);
    expect(state.refresh.acquireTransitionBarrier).toHaveBeenCalledOnce();
    pendingBarrier.resolve(release);
    await first;
    await state.controller.dispose();
    expect(release).toHaveBeenCalledOnce();
  });

  it("keeps a shared pause until every native mutation has resumed", async () => {
    const release = vi.fn();
    const state = setup(Promise.resolve(release));
    state.controller.resume();

    await Promise.all([state.controller.pause(), state.controller.pause()]);
    expect(state.refresh.acquireTransitionBarrier).toHaveBeenCalledOnce();
    state.controller.resumeQuota();
    expect(release).not.toHaveBeenCalled();
    expect(state.quotaRefresh.start).toHaveBeenCalledTimes(1);

    state.controller.resumeQuota();
    expect(release).toHaveBeenCalledOnce();
    expect(state.quotaRefresh.start).toHaveBeenCalledTimes(2);
    await state.controller.dispose();
  });

  it("keeps the barrier when a second mutation starts after the first has paused", async () => {
    const release = vi.fn();
    const state = setup(Promise.resolve(release));
    state.controller.resume();

    await state.controller.pause();
    await state.controller.pause();
    state.controller.resumeQuota();
    expect(release).not.toHaveBeenCalled();
    state.controller.resumeQuota();
    expect(release).toHaveBeenCalledOnce();
    await state.controller.dispose();
  });
});
