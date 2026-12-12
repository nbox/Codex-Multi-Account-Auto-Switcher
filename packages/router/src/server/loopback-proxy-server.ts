import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { PassThrough, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";

import type { AccountId } from "@codex-switcher/core";
import {
  emitRouterProtocolTrace,
  type RouterProtocolTraceSink,
  type RouterTraceRequestKind,
} from "../diagnostics/protocol-trace.js";
import {
  CODEX_BACKEND_BASE_PATH,
  codexStreamingRouteForLocalPath,
  codexUnsupportedRouteForLocalPath,
  codexUnaryRouteForLocalPath,
  type CodexStreamingRouteId,
  type CodexUnsupportedRouteId,
  type CodexUnaryRouteId,
} from "../protocol/codex-unary-route.js";

import {
  AdmissionRejectedError,
  WorkAdmissionController,
  type AdmissionLease,
  type AdmissionMetrics,
} from "../admission/admission-controller.js";
import {
  DEFAULT_MAX_INGRESS_BODY_BYTES,
  isReplayableJsonBody,
  materializeReplayableJsonBody,
  ReplayableJsonBodyWriter,
  SpoolCapacityError,
  type ReplayableJsonBody,
} from "../body/replayable-json-body.js";
import { isSafeUpstreamResponseHeader } from "../upstream/response-headers.js";
import { isSafeUpstreamRequestHeader } from "../upstream/request-headers.js";
import {
  isLoopbackAddress,
  type LoopbackHost,
  type LoopbackServerState,
  type LoopbackServerStatus,
} from "./loopback-health-server.js";
import {
  CODEX_SWITCHER_ONE_RUN_HEADER,
  resolveOneRunAccountPin,
  type OneRunAccountPinResolver,
} from "./one-run-pin.js";
import { requestAbortReason } from "../transport/request-cancellation.js";
import type { RecoveryAdmissionPort } from "../admission/recovery-admission.js";

const DEFAULT_MAX_BODY_BYTES = DEFAULT_MAX_INGRESS_BODY_BYTES;
const DEFAULT_BODY_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_BODY_PREPARATION_IDLE_TIMEOUT_MS = 120_000;
const MAX_CLIENT_TOKEN_BYTES = 4 * 1024;
const MAX_SESSION_KEY_LENGTH = 256;
const SESSION_KEY_HEADERS = [
  "x-codex-session-id",
  "session-id",
  "session_id",
  "x-codex-conversation-id",
  "x-codex-parent-thread-id",
  "thread-id",
] as const;

export interface LocalClientTokenVerifier {
  verify(token: string): boolean | Promise<boolean>;
}

export interface ProxyModel {
  readonly id: string;
  readonly object?: "model";
  readonly owned_by?: string;
  readonly [key: string]: unknown;
}

export interface ProxyModelsResponse {
  readonly object: "list";
  readonly data: readonly ProxyModel[];
  readonly models?: readonly Readonly<Record<string, unknown>>[];
  readonly [key: string]: unknown;
}

export interface ProxyModelsRequest {
  readonly clientVersion?: string;
  readonly oneRunAccountId?: AccountId;
}

export interface ResponsesProxyRequest {
  readonly requestId: string;
  readonly body: ProxyRequestBody;
  /** Original UTF-8 JSON size before optional materialization. */
  readonly bodyByteLength?: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly transport?: "http" | "websocket-http";
  readonly requestKind?: RouterTraceRequestKind;
  /** Exact provider-relative backend route; omitted means regular responses. */
  readonly route?: CodexStreamingRouteId;
  readonly sessionKey?: string;
  readonly oneRunAccountId?: AccountId;
  readonly signal: AbortSignal;
  readonly recoveryAdmission?: RecoveryAdmissionPort;
}

export interface UnaryProxyRequest {
  readonly requestId: string;
  readonly route: CodexUnaryRouteId;
  readonly requestKind: RouterTraceRequestKind;
  readonly body: ProxyRequestBody;
  readonly headers: Readonly<Record<string, string>>;
  readonly sessionKey?: string;
  readonly oneRunAccountId?: AccountId;
  readonly signal: AbortSignal;
  readonly recoveryAdmission?: RecoveryAdmissionPort;
}

export type ProxyRequestBody = Record<string, unknown> | ReplayableJsonBody;

export type ProxyBody =
  Uint8Array | string | AsyncIterable<Uint8Array | string> | ReadableStream<Uint8Array>;

export interface ResponsesProxyResponse {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: ProxyBody;
  /** Cancels only this upstream response attempt without aborting the client request. */
  readonly cancel?: (reason?: unknown) => void | Promise<void>;
}

export interface RequestBodyEvent {
  readonly transport: "http" | "websocket";
  readonly outcome: "spooled" | "rejected";
  readonly ingressBytes?: number;
  readonly forwardedBytes?: number;
  readonly storage?: ReplayableJsonBody["storage"];
  readonly reasonCode?: string;
  readonly requestId?: string;
  readonly durationMs?: number;
  readonly phase?: "upload" | "prepare";
  readonly status?: number;
  readonly storageFailure?: "disk_headroom" | "spool_budget" | "disk_full" | "disk_quota";
  readonly storageCapacity?: {
    readonly availableBytes: number;
    readonly requestedBytes: number;
    readonly headroomBytes: number;
    readonly pendingBytes: number;
  };
}

export interface LocalRouteRejectionEvent {
  readonly route:
    | "health"
    | "v1-health"
    | "models"
    | CodexStreamingRouteId
    | CodexUnsupportedRouteId
    | CodexUnaryRouteId
    | "unknown";
  readonly method: string;
  readonly status: 401 | 404 | 405 | 426 | 501;
  readonly reasonCode:
    "invalid_client" | "not_found" | "method_not_allowed" | "upgrade_required" | "unsupported";
  readonly requestId?: string;
  readonly durationMs: number;
}

/** Bounded metadata only: never include the request URL, headers, body, or account identity. */
export interface LocalAdmissionRejectionEvent {
  readonly transport: "http" | "websocket";
  readonly route: CodexStreamingRouteId | CodexUnaryRouteId | "unknown";
  readonly status: 429 | 503;
  readonly reasonCode: "queue-full" | "timed-out" | "shutting-down" | "connection-limit";
  readonly active: number;
  readonly queued: number;
  readonly maxActive: number;
  readonly maxQueued: number;
  readonly connections?: number;
  readonly maxConnections?: number;
}

export interface LoopbackProxyServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly maxBodyBytes?: number;
  readonly bodyIdleTimeoutMs?: number;
  /** Bounds stalls in local processing, never total upload or provider response time. */
  readonly bodyPreparationIdleTimeoutMs?: number;
  readonly admission?: WorkAdmissionController;
  readonly clientTokenVerifier?: LocalClientTokenVerifier;
  /**
   * Dedicated local capability header. When set, native Authorization is
   * ignored so a signed-in Codex client can retain its own identity.
   */
  readonly clientTokenHeader?: string;
  /** Optional diagnostic admission for the exact trusted native UI bearer. */
  readonly nativeBearerVerifier?: LocalClientTokenVerifier;
  readonly oneRunAccountPinResolver?: OneRunAccountPinResolver;
  /**
   * When false, a native WebSocket handshake must be told to fall back to
   * HTTP instead of receiving a misleading 405 from the HTTP route.
   */
  readonly webSocketResponses?: boolean;
  readonly onRequestBodyEvent?: (event: RequestBodyEvent) => void;
  readonly onLocalRouteRejection?: (event: LocalRouteRejectionEvent) => void;
  readonly onLocalAdmissionRejection?: (event: LocalAdmissionRejectionEvent) => void;
  readonly protocolTrace?: RouterProtocolTraceSink;
  readonly models?: (request: ProxyModelsRequest) => Promise<ProxyModelsResponse>;
  readonly responses?: (request: ResponsesProxyRequest) => Promise<ResponsesProxyResponse>;
  readonly unary?: (request: UnaryProxyRequest) => Promise<ResponsesProxyResponse>;
}

