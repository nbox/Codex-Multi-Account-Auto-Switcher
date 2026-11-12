import type {
  AccountUnaryUpstreamPort,
  AccountUnaryUpstreamRequest,
  AccountUpstreamPort,
  AccountUpstreamRequest,
  ResponsesProxyResponse,
} from "@codex-switcher/router";
import {
  codexStreamingRouteById,
  codexUnaryRouteById,
  isReplayableJsonBody,
  isSafeUpstreamResponseHeader,
} from "@codex-switcher/router";

import { buildAccountUpstreamHeaders } from "./account-upstream-headers.js";

export const UPSTREAM_RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses";
export const UPSTREAM_CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex/";
const DEFAULT_UPSTREAM_TIMEOUT_MS = 120_000;
const MAX_UPSTREAM_TIMEOUT_MS = 120_000;
const DEFAULT_STREAMED_ATTEMPT_CAP_MS = 300_000;
const DEFAULT_STREAMED_RESPONSE_IDLE_MS = 300_000;
const DEFAULT_UNARY_UPSTREAM_TIMEOUT_MS = 600_000;
const MAX_UNARY_UPSTREAM_TIMEOUT_MS = 600_000;

/** Metadata only: bytes provided to fetch do not prove delivery to the server. */
export interface HttpAttemptFailureDiagnostic {
  readonly requestId: string;
  readonly transport: "http" | "http-json";
  readonly stage: "before-response-headers" | "response-body";
  readonly abortSource: "none" | "caller" | "local-timeout" | "router-cancel";
  readonly timeoutReason?:
    | "upload-inactivity"
    | "upload-attempt-cap"
    | "headers-wait"
    | "recovery-deadline"
    | "response-body";
  readonly attempt?: number;
  readonly sendOrdinal?: number;
  readonly effectiveBudgetMs?: number;
  readonly recoveryRemainingMs?: number;
  readonly bodySourceIdleMs?: number;
  readonly elapsedMs: number;
  readonly timeoutMs: number;
  readonly bodyMode: "buffered" | "streamed";
  readonly bodyBytes: number;
  readonly bodyBytesProvided: number;
  readonly bodySourceState: "not-started" | "reading" | "complete" | "failed";
  readonly bodySourceCompletedMs?: number;
  readonly headersReceivedMs?: number;
  readonly upstreamStatus?: number;
  readonly errorName: string;
  readonly errorCode: string;
  readonly causeName: string;
  readonly causeCode: string;
}

export interface HttpAttemptHeadersDiagnostic {
  readonly requestId: string;
  readonly transport: "http" | "http-json";
  readonly attempt?: number;
  readonly sendOrdinal?: number;
  readonly bodyBytes: number;
  readonly bodyBytesProvided: number;
  readonly bodySourceState: "not-started" | "reading" | "complete" | "failed";
  readonly bodySourceCompletedMs?: number;
  readonly headersReceivedMs: number;
  readonly upstreamStatus: number;
}

/** Temporary sensitive capture: complete received HTTP error bytes, with no redaction. */
export interface HttpErrorResponseBodyDiagnostic {
  readonly format?: "sse-event-data";
  readonly requestId: string;
  readonly transport: "http" | "http-json";
  readonly upstreamStatus: number;
  readonly attempt?: number;
  readonly sendOrdinal?: number;
  readonly phase: "chunk" | "complete" | "incomplete";
  readonly chunkIndex: number;
  readonly bytesReceived: number;
  readonly bodyText: string;
  /** Original bytes for HTTP bodies; UTF-8 encoding of the parsed data for SSE events. */
  readonly bodyBase64: string;
}

