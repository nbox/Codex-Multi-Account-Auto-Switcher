const DEFAULT_OAUTH_REQUEST_TIMEOUT_MS = 30_000;
const MAX_OAUTH_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_OAUTH_REQUEST_TIMEOUT_MS = 5 * 60_000;

export type BoundedJsonResponseFailure = "aborted" | "invalid-json" | "too-large";

export type OAuthErrorResponseDiagnostic =
  | { readonly responseBody: unknown }
  | { readonly responseBodyReadFailure: BoundedJsonResponseFailure | "read-failed" };

export class BoundedJsonResponseError extends Error {
  public constructor(public readonly failure: BoundedJsonResponseFailure) {
    super("OAuth response could not be read");
    this.name = "BoundedJsonResponseError";
  }
}

export interface OAuthRequestGuard {
  readonly signal: AbortSignal;
  readonly timedOut: boolean;
  dispose(): void;
}

function validatedTimeout(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_OAUTH_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > MAX_OAUTH_REQUEST_TIMEOUT_MS) {
    throw new TypeError("OAuth request timeout is invalid");
  }
  return timeout;
}

export function createOAuthRequestGuard(
  callerSignal?: AbortSignal,
  timeoutMs?: number,
): OAuthRequestGuard {
  const timeout = validatedTimeout(timeoutMs);
  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort();

  if (callerSignal?.aborted) controller.abort();
  else callerSignal?.addEventListener("abort", abortFromCaller, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);
  timer.unref();

  return {
    dispose() {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", abortFromCaller);
    },
    get timedOut() {
      return timedOut;
    },
    signal: controller.signal,
  };
}

function declaredBodyIsTooLarge(response: Response, maximumBytes: number): boolean {
  const value = response.headers.get("content-length")?.trim();
  if (value === undefined || !/^\d+$/u.test(value)) return false;
  return BigInt(value) > BigInt(maximumBytes);
}

type ByteReadResult =
  | { readonly done: false; readonly value: Uint8Array<ArrayBuffer> }
  | { readonly done: true; readonly value: Uint8Array<ArrayBuffer> | undefined };

async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
  signal: AbortSignal,
): Promise<ByteReadResult> {
  if (signal.aborted) {
    await reader.cancel().catch(() => undefined);
    throw new BoundedJsonResponseError("aborted");
  }

  return new Promise<ByteReadResult>((resolve, reject) => {
    let settled = false;
    const finish = (operation: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      operation();
    };
    const abort = () => {
      void reader.cancel().catch(() => undefined);
      finish(() => reject(new BoundedJsonResponseError("aborted")));
    };
    signal.addEventListener("abort", abort, { once: true });
    void reader.read().then(
      (result) => finish(() => resolve(result)),
      () => finish(() => reject(new BoundedJsonResponseError("invalid-json"))),
    );
  });
}

export async function readBoundedOAuthJsonResponse(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  if (declaredBodyIsTooLarge(response, MAX_OAUTH_RESPONSE_BYTES)) {
    await response.body?.cancel().catch(() => undefined);
    throw new BoundedJsonResponseError("too-large");
  }

  const reader = response.body?.getReader();
  if (reader === undefined) throw new BoundedJsonResponseError("invalid-json");

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const result = await readChunk(reader, signal);
      if (result.done) break;
      totalBytes += result.value.byteLength;
      if (totalBytes > MAX_OAUTH_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new BoundedJsonResponseError("too-large");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown;
  } catch {
    throw new BoundedJsonResponseError("invalid-json");
  }
}

export async function readOAuthErrorResponseDiagnostic(
  response: Response,
  signal: AbortSignal,
): Promise<OAuthErrorResponseDiagnostic> {
  try {
    return { responseBody: await readBoundedOAuthJsonResponse(response, signal) };
  } catch (error) {
    return {
      responseBodyReadFailure:
        error instanceof BoundedJsonResponseError ? error.failure : "read-failed",
    };
  }
}