export function createConstantTimeTokenVerifier(expectedToken: string): LocalClientTokenVerifier {
  const expected = Buffer.from(expectedToken, "utf8");
  if (expected.length === 0 || expected.length > MAX_CLIENT_TOKEN_BYTES) {
    throw new TypeError("Local client token must be non-empty and bounded");
  }
  return {
    verify(token) {
      const candidate = Buffer.from(token, "utf8");
      return candidate.length === expected.length && timingSafeEqual(candidate, expected);
    },
  };
}

function validateHost(host: string): asserts host is LoopbackHost {
  if (host !== "127.0.0.1" && host !== "::1") {
    throw new Error("Loopback proxy host must be 127.0.0.1 or ::1");
  }
}

function validatePort(port: number): void {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("Loopback proxy port must be an integer from 0 through 65535");
  }
}

function boundedBodyLimit(value: number | undefined): number {
  const selected = value ?? DEFAULT_MAX_BODY_BYTES;
  if (
    !Number.isSafeInteger(selected) ||
    selected < 1 ||
    selected > DEFAULT_MAX_INGRESS_BODY_BYTES
  ) {
    throw new RangeError("Proxy body limit must be between 1 byte and 512 MiB");
  }
  return selected;
}

function sendJson(
  response: ServerResponse,
  status: number,
  payload: object,
  requestId?: string,
): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
    ...(requestId === undefined ? {} : { "x-request-id": requestId }),
  });
  response.end(body);
}

function sendError(
  response: ServerResponse,
  status: number,
  code: string,
  requestId?: string,
  message = "Request could not be completed",
): void {
  sendJson(
    response,
    status,
    {
      error: { code, message },
    },
    requestId,
  );
}

function headerValue(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

function bearerToken(request: IncomingMessage): string | undefined {
  if (
    request.rawHeaders.filter(
      (value, index) => index % 2 === 0 && value.toLowerCase() === "authorization",
    ).length !== 1
  )
    return undefined;
  const authorization = headerValue(request, "authorization");
  if (authorization === undefined || !/^Bearer [^\s]+$/u.test(authorization)) return undefined;
  const token = authorization.slice("Bearer ".length);
  const bytes = Buffer.byteLength(token, "utf8");
  return bytes > 0 && bytes <= MAX_CLIENT_TOKEN_BYTES ? token : undefined;
}

export function validateClientTokenHeader(name: string): void {
  if (
    name !== name.toLowerCase() ||
    name.length === 0 ||
    name.length > 128 ||
    !/^[a-z0-9!#$%&'*+.^_`|~-]+$/u.test(name) ||
    name === "authorization"
  ) {
    throw new TypeError("Local client token header must be a bounded lowercase HTTP token");
  }
}

export function clientToken(
  request: IncomingMessage,
  dedicatedHeader: string | undefined,
): string | undefined {
  if (dedicatedHeader === undefined) return bearerToken(request);
  let matches = 0;
  let value: string | undefined;
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index]?.toLowerCase() !== dedicatedHeader) continue;
    matches += 1;
    value = request.rawHeaders[index + 1];
  }
  if (matches !== 1 || value === undefined) return undefined;
  const bytes = Buffer.byteLength(value, "utf8");
  return bytes > 0 &&
    bytes <= MAX_CLIENT_TOKEN_BYTES &&
    value.trim() === value &&
    !/[\u0000-\u0020\u007f]/u.test(value)
    ? value
    : undefined;
}

