import { abortableOperation } from "../upstream/abortable-operation.js";
import { deriveSessionKey } from "../upstream/session-key.js";
import { randomUUID } from "node:crypto";

import {
  isReplayableJsonBody,
  materializeReplayableJsonBody,
  type ReplayableJsonBody,
} from "../body/replayable-json-body.js";
import type {
  ProxyBody,
  RequestBodyEvent,
  ResponsesProxyRequest,
  ResponsesProxyResponse,
} from "../server/loopback-proxy-server.js";
import type { LoopbackWebSocketConnection } from "../server/loopback-websocket-server.js";
import type { NativeWebSocketPrewarmHandler } from "./account-aware-websocket-prewarm.js";
import { prepareWebSocketCreateBody } from "./websocket-create-body.js";
import {
  emitRouterProtocolTrace,
  type RouterProtocolTraceSink,
  type RouterTraceRequestKind,
} from "../diagnostics/protocol-trace.js";
import { classifyWebSocketRequestTraceKind } from "../diagnostics/request-classification.js";

const DEFAULT_MAX_EVENT_BYTES = 4 * 1024 * 1024;
const MAX_EVENT_BYTES = 16 * 1024 * 1024;
const DEFAULT_RECOVERY_HEARTBEAT_INTERVAL_MS = 15_000;
const RECOVERY_HEARTBEAT_PAYLOAD = JSON.stringify({ type: "ping" });

export interface WebSocketHttpBridgeOptions {
  readonly responses: (request: ResponsesProxyRequest) => Promise<ResponsesProxyResponse>;
  readonly maxEventBytes?: number;
  readonly createRequestId?: () => string;
  readonly onRequestBodyEvent?: (event: RequestBodyEvent) => void;
  readonly protocolTrace?: RouterProtocolTraceSink;
  readonly nativePrewarm?: NativeWebSocketPrewarmHandler;
  /** Application-level liveness while the account pipeline is still pre-visible. */
  readonly recoveryHeartbeatIntervalMs?: number;
}

interface ParsedCreate {
  readonly body: Record<string, unknown>;
  readonly headers: Readonly<Record<string, string>>;
  readonly requestKind: RouterTraceRequestKind;
}

const CLIENT_METADATA_HEADERS = new Set([
  "x-codex-parent-thread-id",
  "x-codex-turn-metadata",
  // Codex uses this opaque state token to continue a turn on the same
  // upstream session.  It is metadata, not a credential, and must survive
  // the WebSocket → HTTP boundary just like the other turn fields.
  "x-codex-turn-state",
  "x-codex-window-id",
  "x-openai-subagent",
]);
const RESPONSES_LITE_METADATA_KEY = "ws_request_header_x_openai_internal_codex_responses_lite";

function eventLimit(value: number | undefined): number {
  const selected = value ?? DEFAULT_MAX_EVENT_BYTES;
  if (!Number.isSafeInteger(selected) || selected < 1_024 || selected > MAX_EVENT_BYTES) {
    throw new RangeError("WebSocket bridge event limit is invalid");
  }
  return selected;
}

function heartbeatInterval(value: number | undefined): number {
  const selected = value ?? DEFAULT_RECOVERY_HEARTBEAT_INTERVAL_MS;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > 60_000) {
    throw new RangeError("WebSocket recovery heartbeat interval is invalid");
  }
  return selected;
}

function startRecoveryHeartbeat(input: {
  readonly connection: LoopbackWebSocketConnection;
  readonly intervalMs: number;
  readonly requestId: string;
  readonly requestKind: RouterTraceRequestKind;
  readonly protocolTrace?: RouterProtocolTraceSink;
}): () => void {
  let stopped = false;
  let sending = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    input.connection.signal.removeEventListener("abort", stop);
  };
  const timer = setInterval(() => {
    if (stopped || input.connection.signal.aborted || sending) {
      if (input.connection.signal.aborted) stop();
      return;
    }
    sending = true;
    void input.connection
      .sendText(RECOVERY_HEARTBEAT_PAYLOAD)
      .then(() => {
        emitRouterProtocolTrace(input.protocolTrace, {
          requestId: input.requestId,
          transport: "websocket-http",
          requestKind: input.requestKind,
          phase: "recovery-heartbeat",
          eventType: "router.recovery-heartbeat",
        });
      })
      .catch(() => stop())
      .finally(() => {
        sending = false;
      });
  }, input.intervalMs);
  timer.unref?.();
  input.connection.signal.addEventListener("abort", stop, { once: true });
  if (input.connection.signal.aborted) stop();
  return stop;
}