const DIAGNOSTIC_ERROR_NAMES = new Set(["Error", "TypeError", "AbortError", "TimeoutError"]);
const DIAGNOSTIC_ERROR_CODES = new Set([
  "ABORT_ERR",
  "UND_ERR_ABORTED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_DESTROYED",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENOENT",
  "EACCES",
  "EIO",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

function diagnosticError(error: unknown): { name: string; code: string } {
  const name = error instanceof Error ? error.name : undefined;
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return {
    name: name !== undefined && DIAGNOSTIC_ERROR_NAMES.has(name) ? name : "other",
    code: typeof code === "string" && DIAGNOSTIC_ERROR_CODES.has(code) ? code : "other",
  };
}

function upstreamTimeout(value: number, maximum = MAX_UPSTREAM_TIMEOUT_MS): number {
  if (!Number.isSafeInteger(value) || value < 10 || value > maximum) {
    throw new RangeError(`Upstream timeout must be between 10 ms and ${String(maximum)} ms`);
  }
  return value;
}

function responseHeaders(headers: Headers): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  headers.forEach((value, name) => {
    const normalized = name.toLowerCase();
    if (isSafeUpstreamResponseHeader(normalized) && value.length <= 8_192) {
      result[normalized] = value;
    }
  });
  return result;
}

async function* responseBody(
  body: ReadableStream<Uint8Array>,
  cleanup: () => void,
  onFailure: (error: unknown) => void,
  idleTimeoutMs: number | undefined,
  onIdleTimeout: (() => void) | undefined,
  capture:
    | {
        readonly chunk: (bytes: Uint8Array) => void;
        readonly finish: (complete: boolean) => void;
      }
    | undefined,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let exhausted = false;
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await Promise.race([
          reader.read(),
          ...(idleTimeoutMs === undefined
            ? []
            : [
                new Promise<never>((_, reject) => {
                  timer = setTimeout(() => {
                    onIdleTimeout?.();
                    reject(new DOMException("Upstream response body idle timeout", "TimeoutError"));
                  }, idleTimeoutMs);
                  timer.unref?.();
                }),
              ]),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (next.done) {
        exhausted = true;
        return;
      }
      capture?.chunk(next.value);
      yield next.value;
    }
  } catch (error) {
    // A timeout race can leave the reader pending until controller.abort()
    // settles it. Keep the original timeout as the reported failure.
    onFailure(error);
    throw error;
  } finally {
    capture?.finish(exhausted);
    if (!exhausted) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
    cleanup();
  }
}

interface FetchRequestIdentity {
  readonly requestId: string;
  readonly accountId: AccountUpstreamRequest["accountId"];
  readonly providerAccountId: string;
  readonly accessToken: string;
  readonly body: AccountUpstreamRequest["body"];
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly attempt?: number;
  readonly sendOrdinal?: number;
  readonly remainingRecoveryMs?: number;
}

async function sendAccountRequest(
  fetchImpl: typeof fetch,
  endpoint: string,
  timeoutMs: number,
  request: FetchRequestIdentity,
  transport: "http" | "http-json",
  onFailure: ((event: HttpAttemptFailureDiagnostic) => void) | undefined,
  onHeaders: ((event: HttpAttemptHeadersDiagnostic) => void) | undefined,
  onErrorResponseBody: ((event: HttpErrorResponseBodyDiagnostic) => void) | undefined,
  options: {
    readonly streamedAttemptCapMs: number;
    readonly streamedSourceIdleMs: number;
    readonly streamedResponseIdleMs: number;
  },
): Promise<ResponsesProxyResponse> {
  const startedAt = performance.now();
  const headers = buildAccountUpstreamHeaders(request, transport);
  const requestBody = request.body;
  const streaming = isReplayableJsonBody(requestBody);
  let bodyBytesProvided = 0;
  let bodySourceState: HttpAttemptFailureDiagnostic["bodySourceState"] = "not-started";
  let bodySourceCompletedMs: number | undefined;
  let bodySourceLastProgressAt = startedAt;
  let bodySourceIdleMs: number | undefined;
  let headersReceivedMs: number | undefined;
  let upstreamStatus: number | undefined;
  async function* observedBody(): AsyncGenerator<Uint8Array> {
    if (!isReplayableJsonBody(requestBody)) return;
    bodySourceState = "reading";
    try {
      for await (const chunk of requestBody.open()) {
        if (chunk.byteLength === 0) continue;
        bodyBytesProvided += chunk.byteLength;
        bodySourceLastProgressAt = performance.now();
        armSourceIdleTimer();
        yield chunk;
      }
      bodySourceState = "complete";
      bodySourceCompletedMs = Math.round(performance.now() - startedAt);
      if (sourceIdleTimer !== undefined) clearTimeout(sourceIdleTimer);
      if (headersReceivedMs === undefined) armHeadersTimer();
    } catch (error) {
      bodySourceState = "failed";
      throw error;
    }
  }
  const bufferedBody = streaming ? "" : JSON.stringify(requestBody);
  const body: BodyInit = streaming
    ? (
        ReadableStream as typeof ReadableStream & {
          from<T>(source: AsyncIterable<T>): ReadableStream<T>;
        }
      ).from(observedBody())
    : bufferedBody;
  const bodyBytes = streaming ? requestBody.byteLength : Buffer.byteLength(bufferedBody);
  if (streaming) headers.set("content-length", String(bodyBytes));
  else {
    bodyBytesProvided = bodyBytes;
    bodySourceState = "complete";
    bodySourceCompletedMs = Math.round(performance.now() - startedAt);
  }
  const controller = new AbortController();
  let abortSource: HttpAttemptFailureDiagnostic["abortSource"] = "none";
  let timeoutReason: HttpAttemptFailureDiagnostic["timeoutReason"];
  let sourceIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let headersTimer: ReturnType<typeof setTimeout> | undefined;
  const remainingRecoveryMs = request.remainingRecoveryMs;
  const effectiveBudgetMs = Math.max(
    1,
    Math.min(
      remainingRecoveryMs ?? Number.MAX_SAFE_INTEGER,
      streaming ? options.streamedAttemptCapMs : timeoutMs,
    ),
  );
  const clearTimers = () => {
    if (attemptTimer !== undefined) clearTimeout(attemptTimer);
    if (sourceIdleTimer !== undefined) clearTimeout(sourceIdleTimer);
    if (headersTimer !== undefined) clearTimeout(headersTimer);
  };
  const armSourceIdleTimer = () => {
    if (!streaming || controller.signal.aborted || headersReceivedMs !== undefined) return;
    if (sourceIdleTimer !== undefined) clearTimeout(sourceIdleTimer);
    const delayMs = Math.min(options.streamedSourceIdleMs, effectiveBudgetMs);
    const budgetReason: HttpAttemptFailureDiagnostic["timeoutReason"] =
      remainingRecoveryMs !== undefined && effectiveBudgetMs >= remainingRecoveryMs
        ? "recovery-deadline"
        : effectiveBudgetMs <= options.streamedAttemptCapMs
          ? "upload-attempt-cap"
          : "upload-inactivity";
    sourceIdleTimer = setTimeout(() => {
      if (controller.signal.aborted || headersReceivedMs !== undefined) return;
      timeoutReason = delayMs >= effectiveBudgetMs ? budgetReason : "upload-inactivity";
      abortSource = "local-timeout";
      bodySourceIdleMs = Math.max(0, Math.round(performance.now() - bodySourceLastProgressAt));
      controller.abort(new DOMException("Request body source stalled", "TimeoutError"));
    }, delayMs);
    sourceIdleTimer.unref?.();
  };
  const armHeadersTimer = () => {
    if (!streaming || controller.signal.aborted) return;
    if (headersTimer !== undefined) clearTimeout(headersTimer);
    const remainingAttemptMs = Math.max(1, effectiveBudgetMs - (performance.now() - startedAt));
    const remainingRecovery =
      remainingRecoveryMs === undefined
        ? Number.MAX_SAFE_INTEGER
        : Math.max(1, remainingRecoveryMs - (performance.now() - startedAt));
    const headerDelayMs = Math.min(timeoutMs, remainingAttemptMs, remainingRecovery);
    const headerTimeoutReason: HttpAttemptFailureDiagnostic["timeoutReason"] =
      remainingRecovery <= headerDelayMs
        ? "recovery-deadline"
        : remainingAttemptMs <= headerDelayMs
          ? "upload-attempt-cap"
          : "headers-wait";
    headersTimer = setTimeout(() => {
      if (controller.signal.aborted || headersReceivedMs !== undefined) return;
      timeoutReason = headerTimeoutReason;
      abortSource = "local-timeout";
      controller.abort(new DOMException("Upstream headers timed out", "TimeoutError"));
    }, headerDelayMs);
    headersTimer.unref?.();
  };
  const abortFromCaller = () => {
    if (!controller.signal.aborted) abortSource = "caller";
    controller.abort(request.signal.reason);
  };
  request.signal.addEventListener("abort", abortFromCaller, { once: true });
  if (request.signal.aborted) abortFromCaller();
  const fullLifecycleTimeout = transport === "http-json";
  let cleaned = false;
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    clearTimers();
    request.signal.removeEventListener("abort", abortFromCaller);
  }
  const attemptTimer = setTimeout(() => {
    if (!fullLifecycleTimeout && headersReceivedMs !== undefined) return;
    if (!controller.signal.aborted) abortSource = "local-timeout";
    timeoutReason =
      remainingRecoveryMs !== undefined && effectiveBudgetMs >= remainingRecoveryMs
        ? "recovery-deadline"
        : streaming
          ? "upload-attempt-cap"
          : fullLifecycleTimeout
            ? "response-body"
            : "headers-wait";
    controller.abort(
      new DOMException(
        fullLifecycleTimeout ? "Upstream response timed out" : "Upstream attempt timed out",
        "TimeoutError",
      ),
    );
    cleanup();
  }, effectiveBudgetMs);
  attemptTimer.unref?.();
  const cancel = (reason?: unknown) => {
    if (!controller.signal.aborted) abortSource = "router-cancel";
    controller.abort(
      reason ?? new DOMException("Upstream response attempt cancelled", "AbortError"),
    );
    cleanup();
  };
  const init: RequestInit & { duplex?: "half" } = {
    method: "POST",
    headers,
    body,
    signal: controller.signal,
    redirect: "error",
    ...(streaming ? { duplex: "half" as const } : {}),
  };
  const reportFailure = (error: unknown) => {
    if (onFailure === undefined) return;
    try {
      const outer = diagnosticError(error);
      const cause = diagnosticError(error instanceof Error ? error.cause : undefined);
      onFailure({
        requestId: request.requestId,
        transport,
        stage: headersReceivedMs === undefined ? "before-response-headers" : "response-body",
        abortSource,
        ...(timeoutReason === undefined ? {} : { timeoutReason }),
        ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
        ...(request.sendOrdinal === undefined ? {} : { sendOrdinal: request.sendOrdinal }),
        effectiveBudgetMs,
        ...(remainingRecoveryMs === undefined ? {} : { recoveryRemainingMs: remainingRecoveryMs }),
        ...(bodySourceIdleMs === undefined ? {} : { bodySourceIdleMs }),
        elapsedMs: Math.round(performance.now() - startedAt),
        timeoutMs,
        bodyMode: streaming ? "streamed" : "buffered",
        bodyBytes,
        bodyBytesProvided,
        bodySourceState,
        ...(bodySourceCompletedMs === undefined ? {} : { bodySourceCompletedMs }),
        ...(headersReceivedMs === undefined ? {} : { headersReceivedMs }),
        ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
        errorName: outer.name,
        errorCode: outer.code,
        causeName: cause.name,
        causeCode: cause.code,
      });
    } catch {
      // Diagnostics must not affect cancellation, retries, or the original error.
    }
  };
  const reportHeaders = (event: HttpAttemptHeadersDiagnostic) => {
    try {
      onHeaders?.(event);
    } catch {
      // Header diagnostics must never affect the upstream response.
    }
  };
  try {
    if (streaming) armSourceIdleTimer();
    const response = await fetchImpl(endpoint, init);
    if (controller.signal.aborted) {
      if (response.body !== null) void response.body.cancel().catch(() => undefined);
      throw controller.signal.reason instanceof Error
        ? controller.signal.reason
        : new DOMException("Upstream request aborted", "AbortError");
    }
    headersReceivedMs = Math.round(performance.now() - startedAt);
    upstreamStatus = response.status;
    // Observe only bytes already consumed by the router. Do not clone/drain an
    // unbounded error body or change its cancellation and inspection limits.
    let chunkIndex = 0;
    let bytesReceived = 0;
    const decoder = new TextDecoder();
    const reportBody = (phase: HttpErrorResponseBodyDiagnostic["phase"], bytes?: Uint8Array) => {
      try {
        onErrorResponseBody?.({
          requestId: request.requestId,
          transport,
          upstreamStatus: response.status,
          ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
          ...(request.sendOrdinal === undefined ? {} : { sendOrdinal: request.sendOrdinal }),
          phase,
          chunkIndex: chunkIndex++,
          bytesReceived,
          bodyText:
            bytes === undefined ? decoder.decode() : decoder.decode(bytes, { stream: true }),
          bodyBase64: bytes === undefined ? "" : Buffer.from(bytes).toString("base64"),
        });
      } catch {
        // Capture failures must not replace the provider response or error.
      }
    };
    const capture =
      response.status >= 400 && onErrorResponseBody !== undefined
        ? {
            chunk: (bytes: Uint8Array) => {
              // Bound individual JSONL records, not the received response text.
              for (let offset = 0; offset < bytes.byteLength; offset += 8_192) {
                const part = bytes.subarray(offset, offset + 8_192);
                bytesReceived += part.byteLength;
                reportBody("chunk", part);
              }
            },
            finish: (complete: boolean) => reportBody(complete ? "complete" : "incomplete"),
          }
        : undefined;
    if (!fullLifecycleTimeout) clearTimers();
    if (response.body === null) {
      capture?.finish(true);
      if (streaming && bodyBytes >= 4 * 1024 * 1024 && onHeaders !== undefined) {
        reportHeaders({
          requestId: request.requestId,
          transport,
          ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
          ...(request.sendOrdinal === undefined ? {} : { sendOrdinal: request.sendOrdinal }),
          bodyBytes,
          bodyBytesProvided,
          bodySourceState,
          ...(bodySourceCompletedMs === undefined ? {} : { bodySourceCompletedMs }),
          headersReceivedMs,
          upstreamStatus,
        });
      }
      cleanup();
      return {
        status: response.status,
        headers: responseHeaders(response.headers),
        body: await response.text(),
      };
    }
    if (streaming && bodyBytes >= 4 * 1024 * 1024 && onHeaders !== undefined) {
      reportHeaders({
        requestId: request.requestId,
        transport,
        ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
        ...(request.sendOrdinal === undefined ? {} : { sendOrdinal: request.sendOrdinal }),
        bodyBytes,
        bodyBytesProvided,
        bodySourceState,
        ...(bodySourceCompletedMs === undefined ? {} : { bodySourceCompletedMs }),
        headersReceivedMs,
        upstreamStatus,
      });
    }
    // Pre-visible inspection enforces the shared recovery deadline in the
    // router. Do not carry its remaining budget into healthy visible output.
    const responseIdleMs = fullLifecycleTimeout ? undefined : options.streamedResponseIdleMs;
    return {
      status: response.status,
      headers: responseHeaders(response.headers),
      body: responseBody(
        response.body,
        cleanup,
        reportFailure,
        responseIdleMs,
        () => {
          timeoutReason = "response-body";
          abortSource = "local-timeout";
          controller.abort(new DOMException("Upstream response body idle timeout", "TimeoutError"));
        },
        capture,
      ),
      cancel,
    };
  } catch (error) {
    reportFailure(error);
    cleanup();
    throw error;
  }
}

