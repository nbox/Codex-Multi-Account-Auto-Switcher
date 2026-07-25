export const FILE_RETRY_CODES: ReadonlySet<string> = new Set([
  "EBUSY",
  "EPERM",
  "EAGAIN",
  "ENOTEMPTY",
  "EACCES",
]);

export class FileRetryAbortedError extends Error {
  public constructor() {
    super("File operation retry was aborted");
    this.name = "FileRetryAbortedError";
  }
}

export interface RetryOptions {
  readonly maxAttempts: number;
  readonly backoffMs: number | ((failedAttempt: number) => number);
  readonly jitterMs?: number;
  readonly retryableCodes?: ReadonlySet<string> | readonly string[];
  readonly onRetry?: (error: unknown, failedAttempt: number) => void;
  readonly signal?: AbortSignal;
  readonly sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  readonly random?: () => number;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

export function shouldRetryFileOperation(
  error: unknown,
  retryableCodes: ReadonlySet<string> | readonly string[] = FILE_RETRY_CODES,
): boolean {
  const code = errorCode(error);
  if (code === undefined) return false;
  return Array.isArray(retryableCodes)
    ? retryableCodes.includes(code)
    : (retryableCodes as ReadonlySet<string>).has(code);
}

function defaultSleep(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new FileRetryAbortedError());
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    const onAbort = () => {
      cleanup();
      reject(new FileRetryAbortedError());
    };
    const cleanup = () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function validateOptions(options: RetryOptions): void {
  if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts < 1) {
    throw new RangeError("maxAttempts must be a positive safe integer");
  }
  if (
    typeof options.backoffMs === "number" &&
    (!Number.isFinite(options.backoffMs) || options.backoffMs < 0)
  ) {
    throw new RangeError("backoffMs must be finite and non-negative");
  }
  if (
    options.jitterMs !== undefined &&
    (!Number.isFinite(options.jitterMs) || options.jitterMs < 0)
  ) {
    throw new RangeError("jitterMs must be finite and non-negative");
  }
}

function delayAfterFailure(options: RetryOptions, failedAttempt: number): number {
  const base =
    typeof options.backoffMs === "function" ? options.backoffMs(failedAttempt) : options.backoffMs;
  if (!Number.isFinite(base) || base < 0) {
    throw new RangeError("Computed retry backoff must be finite and non-negative");
  }
  const jitterMs = options.jitterMs ?? 0;
  if (jitterMs === 0) return base;
  const random = (options.random ?? Math.random)();
  if (!Number.isFinite(random) || random < 0 || random >= 1) {
    throw new RangeError("Retry random source must return a value in [0, 1)");
  }
  return base + Math.floor(random * jitterMs);
}

export async function withRetry<T>(
  operation: () => Promise<T> | T,
  options: RetryOptions,
): Promise<T> {
  validateOptions(options);
  for (let attempt = 1; ; attempt += 1) {
    if (options.signal?.aborted) throw new FileRetryAbortedError();
    try {
      return await operation();
    } catch (error) {
      if (
        !shouldRetryFileOperation(error, options.retryableCodes ?? FILE_RETRY_CODES) ||
        attempt >= options.maxAttempts
      ) {
        throw error;
      }
      options.onRetry?.(error, attempt);
      const delayMs = delayAfterFailure(options, attempt);
      if (delayMs > 0) {
        await (options.sleep ?? defaultSleep)(delayMs, options.signal);
      }
    }
  }
}

export function withFileOperationRetry<T>(
  operation: () => Promise<T>,
  options: Pick<RetryOptions, "signal" | "sleep" | "random" | "onRetry"> = {},
): Promise<T> {
  return withRetry(operation, {
    maxAttempts: 6,
    backoffMs: (attempt) => 25 * 2 ** (attempt - 1),
    jitterMs: 20,
    retryableCodes: FILE_RETRY_CODES,
    ...options,
  });
}
