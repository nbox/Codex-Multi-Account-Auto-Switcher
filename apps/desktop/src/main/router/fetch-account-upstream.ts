import { Readable } from "node:stream";

import type {
  AccountUpstreamPort,
  AccountUpstreamRequest,
  ResponsesProxyResponse,
} from "@codex-switcher/router";
import { isReplayableJsonBody, isSafeUpstreamResponseHeader } from "@codex-switcher/router";

import { buildAccountUpstreamHeaders } from "./account-upstream-headers.js";

export const UPSTREAM_RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses";
const DEFAULT_UPSTREAM_TIMEOUT_MS = 120_000;
const MAX_UPSTREAM_TIMEOUT_MS = 120_000;

function upstreamTimeout(value: number): number {
  if (!Number.isSafeInteger(value) || value < 10 || value > MAX_UPSTREAM_TIMEOUT_MS) {
    throw new RangeError("Upstream timeout must be between 10 ms and 120 seconds");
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
    const headers = buildAccountUpstreamHeaders(request, "http");
    const streaming = isReplayableJsonBody(request.body);
    const body: BodyInit = streaming
      ? (Readable.toWeb(
          Readable.from(request.body.open(), { objectMode: false }),
        ) as unknown as BodyInit)
      : JSON.stringify(request.body);
    if (streaming) headers.set("content-length", String(request.body.byteLength));
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(request.signal.reason);
    request.signal.addEventListener("abort", abortFromCaller, { once: true });
    if (request.signal.aborted) abortFromCaller();
    const headerTimer = setTimeout(
      () => controller.abort(new DOMException("Upstream headers timed out", "TimeoutError")),
      this.timeoutMs,
    );
    headerTimer.unref?.();
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(headerTimer);
      request.signal.removeEventListener("abort", abortFromCaller);
    };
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
      ...(streaming ? { duplex: "half" as const } : {}),
    };
    try {
      const response = await this.fetchImpl(this.endpoint, init);
      clearTimeout(headerTimer);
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
}
