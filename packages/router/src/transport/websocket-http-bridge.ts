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
} from "../server/loopback-proxy-server.js";
import type { LoopbackWebSocketConnection } from "../server/loopback-websocket-server.js";
import type { NativeWebSocketPrewarmHandler } from "./account-aware-websocket-prewarm.js";
import {
  InvalidWebSocketCreateBodyError,
  prepareWebSocketCreateBody,
} from "./websocket-create-body.js";
import {
  emitRouterProtocolTrace,
  type RouterProtocolTraceSink,
  type RouterProtocolTraceEvent,
  type LocalWebSocketMessageDiagnostic,
  type RouterTraceRequestKind,
} from "../diagnostics/protocol-trace.js";
import { classifyWebSocketRequestTraceKind } from "../diagnostics/request-classification.js";
import { requestCancellationReason } from "./request-cancellation.js";

const DEFAULT_MAX_EVENT_BYTES = 4 * 1024 * 1024;
const MAX_EVENT_BYTES = 16 * 1024 * 1024;
const DEFAULT_RECOVERY_HEARTBEAT_INTERVAL_MS = 15_000;
const RECOVERY_HEARTBEAT_PAYLOAD = JSON.stringify({ type: "ping" });

export interface WebSocketHttpBridgeOptions {
  readonly responses: (request: ResponsesProxyRequest) => Promise<{
    readonly status: number;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: ProxyBody;
  }>;
  readonly maxEventBytes?: number;
  readonly createRequestId?: () => string;
  readonly onRequestBodyEvent?: (event: RequestBodyEvent) => void;
  /** Development-only capture of a rejected local frame; never receives headers. */
  readonly onSensitiveLocalMessage?: (event: LocalWebSocketMessageDiagnostic) => void;
  readonly protocolTrace?: RouterProtocolTraceSink;
  readonly nativePrewarm?: NativeWebSocketPrewarmHandler;
  /** Application-level liveness while the account pipeline is still pre-visible. */
  readonly recoveryHeartbeatIntervalMs?: number;
}

interface ParsedCreate {
  readonly body: Record<string, unknown>;
  readonly headers: Readonly<Record<string, string>>;
  readonly requestKind: RouterTraceRequestKind;
  readonly clientMetadata: unknown;
}

type ParseCreateResult =
  | ParsedCreate
  | "unsupported-stream-id"
  | "invalid-json"
  | "invalid-envelope"
  | "missing-message-type"
  | "unexpected-message-type";

type LocalRequestRejection = NonNullable<RouterProtocolTraceEvent["localRequestRejection"]>;

function safeMessageType(payload: string): string | undefined {
  try {
    const parsed = JSON.parse(payload) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    if (!Object.hasOwn(parsed, "type")) return undefined;
    const type = (parsed as Record<string, unknown>)["type"];
    if (typeof type !== "string") return "unrecognized";
    return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(type) ? type : "unrecognized";
  } catch {
    return undefined;
  }
}

const LOCAL_BODY_ERROR_REASONS = new Set([
  "invalid-json",
  "body-too-large",
  "spool-capacity-exhausted",
  "spool-budget-exhausted",
  "ENOSPC",
  "ENOENT",
  "EACCES",
  "EPERM",
  "EIO",
  "EMFILE",
  "ENFILE",
]);

function localBodyErrorReason(error: unknown): string {
  if (error instanceof InvalidWebSocketCreateBodyError) return error.reason;
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === "string" && LOCAL_BODY_ERROR_REASONS.has(code)) return code;
    if (LOCAL_BODY_ERROR_REASONS.has(error.message)) return error.message;
  }
  return "unclassified";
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
const SESSION_KEY_HEADERS = [
  "x-codex-session-id",
  "session-id",
  "session_id",
  "x-codex-conversation-id",
  "x-codex-parent-thread-id",
  "thread-id",
] as const;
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

function boundedSessionKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 256 ? trimmed : undefined;
}

function sessionKeyFromHeaders(
  headers: Readonly<Record<string, string>>,
  promptCacheKey: unknown,
): string | undefined {
  for (const expected of SESSION_KEY_HEADERS) {
    const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === expected);
    const value = boundedSessionKey(entry?.[1]);
    if (value !== undefined) return value;
  }
  return boundedSessionKey(promptCacheKey);
}