/** A supplied local header never falls back to native auth, even when invalid. */
export async function verifyLocalClient(
  request: IncomingMessage,
  verifier: LocalClientTokenVerifier | undefined,
  dedicatedHeader?: string,
  nativeBearerVerifier?: LocalClientTokenVerifier,
): Promise<boolean> {
  const hasDedicatedHeader =
    dedicatedHeader !== undefined &&
    request.rawHeaders.some(
      (value, index) => index % 2 === 0 && value.toLowerCase() === dedicatedHeader,
    );
  const native =
    dedicatedHeader !== undefined && !hasDedicatedHeader && nativeBearerVerifier !== undefined;
  const token = clientToken(request, native ? undefined : dedicatedHeader);
  if (token === undefined) return false;
  try {
    return (await (native ? nativeBearerVerifier : verifier)?.verify(token)) === true;
  } catch {
    return false;
  }
}

export function selectSafeUpstreamRequestHeaders(
  request: IncomingMessage,
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const [name, rawValue] of Object.entries(request.headers)) {
    const normalized = name.toLowerCase();
    if (!isSafeUpstreamRequestHeader(normalized) || typeof rawValue !== "string") continue;
    if (rawValue.length > 8_192 || /[\u0000-\u0008\u000a-\u001f\u007f]/u.test(rawValue)) {
      continue;
    }
    result[normalized] = rawValue;
  }
  return result;
}

function normalizeSessionKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_SESSION_KEY_LENGTH ? trimmed : undefined;
}

function sessionKey(request: IncomingMessage, body: ProxyRequestBody): string | undefined {
  for (const headerName of SESSION_KEY_HEADERS) {
    const value = normalizeSessionKey(headerValue(request, headerName));
    if (value !== undefined) return value;
  }
  return normalizeSessionKey(
    isReplayableJsonBody(body) ? body.metadata.promptCacheKey : body["prompt_cache_key"],
  );
}

function clientVersion(request: IncomingMessage): string | undefined {
  const parsed = new URL(request.url ?? "/", "http://localhost");
  const values = parsed.searchParams.getAll("client_version");
  if (values.length > 1) throw new Error("invalid-query");
  if (values.length === 0 || values[0] === "") return undefined;
  if (values[0] === undefined || values[0].length > 128) throw new Error("invalid-query");
  return values[0];
}

function bodyStorageFailure(error: unknown): RequestBodyEvent["storageFailure"] {
  if (!(error instanceof Error)) return undefined;
  if (error.message === "spool-capacity-exhausted") return "disk_headroom";
  if (error.message === "spool-budget-exhausted") return "spool_budget";
  if ("code" in error && error.code === "ENOSPC") return "disk_full";
  if ("code" in error && error.code === "EDQUOT") return "disk_quota";
  return undefined;
}

function bodyStorageErrorMessage(
  failure: NonNullable<RequestBodyEvent["storageFailure"]>,
  capacity?: RequestBodyEvent["storageCapacity"],
): string {
  const context = "Switcher could not buffer the request in local temporary storage.";
  switch (failure) {
    case "spool_budget":
      return `${context} The temporary storage limit is in use. Wait for other requests to finish, then try again.`;
    case "disk_quota":
      return `${context} The system disk quota was reached. Free space in that quota, then try again.`;
    case "disk_headroom":
      if (
        capacity !== undefined &&
        capacity.pendingBytes > 0 &&
        capacity.availableBytes - capacity.headroomBytes >= capacity.requestedBytes
      ) {
        return `${context} Other writes are using the remaining disk space. Wait for them to finish or free disk space, then try again.`;
      }
      return `${context} Free disk space, then try again.`;
    default:
      return `${context} Free disk space, then try again.`;
  }
}

async function readJsonBody(
  request: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
  onLocalWork: (active: boolean) => void,
): Promise<{
  readonly body: ProxyRequestBody;
  readonly byteLength: number;
  readonly ingressByteLength: number;
  readonly storage: ReplayableJsonBody["storage"];
}> {
  const contentType = headerValue(request, "content-type")?.toLowerCase();
  if (contentType === undefined || !contentType.startsWith("application/json")) {
    throw new Error("content-type-unsupported");
  }
  const contentLength = headerValue(request, "content-length");
  if (contentLength !== undefined) {
    const declared = Number(contentLength);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes) {
      throw new Error("body-too-large");
    }
  }
  const contentEncoding = headerValue(request, "content-encoding")?.toLowerCase();
  if (
    contentEncoding !== undefined &&
    contentEncoding !== "identity" &&
    contentEncoding !== "zstd"
  ) {
    throw new Error("encoding-unsupported");
  }
  const { replayable, ingressByteLength } = await collectHttpJsonBody(
    request,
    contentEncoding === "zstd",
    maxBytes,
    signal,
    onLocalWork,
  );
  onLocalWork(true);
  try {
    signal.throwIfAborted();
    const materialized = await materializeReplayableJsonBody(replayable, undefined, () => {
      signal.throwIfAborted();
      onLocalWork(true);
    });
    if (materialized === null) {
      return {
        body: replayable,
        byteLength: replayable.byteLength,
        ingressByteLength,
        storage: replayable.storage,
      };
    }
    const result = {
      body: materialized,
      byteLength: replayable.byteLength,
      ingressByteLength,
      storage: replayable.storage,
    };
    await replayable.dispose();
    return result;
  } catch (error) {
    await replayable.dispose();
    throw error;
  }
}

