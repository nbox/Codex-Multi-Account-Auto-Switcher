import { describe, expect, it } from "vitest";

import { createAsyncMutex, MutexAcquisitionAbortedError, MutexClosedError } from "./async-mutex.js";

describe("createAsyncMutex", () => {
  it("serializes callers in FIFO order and survives a rejected operation", async () => {
    const mutex = createAsyncMutex();
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const first = mutex.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          events.push("first:start");
          releaseFirst = resolve;
        }),
    );
    const second = mutex.runExclusive(() => {
      events.push("second:start");
      throw new Error("expected failure");
    });
    const third = mutex.runExclusive(() => {
      events.push("third:start");
      return 3;
    });

    await Promise.resolve();
    expect(mutex.isLocked()).toBe(true);
    expect(mutex.queueLength()).toBe(2);
    releaseFirst?.();
    await first;
    await expect(second).rejects.toThrow("expected failure");
    await expect(third).resolves.toBe(3);
    expect(events).toEqual(["first:start", "second:start", "third:start"]);
    await expect(mutex.waitForIdle()).resolves.toBeUndefined();
  });

  it("cancels a queued acquisition without interrupting the current owner", async () => {
    const mutex = createAsyncMutex();
    let release: (() => void) | undefined;
    const owner = mutex.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const controller = new AbortController();
    const queued = mutex.runExclusive(() => "never", controller.signal);
    controller.abort();

    await expect(queued).rejects.toBeInstanceOf(MutexAcquisitionAbortedError);
    expect(mutex.isLocked()).toBe(true);
    release?.();
    await owner;
  });

  it("rejects queued and future acquisitions after close, then drains the owner", async () => {
    const mutex = createAsyncMutex();
    let release: (() => void) | undefined;
    const owner = mutex.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const queued = mutex.runExclusive(() => "queued");
    mutex.close();

    await expect(queued).rejects.toBeInstanceOf(MutexClosedError);
    await expect(mutex.runExclusive(() => "future")).rejects.toBeInstanceOf(MutexClosedError);
    release?.();
    await owner;
    await expect(mutex.waitForIdle()).resolves.toBeUndefined();
  });
});
