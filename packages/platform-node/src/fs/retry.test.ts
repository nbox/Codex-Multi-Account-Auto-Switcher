import { describe, expect, it, vi } from "vitest";

import {
  FileRetryAbortedError,
  FILE_RETRY_CODES,
  shouldRetryFileOperation,
  withFileOperationRetry,
  withRetry,
} from "./retry.js";

function errno(code: string, message = code): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

describe("filesystem retry", () => {
  it("retries every reviewed transient Windows code", async () => {
    for (const code of ["EBUSY", "EPERM", "EAGAIN", "ENOTEMPTY", "EACCES"]) {
      const operation = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(errno(code))
        .mockResolvedValueOnce("ok");

      await expect(withRetry(operation, { maxAttempts: 2, backoffMs: 0 })).resolves.toBe("ok");
      expect(operation).toHaveBeenCalledTimes(2);
      expect(FILE_RETRY_CODES.has(code)).toBe(true);
    }
  });

  it("rethrows non-transient failures immediately", async () => {
    const failure = errno("ENOENT");
    const operation = vi.fn<() => Promise<never>>().mockRejectedValue(failure);

    await expect(withRetry(operation, { maxAttempts: 6, backoffMs: 25 })).rejects.toBe(failure);
    expect(operation).toHaveBeenCalledOnce();
    expect(shouldRetryFileOperation(failure)).toBe(false);
  });

  it("uses bounded exponential backoff and never sleeps after the final attempt", async () => {
    const failure = errno("EBUSY");
    const operation = vi.fn<() => Promise<never>>().mockRejectedValue(failure);
    const delays: number[] = [];

    await expect(
      withFileOperationRetry(operation, {
        random: () => 0,
        sleep: (delay) => {
          delays.push(delay);
          return Promise.resolve();
        },
      }),
    ).rejects.toBe(failure);

    expect(operation).toHaveBeenCalledTimes(6);
    expect(delays).toEqual([25, 50, 100, 200, 400]);
  });

  it("adds injected bounded jitter and reports each retried failure", async () => {
    const failure = errno("EPERM");
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce("ok");
    const sleep = vi.fn(() => Promise.resolve());
    const onRetry = vi.fn();

    await expect(
      withRetry(operation, {
        maxAttempts: 2,
        backoffMs: 10,
        jitterMs: 20,
        random: () => 0.999,
        sleep,
        onRetry,
      }),
    ).resolves.toBe("ok");
    expect(sleep).toHaveBeenCalledWith(29, undefined);
    expect(onRetry).toHaveBeenCalledWith(failure, 1);
  });

  it("aborts before an attempt and while backoff is pending", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const neverCalled = vi.fn(() => Promise.resolve("unexpected"));
    await expect(
      withRetry(neverCalled, {
        maxAttempts: 2,
        backoffMs: 1,
        signal: preAborted.signal,
      }),
    ).rejects.toBeInstanceOf(FileRetryAbortedError);
    expect(neverCalled).not.toHaveBeenCalled();

    const controller = new AbortController();
    const operation = vi.fn<() => Promise<never>>().mockRejectedValue(errno("EBUSY"));
    const sleep = (_delay: number, signal?: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new FileRetryAbortedError()), {
          once: true,
        });
      });
    const pending = withRetry(operation, {
      maxAttempts: 3,
      backoffMs: 10,
      signal: controller.signal,
      sleep,
    });
    await vi.waitFor(() => expect(operation).toHaveBeenCalledOnce());
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(FileRetryAbortedError);
    expect(operation).toHaveBeenCalledOnce();
  });

  it("rejects invalid retry policy instead of spinning or sleeping unpredictably", async () => {
    const operation = vi.fn(() => Promise.resolve("ok"));

    await expect(withRetry(operation, { maxAttempts: 0, backoffMs: 0 })).rejects.toThrow(
      "positive safe integer",
    );
    await expect(withRetry(operation, { maxAttempts: 1, backoffMs: Number.NaN })).rejects.toThrow(
      "finite and non-negative",
    );
    expect(operation).not.toHaveBeenCalled();
  });
});