async function collectHttpJsonBody(
  request: IncomingMessage,
  compressed: boolean,
  maxBytes: number,
  signal: AbortSignal,
  onLocalWork: (active: boolean) => void,
): Promise<{ readonly replayable: ReplayableJsonBody; readonly ingressByteLength: number }> {
  const writer = new ReplayableJsonBodyWriter({
    maxBytes,
    signal,
    onSpoolProgress: () => onLocalWork(true),
  });
  // Pipeline may destroy its inputs on failure. Keep ownership of the HTTP
  // socket here so a decoder or disk error can be sent to the client first.
  const input = new PassThrough();
  let ingressByteLength = 0;
  const ingressLimit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      ingressByteLength += chunk.byteLength;
      callback(
        ingressByteLength > maxBytes ? new Error("body-too-large") : null,
        ingressByteLength > maxBytes ? undefined : chunk,
      );
    },
  });
  let pendingWrite: Promise<void> | undefined;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      onLocalWork(true);
      pendingWrite = writer.write(chunk);
      void pendingWrite.then(
        () => {
          onLocalWork(false);
          callback(writer.byteLength > maxBytes ? new Error("body-too-large") : undefined);
        },
        (error: unknown) =>
          callback(error instanceof Error ? error : new Error("local-body-write-failed")),
      );
    },
  });
  const drained = compressed
    ? pipeline(input, ingressLimit, createZstdDecompress(), sink, { signal })
    : pipeline(input, ingressLimit, sink, { signal });
  request.pipe(input);
  try {
    await drained;
    onLocalWork(true);
    return { replayable: await writer.finish(), ingressByteLength };
  } catch (error) {
    request.unpipe(input);
    // Pipeline cancellation may settle before a filesystem write does. Do not
    // close the file or release its reservation underneath that operation.
    await pendingWrite?.catch(() => undefined);
    await writer.abort();
    if (signal.aborted) throw signal.reason;
    if (
      compressed &&
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      (error.code.startsWith("Z_") ||
        error.code.startsWith("ZSTD_") ||
        error.code.startsWith("ERR_ZSTD"))
    ) {
      throw new Error("invalid-compressed-body", { cause: error });
    }
    throw error;
  }
}

function safeResponseHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const normalized = name.toLowerCase();
    if (isSafeUpstreamResponseHeader(normalized) && value.length <= 8_192) {
      result[normalized] = value;
    }
  }
  return result;
}

function clientClosedError(): Error {
  return new Error("client-closed");
}

function awaitWithAbort<T>(operation: () => Promise<T> | T, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(clientClosedError());
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const finishResolve = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => finishReject(clientClosedError());
    signal.addEventListener("abort", onAbort, { once: true });
    let result: Promise<T> | T;
    try {
      result = operation();
    } catch (error) {
      finishReject(error instanceof Error ? error : new Error("operation-failed"));
      return;
    }
    Promise.resolve(result).then(
      (value) => finishResolve(value),
      (error: unknown) =>
        finishReject(error instanceof Error ? error : new Error("operation-failed")),
    );
  });
}

async function writeChunk(
  response: ServerResponse,
  chunk: Uint8Array | string,
  signal: AbortSignal,
): Promise<void> {
  if (response.destroyed || signal.aborted) throw clientClosedError();
  if (response.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      response.off("drain", onDrain);
      response.off("close", onClose);
      response.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error === undefined) resolve();
      else reject(error);
    };
    const onDrain = () => finish();
    const onClose = () => finish(clientClosedError());
    const onError = () => finish(clientClosedError());
    const onAbort = () => finish(clientClosedError());
    response.once("drain", onDrain);
    response.once("close", onClose);
    response.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    if (response.destroyed || signal.aborted) onAbort();
  });
}

async function writeBody(
  response: ServerResponse,
  body: ProxyBody | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw clientClosedError();
  if (body === undefined) {
    response.end();
    return;
  }
  if (body instanceof Uint8Array || typeof body === "string") {
    await writeChunk(response, body, signal);
    response.end();
    return;
  }
  if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    try {
      while (true) {
        const next = await awaitWithAbort(() => reader.read(), signal);
        if (next.done) break;
        await writeChunk(response, next.value, signal);
      }
    } finally {
      if (signal.aborted) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    response.end();
    return;
  }
  const iterator = (body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]();
  try {
    while (true) {
      const next = await awaitWithAbort(() => iterator.next(), signal);
      if (next.done) break;
      await writeChunk(response, next.value, signal);
    }
  } finally {
    if (signal.aborted && iterator.return !== undefined) {
      void Promise.resolve(iterator.return()).catch(() => undefined);
    }
  }
  response.end();
}

function statusCode(value: number): number {
  return Number.isInteger(value) && value >= 100 && value <= 599 ? value : 502;
}

/**
 * Minimal loopback-only Codex-compatible HTTP boundary.
 *
 * The server owns route/auth/body/backpressure policy, while account selection
 * and upstream credential injection stay behind the injected response handler.
 */