function headerValue(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

type MetadataRequestKind = NonNullable<RouterProtocolTraceEvent["clientRequestKind"]>;
type TurnMetadataContinuity = NonNullable<RouterProtocolTraceEvent["turnMetadataContinuity"]>;

function metadataRequestKind(value: unknown): MetadataRequestKind {
  if (value === undefined) return "absent";
  // The converter already bounds control members. Avoid parsing an unbounded
  // string on the small-frame path merely for diagnostics.
  if (typeof value !== "string" || value.length > 65_536) return "other";
  try {
    const record = JSON.parse(value) as unknown;
    const kind =
      typeof record === "object" && record !== null && !Array.isArray(record)
        ? (record as Record<string, unknown>)["request_kind"]
        : undefined;
    return kind === "turn" || kind === "prewarm" || kind === "compaction" || kind === "memory"
      ? kind
      : "other";
  } catch {
    return "other";
  }
}

function turnMetadataContinuity(
  previous: string | undefined,
  current: string | undefined,
): TurnMetadataContinuity {
  if (current === undefined) return "unavailable";
  if (previous === undefined) return "first";
  return previous === current ? "same" : "changed";
}

function previousResponseIdPresent(body: Record<string, unknown> | ReplayableJsonBody): boolean {
  if (isReplayableJsonBody(body)) return typeof body.metadata.previousResponseId === "string";
  return typeof body["previous_response_id"] === "string";
}

function traceCreateConversion(input: {
  readonly sink: RouterProtocolTraceSink | undefined;
  readonly requestId: string;
  readonly requestKind: RouterTraceRequestKind;
  readonly route: RouterProtocolTraceEvent["route"];
  readonly clientMetadata: unknown;
  readonly headers: Readonly<Record<string, string>>;
  readonly promptCacheKey: unknown;
  readonly streamBeforeInput: boolean | undefined;
  readonly turnMetadataContinuity: TurnMetadataContinuity;
  readonly previousResponseIdPresent: boolean;
  readonly inputPresent: boolean;
}): void {
  if (input.sink === undefined) return;
  const metadata = input.clientMetadata;
  const present = typeof metadata === "object" && metadata !== null && !Array.isArray(metadata);
  const frameValue = present
    ? Object.entries(metadata as Record<string, unknown>).find(
        ([key]) => key.toLowerCase() === "x-codex-turn-metadata",
      )?.[1]
    : undefined;
  const effectiveValue = headerValue(input.headers, "x-codex-turn-metadata");
  const headerSessionKey = sessionKeyFromHeaders(input.headers, undefined);
  const promptCacheKey = boundedSessionKey(input.promptCacheKey);
  emitRouterProtocolTrace(input.sink, {
    requestId: input.requestId,
    transport: "websocket-http",
    ...(input.route === undefined ? {} : { route: input.route }),
    requestKind: input.requestKind,
    phase: "accepted",
    clientMetadataPresent: present,
    turnMetadataProjection:
      frameValue !== undefined
        ? boundedHeaderValue(frameValue) === null
          ? "rejected-frame"
          : "frame"
        : effectiveValue === undefined
          ? "none"
          : "handshake",
    turnMetadataSize:
      frameValue === undefined
        ? "absent"
        : typeof frameValue === "string" && frameValue.length <= 8_192
          ? "le-8k"
          : "gt-8k",
    clientRequestKind: metadataRequestKind(frameValue),
    effectiveRequestKind: metadataRequestKind(effectiveValue),
    turnMetadataContinuity: input.turnMetadataContinuity,
    previousResponseIdPresent: input.previousResponseIdPresent,
    inputPresent: input.inputPresent,
    sessionKeySource:
      headerSessionKey !== undefined
        ? "header"
        : promptCacheKey === undefined
          ? "none"
          : "prompt-cache-key",
    ...(headerSessionKey === undefined || promptCacheKey === undefined
      ? {}
      : { sessionKeyMatchesPromptCacheKey: headerSessionKey === promptCacheKey }),
    responsesLite: headerValue(input.headers, "x-openai-internal-codex-responses-lite") === "true",
    ...(input.streamBeforeInput === undefined
      ? {}
      : { streamBeforeInput: input.streamBeforeInput }),
  });
}

function parseCreate(payload: string): ParseCreateResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return "invalid-json";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return "invalid-envelope";
  const record = parsed as Record<string, unknown>;
  if (!Object.hasOwn(record, "type")) return "missing-message-type";
  if (record["type"] !== "response.create") return "unexpected-message-type";
  if (record["stream_id"] !== undefined) return "unsupported-stream-id";
  return {
    body: {
      ...Object.fromEntries(
        Object.entries(record).filter(
          ([key, value]) =>
            key !== "type" &&
            key !== "client_metadata" &&
            key !== "background" &&
            !(key === "previous_response_id" && value === null),
        ),
      ),
      stream: true,
    },
    headers: clientMetadataHeaders(record["client_metadata"]),
    clientMetadata: record["client_metadata"],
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
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const finish = (result: IteratorResult<T> | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onAbort = () => finish(null);
    signal.addEventListener("abort", onAbort, { once: true });
    operation().then(
      (result) => finish(result),
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error instanceof Error ? error : new Error("Upstream stream read failed"));
      },
    );
  });
}