function boundedHeaderValue(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 8_192 ||
    !/^[\t\x20-\x7e]+$/u.test(value)
  ) {
    return null;
  }
  return value;
}

function clientMetadataHeaders(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const metadata = value as Record<string, unknown>;
  const headers: Record<string, string> = {};
  for (const [rawName, rawValue] of Object.entries(metadata)) {
    const name = rawName.toLowerCase();
    if (CLIENT_METADATA_HEADERS.has(name)) {
      const value = boundedHeaderValue(rawValue);
      if (value !== null) headers[name] = value;
      continue;
    }
    if (name === RESPONSES_LITE_METADATA_KEY && (rawValue === true || rawValue === "true")) {
      headers["x-openai-internal-codex-responses-lite"] = "true";
    }
  }
  return headers;
}

function mergedHeaders(
  connection: LoopbackWebSocketConnection,
  metadata: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return { ...connection.upstreamHeaders, ...metadata };
}

function parseCreate(payload: string): ParsedCreate | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record["type"] !== "response.create") return null;
  return {
    body: {
      ...Object.fromEntries(
        Object.entries(record).filter(
          ([key]) => key !== "type" && key !== "client_metadata" && key !== "background",
        ),
      ),
      stream: true,
    },
    headers: clientMetadataHeaders(record["client_metadata"]),
    requestKind: classifyWebSocketRequestTraceKind({
      body: record,
      background: record["background"] === true,
    }),
  };
}

function isNativePrewarm(payload: string): boolean {
  try {
    const parsed = JSON.parse(payload) as unknown;
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)["type"] === "response.create" &&
      (parsed as Record<string, unknown>)["generate"] === false
    );
  } catch {
    return false;
  }
}

function nextOrAborted<T>(
  operation: () => Promise<IteratorResult<T>>,
  signal: AbortSignal,
): Promise<IteratorResult<T> | null> {
  return abortableOperation(operation, signal).catch((error: unknown) => {
    if (signal.aborted) return null;
    throw error;
  });
}

async function* chunks(body: ProxyBody, signal: AbortSignal): AsyncGenerator<Uint8Array | string> {
  if (typeof body === "string" || body instanceof Uint8Array) {
    if (!signal.aborted) yield body;
    return;
  }
  if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    let exhausted = false;
    try {
      while (true) {
        const next = await nextOrAborted(() => reader.read(), signal);
        exhausted = next?.done === true;
        if (next === null || next.done || next.value === undefined) return;
        yield next.value;
      }
    } finally {
      if (!exhausted) void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        // A non-cooperative read must not prevent caller cancellation.
      }
    }
  } else {
    const iterator = (body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]();
    let exhausted = false;
    try {
      while (true) {
        const next = await nextOrAborted(() => iterator.next(), signal);
        exhausted = next?.done === true;
        if (next === null || next.done) return;
        yield next.value;
      }
    } finally {
      if (!exhausted && iterator.return !== undefined) {
        void Promise.resolve(iterator.return()).catch(() => undefined);
      }
    }
  }
}

function dataPayload(block: string): string | null {
  const values = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart());
  if (values.length === 0) return null;
  const payload = values.join("\n");
  return payload === "[DONE]" ? null : payload;
}