/** Concrete main-process HTTP boundary; credentials enter only for this request. */
export class FetchAccountUpstream implements AccountUpstreamPort {
  public constructor(
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly endpoint = UPSTREAM_RESPONSES_URL,
    private readonly timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
    private readonly onFailure?: (event: HttpAttemptFailureDiagnostic) => void,
    private readonly onHeaders?: (event: HttpAttemptHeadersDiagnostic) => void,
    private readonly streamedAttemptCapMs = timeoutMs === DEFAULT_UPSTREAM_TIMEOUT_MS
      ? DEFAULT_STREAMED_ATTEMPT_CAP_MS
      : timeoutMs,
    private readonly streamedSourceIdleMs = timeoutMs,
    private readonly streamedResponseIdleMs = DEFAULT_STREAMED_RESPONSE_IDLE_MS,
    private readonly onErrorResponseBody?: (event: HttpErrorResponseBodyDiagnostic) => void,
  ) {
    upstreamTimeout(timeoutMs);
  }

  public async send(request: AccountUpstreamRequest): Promise<ResponsesProxyResponse> {
    const endpoint =
      request.route === undefined || request.route === "responses"
        ? this.endpoint
        : new URL(
            codexStreamingRouteById(request.route).upstreamPath,
            UPSTREAM_CODEX_BASE_URL,
          ).toString();
    return sendAccountRequest(
      this.fetchImpl,
      endpoint,
      this.timeoutMs,
      request,
      "http",
      this.onFailure,
      this.onHeaders,
      this.onErrorResponseBody,
      {
        streamedAttemptCapMs: this.streamedAttemptCapMs,
        streamedSourceIdleMs: this.streamedSourceIdleMs,
        streamedResponseIdleMs: this.streamedResponseIdleMs,
      },
    );
  }
}

