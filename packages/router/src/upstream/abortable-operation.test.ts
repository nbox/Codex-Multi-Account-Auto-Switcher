import { afterEach, describe, expect, it, vi } from "vitest";
import { abortableOperation, withinRecoveryDeadline } from "./abortable-operation.js";

afterEach(() => vi.useRealTimers());

describe("abortable boundary operations", () => {
  it("bounds an operation that ignores AbortSignal and cleans up a late result", async () => {
    vi.useFakeTimers();
    let finish!: (value: string) => void;
    const controller = new AbortController();
    const late = vi.fn();
    const pending = abortableOperation(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
      controller.signal,
      late,
    );
    await Promise.resolve();
    controller.abort(new DOMException("cancelled", "AbortError"));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    finish("connection");
    await Promise.resolve();
    await Promise.resolve();
    expect(late).toHaveBeenCalledWith("connection");
  });

  it("does not start an operation after abort or expiry and removes its timer", async () => {
    vi.useFakeTimers();
    const operation = vi.fn(() => Promise.resolve(1));
    await expect(
      withinRecoveryDeadline(Date.now(), Date.now, new AbortController().signal, operation),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(operation).not.toHaveBeenCalled();
    const pending = withinRecoveryDeadline(
      Date.now() + 100,
      Date.now,
      new AbortController().signal,
      () => new Promise<never>(() => {}),
    );
    const rejected = expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans abort listeners when an operation throws synchronously", async () => {
    const signal = new AbortController().signal;
    const remove = vi.spyOn(signal, "removeEventListener");
    await expect(
      abortableOperation(() => {
        throw new Error("sync");
      }, signal),
    ).rejects.toThrow("sync");
    expect(remove).toHaveBeenCalledOnce();
  });
});
