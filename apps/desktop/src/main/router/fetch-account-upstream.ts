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
const DEFAULT_UNARY_UPSTREAM_TIMEOUT_MS = 600_000;
const MAX_UNARY_UPSTREAM_TIMEOUT_MS = 600_000;

/** Metadata only: bytes provided to fetch do not prove delivery to the server. */
export interface HttpAttemptFailureDiagnostic {
  readonly requestId: string;
  readonly transport: "http" | "http-json";
  readonly stage: "before-response-headers" | "response-body";
  readonly abortSource: "none" | "caller" | "local-timeout" | "router-cancel";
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
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let exhausted = false;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        exhausted = true;
        return;
      }
      yield next.value;
    }
  } catch (error) {
    onFailure(error);
    throw error;
  } finally {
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
}

async function sendAccountRequest(
  fetchImpl: typeof fetch,
  endpoint: string,
  timeoutMs: number,
  request: FetchRequestIdentity,
  transport: "http" | "http-json",
  onFailure: ((event: HttpAttemptFailureDiagnostic) => void) | undefined,
): Promise<ResponsesProxyResponse> {
  const startedAt = performance.now();
  const headers = buildAccountUpstreamHeaders(request, transport);
  const requestBody = request.body;
  const streaming = isReplayableJsonBody(requestBody);
  let bodyBytesProvided = 0;
  let bodySourceState: HttpAttemptFailureDiagnostic["bodySourceState"] = "not-started";
  let bodySourceCompletedMs: number | undefined;
  async function* observedBody(): AsyncGenerator<Uint8Array> {
    if (!isReplayableJsonBody(requestBody)) return;
    bodySourceState = "reading";
    try {
      for await (const chunk of requestBody.open()) {
        bodyBytesProvided += chunk.byteLength;
        yield chunk;
      }
      bodySourceState = "complete";
      bodySourceCompletedMs = Math.round(performance.now() - startedAt);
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
    clearTimeout(timeout);
    request.signal.removeEventListener("abort", abortFromCaller);
  }
  const timeout = setTimeout(() => {
    if (!controller.signal.aborted) abortSource = "local-timeout";
    controller.abort(
      new DOMException(
        fullLifecycleTimeout ? "Upstream response timed out" : "Upstream headers timed out",
        "TimeoutError",
      ),
    );
    cleanup();
  }, timeoutMs);
  timeout.unref?.();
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
  let headersReceivedMs: number | undefined;
  let upstreamStatus: number | undefined;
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
  try {
    const response = await fetchImpl(endpoint, init);
    headersReceivedMs = Math.round(performance.now() - startedAt);
    upstreamStatus = response.status;
    if (!fullLifecycleTimeout) clearTimeout(timeout);
    if (response.body === null) {
      cleanup();
      return {
        status: response.status,
        headers: responseHeaders(response.headers),
        body: await response.text(),
      };
    }
    return {
      status: response.status,
      headers: responseHeaders(response.headers),
      body: responseBody(response.body, cleanup, reportFailure),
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
    );
  }
}
