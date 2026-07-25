import { describe, expect, it, vi } from "vitest";

import { createAbortableSleep, OperationAbortedError, type SleepTimer } from "./abortable-sleep.js";

describe("createAbortableSleep", () => {
  it("resolves after the scheduled delay", async () => {
    vi.useFakeTimers();
    try {
      const pending = createAbortableSleep()(125);
      await vi.advanceTimersByTimeAsync(124);
      const settlement = vi.fn();
      void pending.then(settlement);
      await Promise.resolve();
      expect(settlement).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects with a typed error immediately or while waiting", async () => {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(createAbortableSleep(alreadyAborted.signal)(10)).rejects.toBeInstanceOf(
      OperationAbortedError,
    );

    let callback: (() => void) | undefined;
    const timer: SleepTimer = {
      schedule(next) {
        callback = next;
        return () => {
          callback = undefined;
        };
      },
    };
    const controller = new AbortController();
    const pending = createAbortableSleep(controller.signal, timer)(10);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(OperationAbortedError);
    expect(callback).toBeUndefined();
  });

  it("rejects invalid delays without scheduling a timer", async () => {
    const schedule = vi.fn<SleepTimer["schedule"]>();
    const sleep = createAbortableSleep(undefined, { schedule });

    await expect(sleep(Number.NaN)).rejects.toThrow("finite and non-negative");
    await expect(sleep(-1)).rejects.toThrow("finite and non-negative");
    expect(schedule).not.toHaveBeenCalled();
  });
});