async function* chunks(body: ProxyBody, signal: AbortSignal): AsyncGenerator<Uint8Array | string> {
  if (typeof body === "string" || body instanceof Uint8Array) {
    if (!signal.aborted) yield body;
    return;
  }
  if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    try {
      while (true) {
        const next = await nextOrAborted(() => reader.read(), signal);
        if (next === null || next.done || next.value === undefined) return;
        yield next.value;
      }
    } finally {
      if (signal.aborted) {
        void reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {
          // A hostile source may keep its pending read; cancellation must still settle the bridge.
        }
      } else {
        reader.releaseLock();
      }
    }
  } else {
    const iterator = (body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]();
    try {
      while (true) {
        const next = await nextOrAborted(() => iterator.next(), signal);
        if (next === null || next.done) return;
        yield next.value;
      }
    } finally {
      if (signal.aborted && iterator.return !== undefined) {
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
  let streamBytes = 0;
  let streamEvents = 0;
  const emitStreamBoundary = (
    streamEnd: NonNullable<RouterProtocolTraceEvent["streamEnd"]>,
    eventType: string,
    failureCode?: string,
  ): void => {
    emitRouterProtocolTrace(protocolTrace, {
      requestId,
      transport: "websocket-http",
      requestKind: "generation",
      phase: "terminal",
      eventType,
      ...(failureCode === undefined ? {} : { failureCode }),
      streamEnd,
      streamBytes,
      streamEvents,
      terminalObserved,
    });
  };
  const observeTerminal = (event: unknown): void => {
    if (typeof event !== "object" || event === null || Array.isArray(event)) return;
    const type = (event as Record<string, unknown>)["type"];
    terminalObserved ||=
      type === "response.completed" ||
      type === "response.failed" ||
      type === "response.incomplete" ||
      type === "error";
  };
  try {
    for await (const chunk of chunks(body, connection.signal)) {
      if (connection.signal.aborted) {
        emitStreamBoundary(
          "cancelled",
          "stream-cancelled",
          requestCancellationReason(connection.signal),
        );
        return;
      }
      streamBytes +=
        typeof chunk === "string" ? Buffer.byteLength(chunk, "utf8") : chunk.byteLength;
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
            throwInvalidUpstreamEvent(
              protocolTrace,
              requestId,
              "Upstream event exceeded its limit",
            );
          }
          const event = parseProtocolPayload(payload, protocolTrace, requestId);
          observeTerminal(event);
          emitProtocolEvent(protocolTrace, requestId, event);
          await connection.sendText(payload);
          streamEvents += 1;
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
      await connection.sendText(finalPayload);
      streamEvents += 1;
    }
    emitStreamBoundary(
      "eof",
      terminalObserved ? "stream-terminal-eof" : "stream-closed-before-terminal",
    );
    if (!terminalObserved && !connection.signal.aborted) {
      throw new StreamClosedBeforeTerminalError();
    }
  } catch (error) {
    if (terminalObserved) {
      emitStreamBoundary(
        "error",
        "stream-terminal-read-error-ignored",
        "terminal-already-observed",
      );
      return;
    }
    if (!(error instanceof StreamClosedBeforeTerminalError)) {
      emitStreamBoundary(
        connection.signal.aborted ? "cancelled" : "error",
        connection.signal.aborted ? "stream-cancelled" : "stream-read-error",
        connection.signal.aborted ? requestCancellationReason(connection.signal) : undefined,
      );
    }
    throw error;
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

function errorPayload(code: string, status: number, parameter?: string): string {
  // Match Codex's own stale-anchor wording without forwarding provider text.
  // The structured code, not this message, carries the retry signal.
  const message =
    code === "previous_response_not_found"
      ? "Previous response was not found. Retrying the full request."
      : "Request could not be completed";
  return JSON.stringify({
    type: "error",
    status,
    error: {
      type: "invalid_request_error",
      code,
      ...(parameter === undefined ? {} : { param: parameter }),
      message,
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
  parameter?: string,
): Promise<boolean> {
  if (connection.signal.aborted) return false;
  const written = await connection.sendText(errorPayload(code, status, parameter)).then(
    () => true,
    () => false,
  );
  await connection.close(1011, "request failed").catch(() => undefined);
  return written;
}

class StreamClosedBeforeTerminalError extends Error {
  public constructor() {
    super("stream_closed_before_terminal");
    this.name = "StreamClosedBeforeTerminalError";
  }
}

function boundedError(body: ProxyBody | undefined): { code: string | null; parameter?: string } {
  if (body === undefined || (typeof body !== "string" && !(body instanceof Uint8Array))) {
    return { code: null };
  }
  const text = typeof body === "string" ? body : new TextDecoder().decode(body);
  if (Buffer.byteLength(text, "utf8") > 64 * 1_024) return { code: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { code: null };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { code: null };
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
    return { code: "previous_response_not_found", parameter: "previous_response_id" };
  }
  if (typeof value !== "string" || value.length === 0 || value.length > 128) return { code: null };
  const normalized = value
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "")
    .slice(0, 64);
  return {
    code: normalized.length > 0 ? normalized : null,
    ...(normalized === "previous_response_not_found" && error["param"] === "previous_response_id"
      ? { parameter: "previous_response_id" }
      : {}),
  };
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
  const previousTurnMetadata = new WeakMap<LoopbackWebSocketConnection, string>();
  return async (connection, incomingPayload) => {
    const route = connection.route ?? "responses";
    const requestId = createRequestId();
    const rejectLocalRequest = async (stage: LocalRequestRejection["stage"], reason: string) => {
      const messageType =
        typeof incomingPayload === "string" ? safeMessageType(incomingPayload) : undefined;
      if (typeof incomingPayload === "string") {
        try {
          options.onSensitiveLocalMessage?.({
            requestId,
            transport: "websocket-http",
            route,
            stage,
            reason,
            ...(messageType === undefined ? {} : { messageType }),
            ingressBytes: Buffer.byteLength(incomingPayload, "utf8"),
            storage: "memory",
            complete: true,
            rawBodyText: incomingPayload,
            rawBodyBase64: Buffer.from(incomingPayload, "utf8").toString("base64"),
          });
        } catch {
          // Forensic capture must never affect request routing.
        }
      }
      const written = await sendTerminalError(connection, "invalid_request", 400);
      emitRouterProtocolTrace(options.protocolTrace, {
        requestId,
        transport: "websocket-http",
        route,
        requestKind: "unknown",
        phase: "terminal",
        eventType: written
          ? "router.downstream-error-written"
          : "router.downstream-error-unwritten",
        localRequestRejection: {
          stage,
          reason,
          ...(messageType === undefined ? {} : { messageType }),
          ingressBytes:
            typeof incomingPayload === "string"
              ? Buffer.byteLength(incomingPayload, "utf8")
              : incomingPayload.byteLength,
          storage: typeof incomingPayload === "string" ? "memory" : incomingPayload.storage,
        },
      });
    };
    let payload: string;
    if (typeof incomingPayload === "string") {
      payload = incomingPayload;
      if (isNativePrewarm(payload) && route === "responses") {
        if (options.nativePrewarm === undefined) {
          await sendTerminalError(connection, "native_prewarm_unavailable", 503);
          return;
        }
        await options.nativePrewarm(connection, payload, requestId);
        return;
      }
    } else {
      let prepared: ReplayableJsonBody | undefined;
      let stage: LocalRequestRejection["stage"] = "prepare-body";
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
        stage = "materialize-body";
        const materialized = await materializeReplayableJsonBody(prepared);
        stage = "prepare-request";
        const body = materialized ?? prepared;
        const promptCacheKey = isReplayableJsonBody(body)
          ? body.metadata.promptCacheKey
          : body["prompt_cache_key"];
        const requestHeaders = mergedHeaders(
          connection,
          clientMetadataHeaders(converted.clientMetadata),
        );
        const sessionKey = sessionKeyFromHeaders(requestHeaders, promptCacheKey);
        const effectiveTurnMetadata = headerValue(requestHeaders, "x-codex-turn-metadata");
        traceCreateConversion({
          sink: options.protocolTrace,
          requestId,
          route,
          requestKind: converted.requestKind,
          clientMetadata: converted.clientMetadata,
          headers: requestHeaders,
          promptCacheKey,
          streamBeforeInput: converted.streamBeforeInput,
          turnMetadataContinuity: turnMetadataContinuity(
            previousTurnMetadata.get(connection),
            effectiveTurnMetadata,
          ),
          previousResponseIdPresent: previousResponseIdPresent(body),
          inputPresent: Object.hasOwn(body, "input"),
        });
        if (effectiveTurnMetadata !== undefined)
          previousTurnMetadata.set(connection, effectiveTurnMetadata);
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
            bodyByteLength: prepared.byteLength,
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
            error instanceof StreamClosedBeforeTerminalError
              ? "stream_closed_before_terminal"
              : "invalid_upstream_event",
          );
        }
        return;
      } catch (error) {
        await rejectLocalRequest(stage, localBodyErrorReason(error));
        return;
      } finally {
        await prepared?.dispose();
        await incomingPayload.dispose();
      }
    }
    const parsed = parseCreate(payload);
    if (parsed === "unsupported-stream-id") {
      await sendTerminalError(connection, "unsupported_stream_id", 400);
      return;
    }
    if (typeof parsed === "string") {
      await rejectLocalRequest("parse-message", parsed);
      return;
    }
    const requestHeaders = mergedHeaders(connection, parsed.headers);
    const sessionKey = sessionKeyFromHeaders(requestHeaders, parsed.body["prompt_cache_key"]);
    const bodyKeys = Object.keys(parsed.body);
    const effectiveTurnMetadata = headerValue(requestHeaders, "x-codex-turn-metadata");
    traceCreateConversion({
      sink: options.protocolTrace,
      requestId,
      route,
      requestKind: parsed.requestKind,
      clientMetadata: parsed.clientMetadata,
      headers: requestHeaders,
      promptCacheKey: parsed.body["prompt_cache_key"],
      streamBeforeInput: bodyKeys.includes("input")
        ? bodyKeys.indexOf("stream") < bodyKeys.indexOf("input")
        : undefined,
      turnMetadataContinuity: turnMetadataContinuity(
        previousTurnMetadata.get(connection),
        effectiveTurnMetadata,
      ),
      previousResponseIdPresent: previousResponseIdPresent(parsed.body),
      inputPresent: bodyKeys.includes("input"),
    });
    if (effectiveTurnMetadata !== undefined)
      previousTurnMetadata.set(connection, effectiveTurnMetadata);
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
        bodyByteLength: Buffer.byteLength(payload, "utf8"),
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
        error instanceof StreamClosedBeforeTerminalError
          ? "stream_closed_before_terminal"
          : "invalid_upstream_event",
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
  response: {
    readonly status: number;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: ProxyBody;
  },
  maxEventBytes: number,
  requestId: string,
  protocolTrace: RouterProtocolTraceSink | undefined,
): Promise<void> {
  if (response.status < 200 || response.status >= 300 || response.body === undefined) {
    const typed = boundedError(response.body);
    const code = downstreamErrorCode(response.status, typed.code);
    const status = response.status >= 100 && response.status <= 599 ? response.status : 502;
    const written = await sendTerminalError(connection, code, status, typed.parameter);
    // The account pipeline has already finalized its request aggregate. The
    // sink records this late boundary witness separately, not as another response.
    emitRouterProtocolTrace(protocolTrace, {
      requestId,
      transport: "websocket-http",
      requestKind: "generation",
      phase: "terminal",
      eventType: written ? "router.downstream-error-written" : "router.downstream-error-unwritten",
      upstreamStatus: status,
      upstreamErrorCode: code,
      ...(typed.parameter === undefined ? {} : { upstreamErrorParam: typed.parameter }),
    });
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
}