export class LoopbackProxyServer {
  readonly name = "loopback-proxy-server";
  readonly #host: LoopbackHost;
  readonly #port: number;
  readonly #maxBodyBytes: number;
  readonly #bodyIdleTimeoutMs: number;
  readonly #bodyPreparationIdleTimeoutMs: number;
  readonly #admission: WorkAdmissionController;
  readonly #tokenVerifier: LocalClientTokenVerifier | undefined;
  readonly #clientTokenHeader: string | undefined;
  readonly #nativeBearerVerifier: LocalClientTokenVerifier | undefined;
  readonly #oneRunAccountPinResolver: OneRunAccountPinResolver | undefined;
  readonly #webSocketResponses: boolean;
  readonly #onRequestBodyEvent: ((event: RequestBodyEvent) => void) | undefined;
  readonly #onLocalRouteRejection: ((event: LocalRouteRejectionEvent) => void) | undefined;
  readonly #onLocalAdmissionRejection: ((event: LocalAdmissionRejectionEvent) => void) | undefined;
  readonly #protocolTrace: RouterProtocolTraceSink | undefined;
  readonly #models: ((request: ProxyModelsRequest) => Promise<ProxyModelsResponse>) | undefined;
  readonly #responses:
    ((request: ResponsesProxyRequest) => Promise<ResponsesProxyResponse>) | undefined;
  readonly #unary: ((request: UnaryProxyRequest) => Promise<ResponsesProxyResponse>) | undefined;
  #server: Server | undefined;
  #state: LoopbackServerState = "stopped";
  #errorCode: string | null = null;

