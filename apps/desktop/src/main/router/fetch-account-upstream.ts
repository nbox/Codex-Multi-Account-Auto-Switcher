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
): Promise<ResponsesProxyResponse> {
  const headers = buildAccountUpstreamHeaders(request, transport);
  const streaming = isReplayableJsonBody(request.body);
  const body: BodyInit = streaming
    ? ((
        ReadableStream as typeof ReadableStream & {
          from<T>(source: AsyncIterable<T>): ReadableStream<T>;
        }
      ).from(request.body.open()) as unknown as BodyInit)
    : JSON.stringify(request.body);
  if (streaming) headers.set("content-length", String(request.body.byteLength));
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(request.signal.reason);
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
  try {
    const response = await fetchImpl(endpoint, init);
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
      body: responseBody(response.body, cleanup),
      cancel,
    };
  } catch (error) {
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
    return sendAccountRequest(this.fetchImpl, endpoint, this.timeoutMs, request, "http");
  }
}

/** Fixed-route JSON upstream for non-streaming Codex subscription operations. */
export class FetchAccountUnaryUpstream implements AccountUnaryUpstreamPort {
  public constructor(
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly baseUrl = UPSTREAM_CODEX_BASE_URL,
    private readonly timeoutMs = DEFAULT_UNARY_UPSTREAM_TIMEOUT_MS,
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
    );
  }
}
