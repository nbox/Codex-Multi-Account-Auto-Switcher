import { DomainError } from "../errors/domain-error.js";

export interface SleepTimer {
  schedule(callback: () => void, delayMs: number): () => void;
}

interface TimerGlobal {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const timerGlobal = globalThis as unknown as TimerGlobal;

const systemSleepTimer: SleepTimer = {
  schedule(callback, delayMs) {
    const handle = timerGlobal.setTimeout(callback, delayMs);
    return () => timerGlobal.clearTimeout(handle);
  },
};

export class OperationAbortedError extends DomainError {
  public constructor() {
    super("OPERATION_ABORTED", "Operation was aborted");
    this.name = "OperationAbortedError";
  }
}

export function createAbortableSleep(
  signal?: AbortSignal,
  timer: SleepTimer = systemSleepTimer,
): (delayMs: number) => Promise<void> {
  return (delayMs) => {
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      return Promise.reject(new RangeError("Sleep delay must be finite and non-negative"));
    }
    if (signal?.aborted) return Promise.reject(new OperationAbortedError());

    return new Promise((resolve, reject) => {
      let cancelTimer: () => void = () => undefined;
      const cleanup = () => {
        cancelTimer();
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(new OperationAbortedError());
      };
      cancelTimer = timer.schedule(() => {
        cleanup();
        resolve();
      }, delayMs);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };
}
