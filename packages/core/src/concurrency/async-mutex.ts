export class MutexClosedError extends Error {
  public constructor() {
    super("Async mutex is closed");
    this.name = "MutexClosedError";
  }
}

export class MutexAcquisitionAbortedError extends Error {
  public constructor() {
    super("Async mutex acquisition was aborted");
    this.name = "MutexAcquisitionAbortedError";
  }
}

interface QueueEntry {
  readonly start: () => void;
  readonly cancel: (error: Error) => void;
}

export interface AsyncMutex {
  runExclusive<T>(operation: () => Promise<T> | T, signal?: AbortSignal): Promise<T>;
  isLocked(): boolean;
  queueLength(): number;
  close(): void;
  waitForIdle(): Promise<void>;
}

export function createAsyncMutex(): AsyncMutex {
  const queue: QueueEntry[] = [];
  const idleWaiters = new Set<() => void>();
  let locked = false;
  let closed = false;

  const notifyIdle = () => {
    if (locked || queue.length > 0) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  };

  const drain = () => {
    if (locked) return;
    const next = queue.shift();
    if (next === undefined) {
      notifyIdle();
      return;
    }
    locked = true;
    next.start();
  };

  const runExclusive = <T>(operation: () => Promise<T> | T, signal?: AbortSignal): Promise<T> => {
    if (closed) return Promise.reject(new MutexClosedError());
    if (signal?.aborted) return Promise.reject(new MutexAcquisitionAbortedError());

    return new Promise<T>((resolve, reject) => {
      let started = false;
      const onAbort = () => {
        if (started) return;
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        reject(new MutexAcquisitionAbortedError());
        notifyIdle();
      };
      const entry: QueueEntry = {
        start() {
          started = true;
          signal?.removeEventListener("abort", onAbort);
          Promise.resolve()
            .then(operation)
            .then(resolve, reject)
            .finally(() => {
              locked = false;
              drain();
            })
            .catch(() => undefined);
        },
        cancel(error) {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(entry);
      drain();
    });
  };

  return {
    runExclusive,
    isLocked: () => locked,
    queueLength: () => queue.length,
    close() {
      if (closed) return;
      closed = true;
      const error = new MutexClosedError();
      for (const entry of queue.splice(0)) entry.cancel(error);
      notifyIdle();
    },
    waitForIdle() {
      if (!locked && queue.length === 0) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.add(resolve));
    },
  };
}