async function forwardSse(
  connection: LoopbackWebSocketConnection,
  body: ProxyBody,
  maxEventBytes: number,
  requestId: string,
  protocolTrace: RouterProtocolTraceSink | undefined,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  let terminalObserved = false;
  const observeTerminal = (event: unknown): void => {
    if (typeof event !== "object" || event === null || Array.isArray(event)) return;
    const type = (event as Record<string, unknown>)["type"];
    terminalObserved ||=
      type === "response.completed" || type === "response.failed" || type === "error";
  };
  for await (const chunk of chunks(body, connection.signal)) {
    if (connection.signal.aborted) return;
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    if (Buffer.byteLength(buffer, "utf8") > maxEventBytes * 2) {
      throwInvalidUpstreamEvent(
        protocolTrace,
        requestId,
        "Upstream event buffer exceeded its limit",
      );
    }
    buffer = buffer.replaceAll("\r\n", "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const payload = dataPayload(block);
      if (payload !== null) {
        if (Buffer.byteLength(payload, "utf8") > maxEventBytes) {
          throwInvalidUpstreamEvent(protocolTrace, requestId, "Upstream event exceeded its limit");
        }
        const event = parseProtocolPayload(payload, protocolTrace, requestId);
        observeTerminal(event);
        emitProtocolEvent(protocolTrace, requestId, event);
        await connection.sendText(safeEventPayload(payload, event));
        if (terminalObserved) return;
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
  buffer += decoder.decode();
  const finalPayload = dataPayload(buffer.replaceAll("\r\n", "\n"));
  if (finalPayload !== null) {
    if (Buffer.byteLength(finalPayload, "utf8") > maxEventBytes) {
      throwInvalidUpstreamEvent(protocolTrace, requestId, "Upstream event exceeded its limit");
    }
    const event = parseProtocolPayload(finalPayload, protocolTrace, requestId);
    observeTerminal(event);
    emitProtocolEvent(protocolTrace, requestId, event);
    await connection.sendText(safeEventPayload(finalPayload, event));
  }
  if (!terminalObserved && !connection.signal.aborted) {
    throw new StreamClosedBeforeTerminalError();
  }
}

function throwInvalidUpstreamEvent(
  sink: RouterProtocolTraceSink | undefined,
  requestId: string,
  message: string,
): never {
  emitRouterProtocolTrace(sink, {
    requestId,
    transport: "websocket-http",
    requestKind: "generation",
    phase: "terminal",
    failureCode: "invalid-upstream-event",
  });
  throw new Error(message);
}

function parseProtocolPayload(
  payload: string,
  sink: RouterProtocolTraceSink | undefined,
  requestId: string,
): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch (error) {
    emitRouterProtocolTrace(sink, {
      requestId,
      transport: "websocket-http",
      requestKind: "generation",
      phase: "terminal",
      failureCode: "invalid-upstream-event",
    });
    throw error;
  }
}

function emitProtocolEvent(
  sink: RouterProtocolTraceSink | undefined,
  requestId: string,
  event: unknown,
): void {
  if (typeof event !== "object" || event === null || Array.isArray(event)) return;
  const record = event as Record<string, unknown>;
  const eventType =
    typeof record["type"] === "string" &&
    record["type"].length > 0 &&
    record["type"].length <= 128 &&
    !/[\u0000-\u001f\u007f]/u.test(record["type"])
      ? record["type"]
      : undefined;
  const sequenceNumber =
    typeof record["sequence_number"] === "number" && Number.isSafeInteger(record["sequence_number"])
      ? record["sequence_number"]
      : undefined;
  if (eventType === undefined && sequenceNumber === undefined) return;
  emitRouterProtocolTrace(sink, {
    requestId,
    transport: "websocket-http",
    requestKind: "generation",
    phase: "upstream-event",
    ...(eventType === undefined ? {} : { eventType }),
    ...(sequenceNumber === undefined ? {} : { sequenceNumber }),
  });
}

function errorPayload(code: string, status: number): string {
  return JSON.stringify({
    type: "error",
    status,
    error: {
      type: "invalid_request_error",
      code,
      message: "Request could not be completed",
    },
  });
}

function downstreamErrorCode(status: number, typedCode: string | null): string {
  // Native Codex treats this exact code as a retryable signal and rebuilds a
  // full request without its stale continuation anchor.
  if (typedCode === "previous_response_not_found") return typedCode;
  return `upstream_${String(status)}${typedCode === null ? "" : `_${typedCode}`}`;
}

function turnStateMetadataEvent(
  headers: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, unknown>> | null {
  const entry = Object.entries(headers ?? {}).find(
    ([name]) => name.toLowerCase() === "x-codex-turn-state",
  );
  const turnState = boundedHeaderValue(entry?.[1]);
  return turnState === null
    ? null
    : {
        type: "response.metadata",
        headers: { "x-codex-turn-state": turnState },
      };
}

async function sendTerminalError(
  connection: LoopbackWebSocketConnection,
  code: string,
  status = 502,
): Promise<void> {
  if (connection.signal.aborted) return;
  await connection.sendText(errorPayload(code, status)).catch(() => undefined);
  await connection.close(1011, "request failed").catch(() => undefined);
}

class StreamClosedBeforeTerminalError extends Error {
  public constructor() {
    super("stream_closed_before_terminal");
    this.name = "StreamClosedBeforeTerminalError";
  }
}

function boundedErrorCode(body: ProxyBody | undefined): string | null {
  if (body === undefined || (typeof body !== "string" && !(body instanceof Uint8Array))) {
    return null;
  }
  const text = typeof body === "string" ? body : new TextDecoder().decode(body);
  if (Buffer.byteLength(text, "utf8") > 64 * 1_024) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const root = parsed as Record<string, unknown>;
  const error =
    typeof root["error"] === "object" && root["error"] !== null && !Array.isArray(root["error"])
      ? (root["error"] as Record<string, unknown>)
      : root;
  const value = error["code"];
  const detail = [error["detail"], root["detail"]].find(
    (candidate) => typeof candidate === "string",
  );
  if (
    typeof detail === "string" &&
    detail.trim().replaceAll(/\s+/gu, " ") === "Invalid `previous_response_id`."
  ) {
    return "previous_response_not_found";
  }
  if (typeof value !== "string" || value.length === 0 || value.length > 128) return null;
  const normalized = value
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "")
    .slice(0, 64);
  // Syntax bounds alone do not prevent a provider from putting a token or an
  // account identifier into its code field. Only known protocol codes escape.
  const safeCodes = new Set([
    "continuation_state_unsupported",
    "invalid_request_error",
    "previous_response_not_found",
    "server_error",
    "server_is_overloaded",
    "rate_limit_exceeded",
    "insufficient_quota",
    "context_length_exceeded",
    "model_not_found",
    "invalid_model",
    "invalid_response_anchor",
    "anchor_account_mismatch",
    "anchor_owner_unknown",
    "anchor_owner_lookup_failed",
    "recovery_capacity",
    "request_cancelled",
    "upstream_error",
    "account_auth_unavailable",
    "account_selection_failed",
    "no_account_available",
    "retry_timeout",
  ]);
  return safeCodes.has(normalized) ? normalized : null;
}

/** Bridges the current downstream WebSocket protocol to the shared HTTP account pipeline. */
export function createWebSocketHttpBridge(
  options: WebSocketHttpBridgeOptions,
): (
  connection: LoopbackWebSocketConnection,
  payload: string | ReplayableJsonBody,
) => Promise<void> {
  const maxEventBytes = eventLimit(options.maxEventBytes);
  const recoveryHeartbeatIntervalMs = heartbeatInterval(options.recoveryHeartbeatIntervalMs);
  const createRequestId = options.createRequestId ?? randomUUID;
  return async (connection, incomingPayload) => {
    const route = connection.route ?? "responses";
    let payload: string;
    if (typeof incomingPayload === "string") {
      payload = incomingPayload;
      if (isNativePrewarm(payload) && route === "responses") {
        if (options.nativePrewarm === undefined) {
          await sendTerminalError(connection, "native_prewarm_unavailable", 503);
          return;
        }
        await options.nativePrewarm(connection, payload, createRequestId());
        return;
      }
    } else {
      let prepared: ReplayableJsonBody | undefined;
      try {
        const converted = await prepareWebSocketCreateBody(incomingPayload);
        prepared = converted.body;
        emitBodyEvent(options.onRequestBodyEvent, {
          transport: "websocket",
          outcome: "spooled",
          ingressBytes: incomingPayload.byteLength,
          forwardedBytes: prepared.byteLength,
          storage: prepared.storage,
        });
        const materialized = await materializeReplayableJsonBody(prepared);
        const body = materialized ?? prepared;
        const promptCacheKey = isReplayableJsonBody(body)
          ? body.metadata.promptCacheKey
          : body["prompt_cache_key"];
        const requestHeaders = mergedHeaders(
          connection,
          clientMetadataHeaders(converted.clientMetadata),
        );
        const sessionKey = deriveSessionKey(promptCacheKey, requestHeaders);
        const requestId = createRequestId();
        let response: Awaited<ReturnType<WebSocketHttpBridgeOptions["responses"]>>;
        const stopRecoveryHeartbeat = startRecoveryHeartbeat({
          connection,
          intervalMs: recoveryHeartbeatIntervalMs,
          requestId,
          requestKind: converted.requestKind,
          ...(options.protocolTrace === undefined ? {} : { protocolTrace: options.protocolTrace }),
        });
        try {
          response = await options.responses({
            requestId,
            body,
            headers: requestHeaders,
            transport: "websocket-http",
            requestKind: converted.requestKind,
            ...(route === "responses" ? {} : { route }),
            ...(sessionKey === undefined ? {} : { sessionKey }),
            ...(connection.oneRunAccountId === undefined
              ? {}
              : { oneRunAccountId: connection.oneRunAccountId }),
            signal: connection.signal,
            ...(connection.recoveryAdmission === undefined
              ? {}
              : { recoveryAdmission: connection.recoveryAdmission }),
          });
        } catch {
          await sendTerminalError(connection, "upstream_unavailable", 502);
          return;
        } finally {
          stopRecoveryHeartbeat();
        }
        try {
          await forwardProxyResponse(
            connection,
            response,
            maxEventBytes,
            requestId,
            options.protocolTrace,
          );
        } catch (error) {
          await sendTerminalError(
            connection,
            streamFailureCode(error),
            error instanceof DOMException && error.name === "TimeoutError" ? 504 : 502,
          );
        }
        return;
      } catch {
        emitBodyEvent(options.onRequestBodyEvent, {
          transport: "websocket",
          outcome: "rejected",
          ingressBytes: incomingPayload.byteLength,
          reasonCode: "invalid_request",
        });
        await sendTerminalError(connection, "invalid_request", 400);
        return;
      } finally {
        await prepared?.dispose();
        await incomingPayload.dispose();
      }
    }
    const parsed = parseCreate(payload);
    if (parsed === null) {
      await sendTerminalError(connection, "invalid_request", 400);
      return;
    }
    const requestHeaders = mergedHeaders(connection, parsed.headers);
    const sessionKey = deriveSessionKey(parsed.body["prompt_cache_key"], requestHeaders);
    const requestId = createRequestId();
    let response: Awaited<ReturnType<WebSocketHttpBridgeOptions["responses"]>>;
    const stopRecoveryHeartbeat = startRecoveryHeartbeat({
      connection,
      intervalMs: recoveryHeartbeatIntervalMs,
      requestId,
      requestKind: parsed.requestKind,
      ...(options.protocolTrace === undefined ? {} : { protocolTrace: options.protocolTrace }),
    });
    try {
      response = await options.responses({
        requestId,
        body: parsed.body,
        headers: requestHeaders,
        transport: "websocket-http",
        requestKind: parsed.requestKind,
        ...(route === "responses" ? {} : { route }),
        ...(sessionKey === undefined ? {} : { sessionKey }),
        ...(connection.oneRunAccountId === undefined
          ? {}
          : { oneRunAccountId: connection.oneRunAccountId }),
        signal: connection.signal,
        ...(connection.recoveryAdmission === undefined
          ? {}
          : { recoveryAdmission: connection.recoveryAdmission }),
      });
    } catch {
      await sendTerminalError(connection, "upstream_unavailable", 502);
      return;
    } finally {
      stopRecoveryHeartbeat();
    }
    try {
      await forwardProxyResponse(
        connection,
        response,
        maxEventBytes,
        requestId,
        options.protocolTrace,
      );
    } catch (error) {
      await sendTerminalError(
        connection,
        streamFailureCode(error),
        error instanceof DOMException && error.name === "TimeoutError" ? 504 : 502,
      );
    }
  };
}

function emitBodyEvent(
  sink: ((event: RequestBodyEvent) => void) | undefined,
  event: RequestBodyEvent,
): void {
  try {
    sink?.(event);
  } catch {
    // Diagnostics must never affect request routing.
  }
}

async function forwardProxyResponse(
  connection: LoopbackWebSocketConnection,
  response: ResponsesProxyResponse,
  maxEventBytes: number,
  requestId: string,
  protocolTrace: RouterProtocolTraceSink | undefined,
): Promise<void> {
  try {
    if (response.status < 200 || response.status >= 300 || response.body === undefined) {
      const typedCode = boundedErrorCode(response.body);
      await sendTerminalError(
        connection,
        downstreamErrorCode(response.status, typedCode),
        response.status >= 400 && response.status <= 599 ? response.status : 502,
      );
      return;
    }
    const metadataEvent = turnStateMetadataEvent(response.headers);
    if (metadataEvent !== null) {
      const payload = JSON.stringify(metadataEvent);
      if (Buffer.byteLength(payload, "utf8") <= maxEventBytes) {
        emitProtocolEvent(protocolTrace, requestId, metadataEvent);
        await connection.sendText(payload);
      }
    }
    await forwardSse(connection, response.body, maxEventBytes, requestId, protocolTrace);
  } finally {
    try {
      void Promise.resolve(response.cancel?.()).catch(() => undefined);
    } catch {
      // Cleanup must not replace a terminal outcome.
    }
  }
}

function streamFailureCode(error: unknown): string {
  if (error instanceof StreamClosedBeforeTerminalError) return "stream_closed_before_terminal";
  if (error instanceof DOMException && error.name === "TimeoutError") return "upstream_timeout";
  return "invalid_upstream_event";
}

function safeEventPayload(payload: string, event: unknown): string {
  if (
    typeof event !== "object" ||
    event === null ||
    (event as Record<string, unknown>)["type"] !== "error"
  )
    return payload;
  const raw = event as Record<string, unknown>;
  const status = typeof raw["status"] === "number" ? raw["status"] : raw["status_code"];
  const safeStatus =
    typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
      ? status
      : 502;
  return errorPayload(downstreamErrorCode(safeStatus, boundedErrorCode(payload)), safeStatus);
}
