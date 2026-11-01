function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation aborted", "AbortError");
}

/** Settle the caller even when a boundary implementation ignores its signal. */
export function abortableOperation<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
  onLateValue?: (value: T) => void,
): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", abort);
    const abort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", abort, { once: true });
    void Promise.resolve()
      .then(() => {
        if (signal.aborted) throw abortReason(signal);
        return operation();
      })
      .then(
        (value) => {
          if (settled) {
            try {
              onLateValue?.(value);
            } catch {
              /* Late cleanup cannot resettle the caller. */
            }
            return;
          }
          settled = true;
          cleanup();
          resolve(value);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error instanceof Error ? error : new Error("Operation failed"));
        },
      );
  });
}

export async function withinRecoveryDeadline<T>(
  deadline: number,
  now: () => number,
  signal: AbortSignal,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const remaining = deadline - now();
  if (remaining <= 0) throw new DOMException("Recovery deadline exceeded", "TimeoutError");
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);
  const timer = setTimeout(
    () => controller.abort(new DOMException("Recovery deadline exceeded", "TimeoutError")),
    remaining,
  );
  timer.unref?.();
  try {
    return await abortableOperation(() => operation(combined), combined);
  } finally {
    clearTimeout(timer);
  }
}

/** Local metadata/affinity writes must never hold a healthy upstream forever. */
export async function bestEffortSideEffect(
  operation: () => void | Promise<void>,
  signal: AbortSignal,
  remainingMs = 5_000,
): Promise<void> {
  if (signal.aborted || remainingMs <= 0) return;
  try {
    await withinRecoveryDeadline(Date.now() + Math.min(5_000, remainingMs), Date.now, signal, () =>
      Promise.resolve(operation()),
    );
  } catch {
    // Preserve the response; failed ownership persistence makes future anchors fail closed.
  }
}