  public constructor(options: LoopbackProxyServerOptions = {}) {
    const host = options.host ?? "127.0.0.1";
    const port = options.port ?? 0;
    validateHost(host);
    validatePort(port);
    this.#host = host;
    this.#port = port;
    this.#maxBodyBytes = boundedBodyLimit(options.maxBodyBytes);
    this.#bodyIdleTimeoutMs = options.bodyIdleTimeoutMs ?? DEFAULT_BODY_IDLE_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(this.#bodyIdleTimeoutMs) ||
      this.#bodyIdleTimeoutMs < 1 ||
      this.#bodyIdleTimeoutMs > 2_147_483_647
    ) {
      throw new RangeError("Invalid request body idle timeout");
    }
    this.#bodyPreparationIdleTimeoutMs =
      options.bodyPreparationIdleTimeoutMs ?? DEFAULT_BODY_PREPARATION_IDLE_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(this.#bodyPreparationIdleTimeoutMs) ||
      this.#bodyPreparationIdleTimeoutMs < 1 ||
      this.#bodyPreparationIdleTimeoutMs > 2_147_483_647
    ) {
      throw new RangeError("Invalid request body preparation idle timeout");
    }
    this.#admission = options.admission ?? new WorkAdmissionController();
    this.#tokenVerifier = options.clientTokenVerifier;
    if (options.clientTokenHeader !== undefined) {
      validateClientTokenHeader(options.clientTokenHeader);
    }
    this.#clientTokenHeader = options.clientTokenHeader;
    this.#nativeBearerVerifier = options.nativeBearerVerifier;
    this.#oneRunAccountPinResolver = options.oneRunAccountPinResolver;
    this.#webSocketResponses = options.webSocketResponses ?? true;
    this.#onRequestBodyEvent = options.onRequestBodyEvent;
    this.#onLocalRouteRejection = options.onLocalRouteRejection;
    this.#onLocalAdmissionRejection = options.onLocalAdmissionRejection;
    this.#protocolTrace = options.protocolTrace;
    this.#models = options.models;
    this.#responses = options.responses;
    this.#unary = options.unary;
  }

  public get status(): LoopbackServerStatus {
    const address = this.#server?.address();
    return {
      state: this.#state,
      address:
        address && typeof address !== "string" ? { host: this.#host, port: address.port } : null,
      errorCode: this.#errorCode,
    };
  }

  public get admissionMetrics(): AdmissionMetrics {
    return this.#admission.metrics;
  }

  /**
   * Exposes the owned listener only so the package-level composite router can
   * attach the WebSocket upgrade boundary to the same loopback port.
   */
  public get sharedHttpServer(): Server | null {
    return this.#server ?? null;
  }

  public async start(): Promise<void> {
    if (this.#state !== "stopped") throw new Error(`Cannot start proxy from ${this.#state} state`);
    this.#state = "starting";
    this.#errorCode = null;
    const server = createServer(
      { headersTimeout: 10_000, requestTimeout: 0 },
      (request, response) => {
        void this.#handle(request, response).catch(() => {
          if (!response.headersSent) sendError(response, 500, "internal_error");
          else response.destroy();
        });
      },
    );
    server.keepAliveTimeout = 5_000;
    server.maxHeadersCount = 64;
    this.#server = server;
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);
        server.listen({ exclusive: true, host: this.#host, port: this.#port }, () => {
          server.off("error", onError);
          resolve();
        });
      });
      this.#state = "running";
    } catch (error) {
      this.#server = undefined;
      this.#state = "error";
      this.#errorCode = "LISTEN_FAILED";
      throw error;
    }
  }

  public async stop(): Promise<void> {
    const server = this.#server;
    if (server === undefined) {
      this.#state = "stopped";
      return;
    }
    if (this.#state !== "running" && this.#state !== "error") {
      throw new Error(`Cannot stop proxy from ${this.#state} state`);
    }
    this.#state = "stopping";
    const admissionDrain = this.#admission.shutdown();
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
      admissionDrain,
    ]);
    this.#server = undefined;
    this.#state = "stopped";
    this.#errorCode = null;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const startedAt = performance.now();
    const requestId = randomUUID();
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      sendError(response, 403, "loopback_required", requestId);
      return;
    }
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const streamingRoute = codexStreamingRouteForLocalPath(pathname);
    const unsupportedRoute = codexUnsupportedRouteForLocalPath(pathname);
    const unaryRoute = codexUnaryRouteForLocalPath(pathname);
    const protocolTrace = this.#protocolTrace;
    if (streamingRoute === "responses" && protocolTrace !== undefined) {
      const identity = {
        requestId,
        route: "responses",
        transport: "http",
        requestKind: "generation",
      } as const;
      emitRouterProtocolTrace(protocolTrace, { ...identity, phase: "ingress" });
      response.once("close", () => {
        emitRouterProtocolTrace(protocolTrace, {
          ...identity,
          phase: "downstream",
          eventType: response.writableFinished ? "http-finished" : "http-closed",
          ...(response.headersSent ? { downstreamStatus: response.statusCode } : {}),
          attemptDurationMs: Math.round(performance.now() - startedAt),
        });
      });
    }
    if (pathname === "/health") {
      if (request.method !== "GET") {
        response.setHeader("allow", "GET");
        sendError(response, 405, "method_not_allowed", requestId);
        this.#emitLocalRouteRejection({
          route: "health",
          method: request.method ?? "UNKNOWN",
          status: 405,
          reasonCode: "method_not_allowed",
          durationMs: performance.now() - startedAt,
        });
        return;
      }
      sendJson(response, 200, { status: "ok" }, requestId);
      return;
    }
    if (
      pathname !== `${CODEX_BACKEND_BASE_PATH}/health` &&
      pathname !== "/v1/health" &&
      pathname !== `${CODEX_BACKEND_BASE_PATH}/models` &&
      pathname !== "/v1/models" &&
      streamingRoute === null &&
      unsupportedRoute === null &&
      unaryRoute === null
    ) {
      sendError(response, 404, "not_found", requestId);
      this.#emitLocalRouteRejection({
        route: "unknown",
        method: request.method ?? "UNKNOWN",
        status: 404,
        reasonCode: "not_found",
        durationMs: performance.now() - startedAt,
      });
      return;
    }
    const authorized = await verifyLocalClient(
      request,
      this.#tokenVerifier,
      this.#clientTokenHeader,
      this.#nativeBearerVerifier,
    );
    if (!authorized) {
      sendError(response, 401, "invalid_client", requestId);
      this.#emitLocalRouteRejection({
        route: streamingRoute ?? unaryRoute?.id ?? unsupportedRoute ?? "unknown",
        method: request.method ?? "UNKNOWN",
        status: 401,
        reasonCode: "invalid_client",
        requestId,
        durationMs: performance.now() - startedAt,
      });
      return;
    }
    // The built-in Codex provider retries HTTP 5xx. Give it a terminal response
    // for ambiguous image operations rather than letting it submit a second job.
    const preventClientReplay =
      unaryRoute?.replayPolicy === "confirmed-rejection-only" &&
      this.#nativeBearerVerifier !== undefined &&
      this.#clientTokenHeader !== undefined &&
      request.headers[this.#clientTokenHeader] === undefined;
    if (pathname === "/v1/health" || pathname === `${CODEX_BACKEND_BASE_PATH}/health`) {
      if (request.method !== "GET") {
        response.setHeader("allow", "GET");
        sendError(response, 405, "method_not_allowed", requestId);
        this.#emitLocalRouteRejection({
          route: "v1-health",
          method: request.method ?? "UNKNOWN",
          status: 405,
          reasonCode: "method_not_allowed",
          durationMs: performance.now() - startedAt,
        });
        return;
      }
      sendJson(response, 200, { status: "ok", service: "codex-switcher-router" }, requestId);
      return;
    }
    const oneRunPin = await resolveOneRunAccountPin(
      request.headers[CODEX_SWITCHER_ONE_RUN_HEADER],
      this.#oneRunAccountPinResolver,
    );
    if (oneRunPin.status === "invalid") {
      sendError(response, 403, "invalid_one_run_pin", requestId);
      return;
    }
    const oneRunAccountId = oneRunPin.status === "resolved" ? oneRunPin.accountId : undefined;
    if (unsupportedRoute !== null) {
      if (request.method !== "POST") {
        response.setHeader("allow", "POST");
        sendError(response, 405, "method_not_allowed", requestId);
        this.#emitLocalRouteRejection({
          route: unsupportedRoute,
          method: request.method ?? "UNKNOWN",
          status: 405,
          reasonCode: "method_not_allowed",
          durationMs: performance.now() - startedAt,
        });
        return;
      }
      sendError(response, 501, "capability_not_supported", requestId);
      this.#emitLocalRouteRejection({
        route: unsupportedRoute,
        method: request.method ?? "UNKNOWN",
        status: 501,
        reasonCode: "unsupported",
        durationMs: performance.now() - startedAt,
      });
      return;
    }
    if (pathname === "/v1/models" || pathname === `${CODEX_BACKEND_BASE_PATH}/models`) {
      if (request.method !== "GET") {
        response.setHeader("allow", "GET");
        sendError(response, 405, "method_not_allowed", requestId);
        this.#emitLocalRouteRejection({
          route: "models",
          method: request.method ?? "UNKNOWN",
          status: 405,
          reasonCode: "method_not_allowed",
          durationMs: performance.now() - startedAt,
        });
        return;
      }
      let requestedClientVersion: string | undefined;
      try {
        requestedClientVersion = clientVersion(request);
      } catch {
        sendError(response, 400, "invalid_query", requestId);
        return;
      }
      try {
        const models =
          this.#models === undefined
            ? { object: "list" as const, data: [] }
            : await this.#models({
                ...(requestedClientVersion === undefined
                  ? {}
                  : { clientVersion: requestedClientVersion }),
                ...(oneRunAccountId === undefined ? {} : { oneRunAccountId }),
              });
        sendJson(response, 200, models, requestId);
      } catch {
        sendError(response, 502, "upstream_error", requestId);
      }
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      const websocketFallback =
        request.method === "GET" && streamingRoute === "responses" && !this.#webSocketResponses;
      const status = websocketFallback ? 426 : 405;
      const reasonCode = websocketFallback ? "upgrade_required" : "method_not_allowed";
      if (websocketFallback) response.setHeader("upgrade", "websocket");
      sendError(
        response,
        status,
        websocketFallback ? "upgrade_required" : "method_not_allowed",
        requestId,
      );
      this.#emitLocalRouteRejection({
        route: streamingRoute ?? unaryRoute?.id ?? "unknown",
        method: request.method ?? "UNKNOWN",
        status,
        reasonCode,
        durationMs: performance.now() - startedAt,
      });
      return;
    }
    const controller = new AbortController();
    const abortRequest = () =>
      controller.abort(requestAbortReason("downstream-http-request-aborted"));
    const abortResponse = () =>
      controller.abort(requestAbortReason("downstream-http-connection-closed"));
    request.once("aborted", abortRequest);
    response.once("close", abortResponse);
    let admissionLease: AdmissionLease | undefined;
    let recoveryParked = false;
    let recoveryFinished = false;
    const recoveryAdmission: RecoveryAdmissionPort = {
      pause: () => {
        if (recoveryFinished || admissionLease === undefined || recoveryParked) return false;
        if (!this.#admission.park()) return false;
        admissionLease.release();
        admissionLease = undefined;
        recoveryParked = true;
        return true;
      },
      resume: async (signal) => {
        if (recoveryFinished || !recoveryParked || admissionLease !== undefined) return;
        const resumeSignal =
          signal === undefined ? controller.signal : AbortSignal.any([controller.signal, signal]);
        try {
          const resumedLease = await this.#admission.acquire({
            requestId,
            signal: resumeSignal,
          });
          if (recoveryFinished || resumeSignal.aborted) {
            resumedLease.release();
            throw resumeSignal.reason ?? new DOMException("Request finished", "AbortError");
          }
          admissionLease = resumedLease;
        } finally {
          if (recoveryParked) {
            this.#admission.unpark();
            recoveryParked = false;
          }
        }
      },
    };
    let requestBody: ProxyRequestBody | undefined;
    try {
      admissionLease = await this.#admission.acquire({
        requestId,
        signal: controller.signal,
      });
      // Large loopback uploads may legitimately exceed a total reception deadline.
      // Bound inactivity only while receiving bytes, never while awaiting a response.
      const socket = request.socket;
      const previousTimeout = socket.timeout ?? 0;
      const bodyStartedAt = performance.now();
      let monitoringUpload = !request.complete;
      let preparationTimer: NodeJS.Timeout | undefined;
      let localWork = false;
      let backpressured = false;
      const stopUploadMonitor = () => {
        if (!monitoringUpload) return;
        monitoringUpload = false;
        request.off("timeout", onBodyTimeout);
        response.off("timeout", onResponseTimeout);
        if (!socket.destroyed) socket.setTimeout(previousTimeout);
      };
      const rejectBody = (
        status: number,
        reasonCode: string,
        phase: NonNullable<RequestBodyEvent["phase"]>,
        storage?: Pick<RequestBodyEvent, "storageFailure" | "storageCapacity">,
      ) => {
        if (controller.signal.aborted || response.destroyed || response.writableEnded) return;
        this.#emitRequestBodyEvent({
          transport: "http",
          outcome: "rejected",
          reasonCode,
          phase,
          status,
          ...storage,
          requestId,
          durationMs: performance.now() - bodyStartedAt,
        });
        if (!request.complete) {
          response.setHeader("connection", "close");
          const closeInput = () => {
            response.off("finish", closeInput);
            response.off("close", closeInput);
            request.destroy();
          };
          response.once("finish", closeInput);
          response.once("close", closeInput);
        }
        const message =
          storage?.storageFailure !== undefined
            ? bodyStorageErrorMessage(storage.storageFailure, storage.storageCapacity)
            : reasonCode === "request_body_preparation_timeout"
              ? "Switcher stopped waiting for local request preparation. The request was not sent to the provider."
              : undefined;
        sendError(response, status, reasonCode, requestId, message);
        controller.abort(requestAbortReason("downstream-http-request-aborted"));
      };
      const updatePreparationMonitor = () => {
        if (controller.signal.aborted) return;
        if (request.complete) stopUploadMonitor();
        if (request.complete || localWork || backpressured) {
          if (preparationTimer === undefined) {
            preparationTimer = setTimeout(
              () => rejectBody(503, "request_body_preparation_timeout", "prepare"),
              this.#bodyPreparationIdleTimeoutMs,
            ).unref();
          } else {
            preparationTimer.refresh();
          }
        } else if (preparationTimer !== undefined) {
          clearTimeout(preparationTimer);
          preparationTimer = undefined;
          if (monitoringUpload) request.setTimeout(this.#bodyIdleTimeoutMs);
        }
      };
      const onBodyTimeout = () => {
        if (request.complete) updatePreparationMonitor();
        else if (!localWork && !backpressured)
          rejectBody(408, "request_body_idle_timeout", "upload");
      };
      const onResponseTimeout = () => {
        if (request.complete) updatePreparationMonitor();
      };
      const onPause = () => {
        backpressured = true;
        updatePreparationMonitor();
      };
      const onResume = () => {
        backpressured = false;
        updatePreparationMonitor();
      };
      request.once("end", updatePreparationMonitor);
      request.on("pause", onPause);
      request.on("resume", onResume);
      if (monitoringUpload) {
        request.on("timeout", onBodyTimeout);
        response.on("timeout", onResponseTimeout);
        request.setTimeout(this.#bodyIdleTimeoutMs);
      }
      let preparedBody: Awaited<ReturnType<typeof readJsonBody>>;
      try {
        preparedBody = await readJsonBody(
          request,
          this.#maxBodyBytes,
          controller.signal,
          (active) => {
            localWork = active;
            updatePreparationMonitor();
          },
        );
      } catch (error) {
        const storageFailure = bodyStorageFailure(error);
        const reason = error instanceof Error ? error.message : "";
        if (storageFailure !== undefined)
          rejectBody(507, "insufficient_local_storage", "prepare", {
            storageFailure,
            ...(error instanceof SpoolCapacityError
              ? {
                  storageCapacity: {
                    availableBytes: error.availableBytes,
                    requestedBytes: error.requestedBytes,
                    headroomBytes: error.headroomBytes,
                    pendingBytes: error.pendingBytes,
                  },
                }
              : {}),
          });
        else if (reason === "body-too-large") rejectBody(400, "payload_too_large", "prepare");
        else if (reason === "encoding-unsupported")
          rejectBody(415, "encoding_unsupported", "prepare");
        else if (reason === "content-type-unsupported")
          rejectBody(415, "content_type_unsupported", "prepare");
        else if (reason === "invalid-compressed-body")
          rejectBody(400, "invalid_compressed_body", "prepare");
        else if (reason === "invalid-json" || reason === "empty-body")
          rejectBody(400, "invalid_json", "prepare");
        else rejectBody(500, "request_body_preparation_failed", "prepare");
        return;
      } finally {
        stopUploadMonitor();
        clearTimeout(preparationTimer);
        request.off("end", updatePreparationMonitor);
        request.off("pause", onPause);
        request.off("resume", onResume);
      }
      const body = preparedBody.body;
      requestBody = body;
      if (controller.signal.aborted || response.destroyed) return;
      if (preparedBody.storage === "file") {
        this.#emitRequestBodyEvent({
          transport: "http",
          outcome: "spooled",
          ingressBytes: preparedBody.ingressByteLength,
          forwardedBytes: preparedBody.byteLength,
          storage: preparedBody.storage,
          phase: "prepare",
          requestId,
          durationMs: performance.now() - bodyStartedAt,
        });
      }
      if (streamingRoute !== null && this.#responses === undefined) {
        sendError(response, 503, "proxy_unavailable", requestId);
        return;
      }
      if (unaryRoute !== null && this.#unary === undefined) {
        sendError(response, 503, "proxy_unavailable", requestId);
        return;
      }
      const requestSessionKey = sessionKey(request, body);
      const upstream = await awaitWithAbort(() => {
        const common = {
          requestId,
          body,
          bodyByteLength: preparedBody.byteLength,
          headers: selectSafeUpstreamRequestHeaders(request),
          ...(requestSessionKey === undefined ? {} : { sessionKey: requestSessionKey }),
          ...(oneRunAccountId === undefined ? {} : { oneRunAccountId }),
          signal: controller.signal,
          recoveryAdmission,
        };
        if (unaryRoute !== null) {
          return (
            this.#unary?.({
              ...common,
              route: unaryRoute.id,
              requestKind: unaryRoute.requestKind,
            }) ?? Promise.reject(new Error("proxy_unavailable"))
          );
        }
        return (
          this.#responses?.({
            ...common,
            ...(streamingRoute === null || streamingRoute === "responses"
              ? {}
              : { route: streamingRoute }),
          }) ?? Promise.reject(new Error("proxy_unavailable"))
        );
      }, controller.signal);
      if (controller.signal.aborted || response.destroyed) return;
      const headers = safeResponseHeaders(upstream.headers);
      headers["x-request-id"] = requestId;
      const downstreamStatus = statusCode(upstream.status);
      response.writeHead(
        preventClientReplay && downstreamStatus >= 500 ? 409 : downstreamStatus,
        headers,
      );
      await writeBody(response, upstream.body, controller.signal);
    } catch (error) {
      if (controller.signal.aborted || response.destroyed) return;
      if (error instanceof AdmissionRejectedError) {
        if (error.code !== "cancelled") {
          const metrics = this.#admission.metrics;
          try {
            this.#onLocalAdmissionRejection?.({
              transport: "http",
              route: streamingRoute ?? unaryRoute?.id ?? "unknown",
              status: error.code === "shutting-down" ? 503 : 429,
              reasonCode: error.code,
              active: metrics.active,
              queued: metrics.queued,
              maxActive: metrics.maxActive,
              maxQueued: metrics.maxQueued,
            });
          } catch {
            // Diagnostics must not replace the admission response.
          }
        }
        const code =
          error.code === "queue-full"
            ? "admission_queue_full"
            : error.code === "timed-out"
              ? "admission_timeout"
              : "router_stopping";
        sendError(response, error.code === "shutting-down" ? 503 : 429, code, requestId);
        return;
      }
      if (response.headersSent) response.destroy();
      else if (preventClientReplay) {
        sendError(response, 409, "ambiguous_upstream_result", requestId);
      } else sendError(response, 502, "upstream_error", requestId);
    } finally {
      recoveryFinished = true;
      if (requestBody !== undefined && isReplayableJsonBody(requestBody)) {
        await requestBody.dispose();
      }
      if (recoveryParked) {
        this.#admission.unpark();
        recoveryParked = false;
      }
      admissionLease?.release();
      request.off("aborted", abortRequest);
      response.off("close", abortResponse);
    }
  }

  #emitRequestBodyEvent(event: RequestBodyEvent): void {
    try {
      this.#onRequestBodyEvent?.(event);
    } catch {
      // Diagnostics must never affect request routing.
    }
  }

  #emitLocalRouteRejection(event: LocalRouteRejectionEvent): void {
    try {
      this.#onLocalRouteRejection?.({
        ...event,
        method: /^[A-Z]{1,16}$/u.test(event.method) ? event.method : "UNKNOWN",
        durationMs: Math.round(Math.max(0, event.durationMs) * 100) / 100,
      });
    } catch {
      // Diagnostics must never affect request routing.
    }
  }
}