/** Fixed-route JSON upstream for non-streaming Codex subscription operations. */
export class FetchAccountUnaryUpstream implements AccountUnaryUpstreamPort {
  public constructor(
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly baseUrl = UPSTREAM_CODEX_BASE_URL,
    private readonly timeoutMs = DEFAULT_UNARY_UPSTREAM_TIMEOUT_MS,
    private readonly onFailure?: (event: HttpAttemptFailureDiagnostic) => void,
    private readonly onHeaders?: (event: HttpAttemptHeadersDiagnostic) => void,
    private readonly onErrorResponseBody?: (event: HttpErrorResponseBodyDiagnostic) => void,
  ) {
    upstreamTimeout(timeoutMs, MAX_UNARY_UPSTREAM_TIMEOUT_MS);
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "https:" || parsed.username.length > 0 || parsed.password.length > 0) {
      throw new TypeError("Unary upstream base URL must be an uncredentialed HTTPS URL");
    }
  }

  public send(request: AccountUnaryUpstreamRequest): Promise<ResponsesProxyResponse> {
    const route = codexUnaryRouteById(request.route);
    const endpoint = new URL(
      route.upstreamPath,
      this.baseUrl.endsWith("/") ? this.baseUrl : `${this.baseUrl}/`,
    );
    return sendAccountRequest(
      this.fetchImpl,
      endpoint.toString(),
      this.timeoutMs,
      request,
      "http-json",
      this.onFailure,
      this.onHeaders,
      this.onErrorResponseBody,
      {
        streamedAttemptCapMs: this.timeoutMs,
        streamedSourceIdleMs: this.timeoutMs,
        streamedResponseIdleMs: this.timeoutMs,
      },
    );
  }
}
