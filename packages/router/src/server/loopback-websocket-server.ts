import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Socket } from "node:net";

import type { AccountId } from "@codex-switcher/core";
import type { RecoveryAdmissionPort } from "../admission/recovery-admission.js";
import {
  codexStreamingRouteForLocalPath,
  type CodexStreamingRouteId,
} from "../protocol/codex-unary-route.js";

import {
  AdmissionRejectedError,
  WorkAdmissionController,
  type AdmissionLease,
  type AdmissionMetrics,
} from "../admission/admission-controller.js";
import {
  DEFAULT_MAX_INGRESS_BODY_BYTES,
  DEFAULT_MEMORY_BODY_BYTES,
  ReplayableJsonBodyWriter,
  type ReplayableJsonBody,
} from "../body/replayable-json-body.js";
import {
  isLoopbackAddress,
  type LoopbackHost,
  type LoopbackServerState,
  type LoopbackServerStatus,
} from "./loopback-health-server.js";
import {
  verifyLocalClient,
  selectSafeUpstreamRequestHeaders,
  validateClientTokenHeader,
  type LocalClientTokenVerifier,
  type LocalAdmissionRejectionEvent,
  type RequestBodyEvent,
} from "./loopback-proxy-server.js";
import {
  CODEX_SWITCHER_ONE_RUN_HEADER,
  resolveOneRunAccountPin,
  type OneRunAccountPinResolver,
} from "./one-run-pin.js";
import { requestAbortReason, type RequestAbortCode } from "../transport/request-cancellation.js";

const DEFAULT_MAX_FRAME_BYTES = DEFAULT_MAX_INGRESS_BODY_BYTES;
const DEFAULT_MAX_BUFFERED_BYTES = 16 * 1024 * 1024;
const DEFAULT_PREPARE_TIMEOUT_MS = 10_000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 15_000;
const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_CONNECTIONS = 64;
const MAX_CONNECTIONS = 1_024;
const MAX_REASON_BYTES = 123;
const MAX_PENDING_MESSAGES = 32;
const CLOSE_FRAME_FLUSH_TIMEOUT_MS = 1_000;
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

class WebSocketFrameViolation extends Error {
  readonly closeCode: number;

  constructor(closeCode: number, message: string) {
    super(message);
    this.name = "WebSocketFrameViolation";
    this.closeCode = closeCode;
  }
}

interface QueuedFrame {
  readonly frame: Buffer;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

interface StreamingFrame {
  readonly mask: Buffer;
  readonly writer: ReplayableJsonBodyWriter;
  remaining: number;
  consumed: number;
}

export interface LoopbackWebSocketServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly path?: string;
  readonly paths?: readonly string[];
  readonly maxFrameBytes?: number;
  readonly maxBufferedBytes?: number;
  readonly prepareTimeoutMs?: number;
  readonly keepAliveIntervalMs?: number;
  readonly idleTimeoutMs?: number;
  /** Open sockets are bounded separately from work running on those sockets. */
  readonly maxConnections?: number;
  readonly timers?: WebSocketTimerPort;
  readonly admission?: WorkAdmissionController;
  readonly clientTokenVerifier: LocalClientTokenVerifier;
  /**
   * Dedicated local capability header. When set, native Authorization is
   * ignored so it cannot be confused with local router authentication.
   */
  readonly clientTokenHeader?: string;
  readonly nativeBearerVerifier?: LocalClientTokenVerifier;
  readonly oneRunAccountPinResolver?: OneRunAccountPinResolver;
  /** If omitted, an Origin header is rejected. An absent Origin remains valid for CLI clients. */
  readonly allowedOrigins?: readonly string[];
  readonly supportedProtocols?: readonly string[];
  /** Attach upgrades to an already-listening package-owned HTTP server. */
  readonly server?: Server;
  readonly onMessage?: (
    connection: LoopbackWebSocketConnection,
    payload: string | ReplayableJsonBody,
  ) => void | Promise<void>;
  readonly onRequestBodyEvent?: (event: RequestBodyEvent) => void;
  readonly onLocalAdmissionRejection?: (event: LocalAdmissionRejectionEvent) => void;
}

export interface WebSocketTimer {
  cancel(): void;
}

export interface WebSocketTimerPort {
  schedule(delayMs: number, callback: () => void): WebSocketTimer;
}

export interface LoopbackWebSocketConnection {
  readonly id: string;
  readonly remoteAddress: string;
  readonly signal: AbortSignal;
  readonly oneRunAccountId: AccountId | undefined;
  readonly upstreamHeaders: Readonly<Record<string, string>>;
  readonly route?: CodexStreamingRouteId;
  recoveryAdmission?: RecoveryAdmissionPort;
  sendText(payload: string): Promise<void>;
  close(code?: number, reason?: string): Promise<void>;
}

export interface LoopbackWebSocketStatus extends LoopbackServerStatus {
  readonly connections: number;
}

function validateHost(host: string): asserts host is LoopbackHost {
  if (host !== "127.0.0.1" && host !== "::1") {
    throw new Error("Loopback WebSocket host must be 127.0.0.1 or ::1");
  }
}

function validatePort(port: number): void {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("Loopback WebSocket port must be an integer from 0 through 65535");
  }
}

function boundedLimit(value: number | undefined, fallback: number, name: string): number {
  const selected = value ?? fallback;
  if (
    !Number.isSafeInteger(selected) ||
    selected < 125 ||
    selected > DEFAULT_MAX_INGRESS_BODY_BYTES
  ) {
    throw new RangeError(`${name} must be an integer from 125 bytes through 512 MiB`);
  }
  return selected;
}

function boundedTimeout(value: number | undefined, fallback: number, name: string): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > 120_000) {
    throw new RangeError(`${name} must be an integer from 1ms through 120s`);
  }
  return selected;
}

function boundedConnections(value: number | undefined): number {
  const selected = value ?? DEFAULT_MAX_CONNECTIONS;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > MAX_CONNECTIONS) {
    throw new RangeError(`WebSocket connection limit must be from 1 through ${MAX_CONNECTIONS}`);
  }
  return selected;
}

const SYSTEM_TIMER_PORT: WebSocketTimerPort = {
  schedule(delayMs, callback) {
    const handle = setTimeout(callback, delayMs);
    return { cancel: () => clearTimeout(handle) };
  },
};

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

function hasToken(value: string | undefined, expected: string): boolean {
  if (value === undefined) return false;
  return value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .includes(expected.toLowerCase());
}

function rejectUpgrade(socket: Socket, status: number, text: string): void {
  if (socket.destroyed) return;
  const body = `${text}\n`;
  socket.end(
    `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`,
  );
}

function websocketAccept(key: string): string {
  return createHash("sha1").update(`${key}${WEBSOCKET_GUID}`).digest("base64");
}

function parseProtocolOffer(value: string | undefined): readonly string[] {
  return value === undefined
    ? []
    : value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(item));
}

function encodeFrame(opcode: number, payload: Uint8Array): Buffer {
  const length = payload.byteLength;
  const header = length < 126 ? 2 : length <= 65_535 ? 4 : 10;
  const output = Buffer.allocUnsafe(header + length);
  output[0] = 0x80 | opcode;
  if (length < 126) {
    output[1] = length;
  } else if (length <= 65_535) {
    output[1] = 126;
    output.writeUInt16BE(length, 2);
  } else {
    output[1] = 127;
    output.writeUInt32BE(0, 2);
    output.writeUInt32BE(length, 6);
  }
  Buffer.from(payload).copy(output, header);
  return output;
}

function closePayload(code: number, reason: string): Buffer {
  const reasonBytes = Buffer.from(reason, "utf8").subarray(0, MAX_REASON_BYTES);
  const payload = Buffer.allocUnsafe(2 + reasonBytes.byteLength);
  payload.writeUInt16BE(code, 0);
  reasonBytes.copy(payload, 2);
  return payload;
}

function requestErrorPayload(status: number, code: string): string {
  return JSON.stringify({
    type: "error",
    status,
    error: {
      code,
      type: "invalid_request_error",
      message: "Request could not be completed",
    },
  });
}

class WebSocketConnection implements LoopbackWebSocketConnection {
  readonly id: string;
  readonly remoteAddress: string;
  readonly oneRunAccountId: AccountId | undefined;
  readonly upstreamHeaders: Readonly<Record<string, string>>;
  readonly route: CodexStreamingRouteId;
  recoveryAdmission?: RecoveryAdmissionPort;
  readonly #socket: Socket;
  readonly #maxFrameBytes: number;
  readonly #maxBufferedBytes: number;
  readonly #prepareTimeoutMs: number;
  readonly #keepAliveIntervalMs: number;
  readonly #idleTimeoutMs: number;
  readonly #timers: WebSocketTimerPort;
  readonly #onMessage:
    | ((
        connection: LoopbackWebSocketConnection,
        payload: string | ReplayableJsonBody,
      ) => void | Promise<void>)
    | undefined;
  readonly #onRequestBodyEvent: ((event: RequestBodyEvent) => void) | undefined;
  readonly #abortController = new AbortController();
  #buffer = Buffer.alloc(0);
  #streamingFrame: StreamingFrame | undefined;
  #receiveTail: Promise<void> = Promise.resolve();
  #fragmented: Buffer[] = [];
  #fragmentedBytes = 0;
  #fragmentedWriter: ReplayableJsonBodyWriter | undefined;
  #pendingMessages = 0;
  #messageTail: Promise<void> = Promise.resolve();
  readonly #outgoing: QueuedFrame[] = [];
  #outgoingBytes = 0;
  #writing = false;
  #closed = false;
  #prepared = false;
  #prepareTimer: WebSocketTimer | undefined;
  #keepAliveTimer: WebSocketTimer | undefined;
  #idleTimer: WebSocketTimer | undefined;
  #expectedPong: Buffer | undefined;
  #pingSequence = 0;

  constructor(
    socket: Socket,
    id: string,
    maxFrameBytes: number,
    maxBufferedBytes: number,
    prepareTimeoutMs: number,
    keepAliveIntervalMs: number,
    idleTimeoutMs: number,
    timers: WebSocketTimerPort,
    oneRunAccountId: AccountId | undefined,
    upstreamHeaders: Readonly<Record<string, string>>,
    route: CodexStreamingRouteId,
    onMessage:
      | ((
          connection: LoopbackWebSocketConnection,
          payload: string | ReplayableJsonBody,
        ) => void | Promise<void>)
      | undefined,
    onRequestBodyEvent: ((event: RequestBodyEvent) => void) | undefined,
  ) {
    this.#socket = socket;
    this.id = id;
    this.remoteAddress = socket.remoteAddress ?? "unknown";
    this.oneRunAccountId = oneRunAccountId;
    this.upstreamHeaders = upstreamHeaders;
    this.route = route;
    this.#maxFrameBytes = maxFrameBytes;
    this.#maxBufferedBytes = maxBufferedBytes;
    this.#prepareTimeoutMs = prepareTimeoutMs;
    this.#keepAliveIntervalMs = keepAliveIntervalMs;
    this.#idleTimeoutMs = idleTimeoutMs;
    this.#timers = timers;
    this.#onMessage = onMessage;
    this.#onRequestBodyEvent = onRequestBodyEvent;
    this.#prepareTimer = this.#timers.schedule(this.#prepareTimeoutMs, () => {
      if (!this.#prepared) void this.close(1008, "prepare timeout").catch(() => this.shutdown());
    });
    socket.on("data", (chunk: Buffer | string) => {
      socket.pause();
      const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      this.#receiveTail = this.#receiveTail
        .then(() => this.#receive(value))
        .catch((error: unknown) => this.#handleReceiveFailure(error))
        .finally(() => {
          if (!this.#closed && !socket.destroyed) socket.resume();
        });
    });
    socket.on("error", () => this.#terminate("downstream-websocket-transport-error"));
    socket.on("close", () => this.#terminate("downstream-websocket-transport-closed"));
    socket.on("end", () => this.#terminate("downstream-websocket-transport-closed"));
  }

  get signal(): AbortSignal {
    return this.#abortController.signal;
  }

  acceptInitialData(chunk: Buffer): void {
    if (chunk.byteLength > 0) {
      this.#socket.pause();
      this.#receiveTail = this.#receiveTail
        .then(() => this.#receive(chunk))
        .catch((error: unknown) => this.#handleReceiveFailure(error))
        .finally(() => {
          if (!this.#closed && !this.#socket.destroyed) this.#socket.resume();
        });
    }
  }

  async sendText(payload: string): Promise<void> {
    const encoded = Buffer.from(payload, "utf8");
    if (encoded.byteLength > this.#maxFrameBytes) {
      await this.close(1009, "message too large");
      throw new Error("WebSocket message exceeds configured limit");
    }
    await this.#enqueue(encodeFrame(0x1, encoded));
  }

  async close(
    code = 1000,
    reason = "",
    abortCode: RequestAbortCode = "router-websocket-close",
  ): Promise<void> {
    if (this.#closed) return;
    if (!Number.isInteger(code) || code < 1000 || code > 4999) {
      throw new RangeError("WebSocket close code is invalid");
    }
    const reasonBytes = Buffer.byteLength(reason, "utf8");
    if (reasonBytes > MAX_REASON_BYTES) throw new RangeError("WebSocket close reason is too long");
    await this.#closeWithFrame(encodeFrame(0x8, closePayload(code, reason)), abortCode);
  }

  async #closeWithFrame(frame: Buffer, abortCode: RequestAbortCode): Promise<void> {
    this.#closed = true;
    this.#cancelTimers();
    const flushed = this.#enqueue(frame);
    this.#abortController.abort(requestAbortReason(abortCode));
    const flushTimer = this.#timers.schedule(CLOSE_FRAME_FLUSH_TIMEOUT_MS, () => this.shutdown());
    try {
      await flushed;
    } finally {
      flushTimer.cancel();
      if (!this.#socket.destroyed && !this.#socket.writableEnded) this.#endSocket();
    }
  }

  shutdown(): void {
    this.#closed = true;
    this.#cancelTimers();
    this.#rejectOutgoing(new Error("WebSocket was shut down"));
    void this.#streamingFrame?.writer.abort();
    this.#streamingFrame = undefined;
    void this.#fragmentedWriter?.abort();
    this.#fragmentedWriter = undefined;
    if (!this.#socket.destroyed) this.#socket.destroy();
    if (!this.#abortController.signal.aborted) {
      this.#abortController.abort(requestAbortReason("router-websocket-shutdown"));
    }
  }

  #terminate(abortCode: RequestAbortCode): void {
    this.#closed = true;
    this.#cancelTimers();
    this.#rejectOutgoing(new Error("WebSocket was closed"));
    void this.#streamingFrame?.writer.abort();
    this.#streamingFrame = undefined;
    void this.#fragmentedWriter?.abort();
    this.#fragmentedWriter = undefined;
    if (!this.#socket.destroyed) this.#socket.destroy();
    if (!this.#abortController.signal.aborted) {
      this.#abortController.abort(requestAbortReason(abortCode));
    }
  }

  async #receive(chunk: Buffer): Promise<void> {
    if (this.#closed) return;
    let remainingChunk = chunk;
    if (this.#streamingFrame !== undefined) {
      remainingChunk = await this.#consumeStreamingFrame(remainingChunk);
      if (remainingChunk.byteLength === 0) return;
    }
    if (this.#buffer.byteLength + remainingChunk.byteLength > this.#maxBufferedBytes) {
      throw new WebSocketFrameViolation(1009, "buffer limit exceeded");
    }
    this.#buffer = Buffer.concat([this.#buffer, remainingChunk]);
    while (await this.#readFrame()) {
      if (this.#streamingFrame !== undefined || this.#buffer.byteLength === 0) return;
    }
  }

  async #readFrame(): Promise<boolean> {
    if (this.#buffer.byteLength < 2) return false;
    const first = this.#buffer[0];
    const second = this.#buffer[1];
    if (first === undefined || second === undefined) return false;
    const fin = (first & 0x80) !== 0;
    const rsv = first & 0x70;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;
    if (rsv !== 0 || !masked) throw new WebSocketFrameViolation(1002, "invalid frame flags");
    if (length === 126) {
      if (this.#buffer.byteLength < 4) return false;
      length = this.#buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (this.#buffer.byteLength < 10) return false;
      const high = this.#buffer.readUInt32BE(2);
      const low = this.#buffer.readUInt32BE(6);
      if (high !== 0 || low > this.#maxFrameBytes) {
        throw new WebSocketFrameViolation(1009, "frame too large");
      }
      length = low;
      offset = 10;
    }
    if (length > this.#maxFrameBytes) {
      throw new WebSocketFrameViolation(1009, "frame too large");
    }
    const isControl = opcode >= 0x8;
    if (isControl && (!fin || length > 125)) {
      throw new WebSocketFrameViolation(1002, "invalid control frame");
    }
    const frameBytes = offset + 4 + length;
    const payloadOffset = offset + 4;
    if (
      this.#buffer.byteLength < frameBytes &&
      length > this.#maxBufferedBytes &&
      opcode === 0x1 &&
      fin
    ) {
      const mask = Buffer.from(this.#buffer.subarray(offset, payloadOffset));
      const available = Buffer.from(this.#buffer.subarray(payloadOffset));
      this.#buffer = Buffer.alloc(0);
      this.#streamingFrame = {
        mask,
        writer: new ReplayableJsonBodyWriter({
          maxBytes: this.#maxFrameBytes,
          signal: this.#abortController.signal,
        }),
        remaining: length,
        consumed: 0,
      };
      const leftover = await this.#consumeStreamingFrame(available);
      if (leftover.byteLength > 0) this.#buffer = Buffer.from(leftover);
      return true;
    }
    if (this.#buffer.byteLength < frameBytes) return false;
    const mask = this.#buffer.subarray(offset, offset + 4);
    const payload = Buffer.from(this.#buffer.subarray(offset + 4, frameBytes));
    for (let index = 0; index < payload.length; index += 1) {
      const maskByte = mask[index % 4] ?? 0;
      payload[index] = (payload[index] ?? 0) ^ maskByte;
    }
    this.#buffer = this.#buffer.subarray(frameBytes);
    this.#touchActivity();
    if (opcode === 0x8) {
      void this.#handleClose(payload).catch(() => this.shutdown());
    } else if (opcode === 0x9) {
      void this.#enqueue(encodeFrame(0xa, payload)).catch(() => this.shutdown());
    } else if (opcode === 0xa) {
      if (
        this.#expectedPong !== undefined &&
        payload.byteLength === this.#expectedPong.byteLength &&
        timingSafeEqual(payload, this.#expectedPong)
      ) {
        this.#expectedPong = undefined;
      }
    } else if (opcode === 0x0) {
      if (this.#fragmented.length === 0 && this.#fragmentedWriter === undefined) {
        throw new WebSocketFrameViolation(1002, "unexpected continuation");
      }
      await this.#appendFragment(payload);
      if (fin) await this.#finishTextMessage();
    } else if (opcode === 0x1) {
      if (this.#fragmented.length !== 0 || this.#fragmentedWriter !== undefined) {
        throw new WebSocketFrameViolation(1002, "nested fragmented message");
      }
      if (fin) this.#dispatchText(payload);
      else await this.#appendFragment(payload);
    } else {
      throw new WebSocketFrameViolation(1003, "unsupported data frame");
    }
    return true;
  }

  async #consumeStreamingFrame(chunk: Buffer): Promise<Buffer> {
    const frame = this.#streamingFrame;
    if (frame === undefined) return chunk;
    const consumedNow = Math.min(frame.remaining, chunk.byteLength);
    if (consumedNow > 0) {
      const payload = Buffer.from(chunk.subarray(0, consumedNow));
      for (let index = 0; index < payload.length; index += 1) {
        const maskByte = frame.mask[(frame.consumed + index) % 4] ?? 0;
        payload[index] = (payload[index] ?? 0) ^ maskByte;
      }
      await frame.writer.write(payload);
      frame.consumed += consumedNow;
      frame.remaining -= consumedNow;
    }
    const leftover = chunk.subarray(consumedNow);
    if (frame.remaining !== 0) return leftover;
    this.#streamingFrame = undefined;
    const body = await frame.writer.finish();
    this.#touchActivity();
    this.#dispatchBody(body);
    return leftover;
  }

  async #appendFragment(payload: Buffer): Promise<void> {
    if (this.#fragmentedBytes + payload.byteLength > this.#maxFrameBytes) {
      throw new WebSocketFrameViolation(1009, "message too large");
    }
    this.#fragmentedBytes += payload.byteLength;
    if (
      this.#fragmentedWriter === undefined &&
      this.#fragmentedBytes <= Math.min(DEFAULT_MEMORY_BODY_BYTES, this.#maxBufferedBytes)
    ) {
      this.#fragmented.push(payload);
      return;
    }
    if (this.#fragmentedWriter === undefined) {
      this.#fragmentedWriter = new ReplayableJsonBodyWriter({
        maxBytes: this.#maxFrameBytes,
        signal: this.#abortController.signal,
      });
      for (const fragment of this.#fragmented) await this.#fragmentedWriter.write(fragment);
      this.#fragmented = [];
    }
    await this.#fragmentedWriter.write(payload);
  }

  async #finishTextMessage(): Promise<void> {
    if (this.#fragmentedWriter !== undefined) {
      const writer = this.#fragmentedWriter;
      this.#fragmentedWriter = undefined;
      this.#fragmentedBytes = 0;
      this.#dispatchBody(await writer.finish());
      return;
    }
    const payload = Buffer.concat(this.#fragmented, this.#fragmentedBytes);
    this.#fragmented = [];
    this.#fragmentedBytes = 0;
    this.#dispatchText(payload);
  }

  #dispatchText(payload: Buffer): void {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    } catch {
      throw new WebSocketFrameViolation(1007, "invalid utf8");
    }
    this.#dispatchBody(text);
  }

  #dispatchBody(payload: string | ReplayableJsonBody): void {
    if (!this.#prepared) {
      this.#prepared = true;
      this.#prepareTimer?.cancel();
      this.#prepareTimer = undefined;
      this.#armIdleTimeout();
      this.#armKeepAlive();
    }
    if (this.#onMessage === undefined) {
      if (typeof payload !== "string") void payload.dispose();
      return;
    }
    if (this.#pendingMessages >= MAX_PENDING_MESSAGES) {
      if (typeof payload !== "string") void payload.dispose();
      throw new WebSocketFrameViolation(1013, "message queue exhausted");
    }
    this.#pendingMessages += 1;
    this.#messageTail = this.#messageTail
      .then(() => {
        if (this.#abortController.signal.aborted) {
          if (typeof payload !== "string") return payload.dispose();
          return;
        }
        return this.#onMessage?.(this, payload);
      })
      .catch(() => this.close(1011, "handler failed"))
      .finally(() => {
        this.#pendingMessages -= 1;
      });
  }

  #touchActivity(): void {
    if (!this.#prepared || this.#closed) return;
    this.#armIdleTimeout();
  }

  async #handleReceiveFailure(error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : "";
    const payloadTooLarge =
      (error instanceof WebSocketFrameViolation && error.closeCode === 1009) ||
      message === "body-too-large";
    const storageUnavailable =
      message === "spool-capacity-exhausted" || message === "spool-budget-exhausted";
    const invalidJson = message === "invalid-json";
    if (payloadTooLarge || storageUnavailable || invalidJson) {
      const status = storageUnavailable ? 507 : 400;
      const reasonCode = storageUnavailable
        ? "insufficient_local_storage"
        : payloadTooLarge
          ? "payload_too_large"
          : "invalid_json";
      this.#emitRequestBodyEvent({
        transport: "websocket",
        outcome: "rejected",
        reasonCode,
      });
      try {
        await this.sendText(requestErrorPayload(status, reasonCode));
        await this.close(storageUnavailable ? 1013 : payloadTooLarge ? 1009 : 1007, reasonCode);
      } catch {
        this.shutdown();
      }
      return;
    }
    const closeCode = error instanceof WebSocketFrameViolation ? error.closeCode : 1002;
    await this.close(closeCode, "frame rejected").catch(() => this.shutdown());
  }

  #emitRequestBodyEvent(event: RequestBodyEvent): void {
    try {
      this.#onRequestBodyEvent?.(event);
    } catch {
      // Diagnostics must never affect request routing.
    }
  }

  #armIdleTimeout(): void {
    this.#idleTimer?.cancel();
    this.#idleTimer = this.#timers.schedule(this.#idleTimeoutMs, () => {
      this.#idleTimer = undefined;
      void this.close(1001, "idle timeout").catch(() => this.shutdown());
    });
  }

  #armKeepAlive(): void {
    this.#keepAliveTimer?.cancel();
    this.#keepAliveTimer = this.#timers.schedule(this.#keepAliveIntervalMs, () => {
      this.#keepAliveTimer = undefined;
      if (this.#closed) return;
      if (this.#expectedPong !== undefined) {
        void this.close(1001, "keepalive timeout").catch(() => this.shutdown());
        return;
      }
      const payload = Buffer.allocUnsafe(4);
      payload.writeUInt32BE(this.#pingSequence, 0);
      this.#pingSequence = (this.#pingSequence + 1) >>> 0;
      this.#expectedPong = payload;
      void this.#enqueue(encodeFrame(0x9, payload)).catch(() => this.shutdown());
      this.#armKeepAlive();
    });
  }

  #cancelTimers(): void {
    this.#prepareTimer?.cancel();
    this.#keepAliveTimer?.cancel();
    this.#idleTimer?.cancel();
    this.#prepareTimer = undefined;
    this.#keepAliveTimer = undefined;
    this.#idleTimer = undefined;
    this.#expectedPong = undefined;
  }

  async #handleClose(payload: Buffer): Promise<void> {
    if (payload.byteLength === 1) {
      await this.close(1002, "protocol error");
      return;
    }
    if (!this.#closed) {
      await this.#closeWithFrame(encodeFrame(0x8, payload), "downstream-websocket-close");
    }
  }

  #endSocket(finalFrame?: Buffer): void {
    if (this.#socket.destroyed) return;
    const destroyAfterFlush = () => {
      if (!this.#socket.destroyed) this.#socket.destroy();
    };
    this.#socket.once("finish", destroyAfterFlush);
    if (finalFrame === undefined) this.#socket.end();
    else this.#socket.end(finalFrame);
    if (this.#socket.writableFinished) destroyAfterFlush();
  }

  #enqueue(frame: Buffer): Promise<void> {
    if (this.#socket.destroyed) return Promise.reject(new Error("WebSocket is closed"));
    if (this.#outgoingBytes + frame.byteLength > this.#maxBufferedBytes) {
      const error = new Error("WebSocket output buffer exhausted");
      this.#failOutputBuffer(error);
      return Promise.reject(error);
    }
    return new Promise<void>((resolve, reject) => {
      this.#outgoing.push({ frame, resolve, reject });
      this.#outgoingBytes += frame.byteLength;
      if (!this.#writing) void this.#flush();
    });
  }

  async #flush(): Promise<void> {
    if (this.#writing) return;
    this.#writing = true;
    try {
      while (this.#outgoing.length > 0 && !this.#socket.destroyed) {
        const queued = this.#outgoing.shift();
        if (queued === undefined) continue;
        try {
          if (!this.#socket.write(queued.frame)) {
            await new Promise<void>((resolve, reject) => {
              const onDrain = () => {
                cleanup();
                resolve();
              };
              const onError = () => {
                cleanup();
                reject(new Error("WebSocket write failed"));
              };
              const onClose = () => {
                cleanup();
                reject(new Error("WebSocket closed before write drained"));
              };
              const cleanup = () => {
                this.#socket.off("drain", onDrain);
                this.#socket.off("error", onError);
                this.#socket.off("close", onClose);
              };
              this.#socket.once("drain", onDrain);
              this.#socket.once("error", onError);
              this.#socket.once("close", onClose);
            });
          }
          this.#outgoingBytes -= queued.frame.byteLength;
          queued.resolve();
        } catch (error: unknown) {
          this.#outgoingBytes -= queued.frame.byteLength;
          const writeError = error instanceof Error ? error : new Error("WebSocket write failed");
          queued.reject(writeError);
          this.#rejectOutgoing(writeError);
          this.shutdown();
          return;
        }
      }
    } finally {
      this.#writing = false;
    }
  }

  #rejectOutgoing(error: Error): void {
    for (const queued of this.#outgoing.splice(0)) {
      this.#outgoingBytes -= queued.frame.byteLength;
      queued.reject(error);
    }
  }

  #failOutputBuffer(error: Error): void {
    this.#rejectOutgoing(error);
    this.#closed = true;
    this.#cancelTimers();
    if (!this.#socket.destroyed) {
      this.#endSocket(encodeFrame(0x8, closePayload(1013, "output buffer exhausted")));
    }
    if (!this.#abortController.signal.aborted) {
      this.#abortController.abort(requestAbortReason("router-websocket-output-overflow"));
    }
  }
}

export class LoopbackWebSocketServer {
  readonly name = "loopback-websocket-server";
  readonly #host: LoopbackHost;
  readonly #port: number;
  readonly #paths: ReadonlySet<string>;
  readonly #maxFrameBytes: number;
  readonly #maxBufferedBytes: number;
  readonly #prepareTimeoutMs: number;
  readonly #keepAliveIntervalMs: number;
  readonly #idleTimeoutMs: number;
  readonly #timers: WebSocketTimerPort;
  readonly #admission: WorkAdmissionController;
  readonly #maxConnections: number;
  readonly #clientTokenVerifier: LocalClientTokenVerifier;
  readonly #clientTokenHeader: string | undefined;
  readonly #nativeBearerVerifier: LocalClientTokenVerifier | undefined;
  readonly #oneRunAccountPinResolver: OneRunAccountPinResolver | undefined;
  readonly #allowedOrigins: ReadonlySet<string>;
  readonly #supportedProtocols: readonly string[];
  readonly #onMessage: LoopbackWebSocketServerOptions["onMessage"];
  readonly #onRequestBodyEvent: LoopbackWebSocketServerOptions["onRequestBodyEvent"];
  readonly #onLocalAdmissionRejection: LoopbackWebSocketServerOptions["onLocalAdmissionRejection"];
  readonly #providedServer: Server | undefined;
  readonly #connections = new Map<string, WebSocketConnection>();
  #server: Server | undefined;
  #state: LoopbackServerState = "stopped";
  #errorCode: string | null = null;

  constructor(options: LoopbackWebSocketServerOptions) {
    const host = options.host ?? "127.0.0.1";
    const port = options.port ?? 0;
    validateHost(host);
    validatePort(port);
    const paths = [...(options.paths ?? (options.path === undefined ? [] : [options.path]))];
    if (paths.length === 0 || paths.some((path) => !path.startsWith("/") || path.includes("?"))) {
      throw new Error("WebSocket path must be an absolute path");
    }
    this.#host = host;
    this.#port = port;
    this.#paths = new Set(paths);
    this.#maxFrameBytes = boundedLimit(
      options.maxFrameBytes,
      DEFAULT_MAX_FRAME_BYTES,
      "WebSocket frame limit",
    );
    this.#maxBufferedBytes = boundedLimit(
      options.maxBufferedBytes,
      DEFAULT_MAX_BUFFERED_BYTES,
      "WebSocket buffered-byte limit",
    );
    this.#prepareTimeoutMs = boundedTimeout(
      options.prepareTimeoutMs,
      DEFAULT_PREPARE_TIMEOUT_MS,
      "WebSocket prepare timeout",
    );
    this.#keepAliveIntervalMs = boundedTimeout(
      options.keepAliveIntervalMs,
      DEFAULT_KEEPALIVE_INTERVAL_MS,
      "WebSocket keepalive interval",
    );
    this.#idleTimeoutMs = boundedTimeout(
      options.idleTimeoutMs,
      DEFAULT_IDLE_TIMEOUT_MS,
      "WebSocket idle timeout",
    );
    if (this.#idleTimeoutMs <= this.#keepAliveIntervalMs) {
      throw new RangeError("WebSocket idle timeout must be greater than the keepalive interval");
    }
    this.#timers = options.timers ?? SYSTEM_TIMER_PORT;
    this.#admission = options.admission ?? new WorkAdmissionController();
    this.#maxConnections = boundedConnections(options.maxConnections);
    this.#clientTokenVerifier = options.clientTokenVerifier;
    if (options.clientTokenHeader !== undefined) {
      validateClientTokenHeader(options.clientTokenHeader);
    }
    this.#clientTokenHeader = options.clientTokenHeader;
    this.#nativeBearerVerifier = options.nativeBearerVerifier;
    this.#oneRunAccountPinResolver = options.oneRunAccountPinResolver;
    this.#allowedOrigins = new Set(options.allowedOrigins ?? []);
    this.#supportedProtocols = options.supportedProtocols ?? [];
    const onMessage = options.onMessage;
    this.#onMessage =
      onMessage === undefined
        ? undefined
        : (connection, payload) => this.#handleAdmittedMessage(connection, payload, onMessage);
    this.#onRequestBodyEvent = options.onRequestBodyEvent;
    this.#onLocalAdmissionRejection = options.onLocalAdmissionRejection;
    this.#providedServer = options.server;
  }

  get status(): LoopbackWebSocketStatus {
    const address = this.#server?.address();
    return {
      state: this.#state,
      address:
        address && typeof address !== "string" ? { host: this.#host, port: address.port } : null,
      errorCode: this.#errorCode,
      connections: this.#connections.size,
    };
  }

  get admissionMetrics(): AdmissionMetrics {
    return this.#admission.metrics;
  }

  async #handleAdmittedMessage(
    connection: LoopbackWebSocketConnection,
    payload: string | ReplayableJsonBody,
    handler: NonNullable<LoopbackWebSocketServerOptions["onMessage"]>,
  ): Promise<void> {
    let lease: AdmissionLease;
    try {
      lease = await this.#admission.acquire({ requestId: randomUUID(), signal: connection.signal });
    } catch (error) {
      if (typeof payload !== "string") await payload.dispose().catch(() => undefined);
      if (!(error instanceof AdmissionRejectedError)) throw error;
      if (error.code === "cancelled" || connection.signal.aborted) return;
      const metrics = this.#admission.metrics;
      try {
        this.#onLocalAdmissionRejection?.({
          transport: "websocket",
          route: connection.route ?? "unknown",
          status: error.code === "shutting-down" ? 503 : 429,
          reasonCode: error.code,
          active: metrics.active,
          queued: metrics.queued,
          maxActive: metrics.maxActive,
          maxQueued: metrics.maxQueued,
        });
      } catch {
        // Diagnostics must not replace the admission rejection.
      }
      await connection
        .sendText(
          requestErrorPayload(
            error.code === "shutting-down" ? 503 : 429,
            error.code === "shutting-down" ? "router_stopping" : "admission_timeout",
          ),
        )
        .catch(() => undefined);
      await connection.close(1013, "router overloaded").catch(() => undefined);
      return;
    }
    let parked = false;
    let recoveryFinished = false;
    const recoveryAdmission: RecoveryAdmissionPort = {
      pause: () => {
        if (recoveryFinished || parked) return false;
        if (!this.#admission.park()) return false;
        lease.release();
        parked = true;
        return true;
      },
      resume: async (signal) => {
        if (recoveryFinished || !parked) return;
        const resumeSignal =
          signal === undefined ? connection.signal : AbortSignal.any([connection.signal, signal]);
        try {
          const resumedLease = await this.#admission.acquire({
            requestId: randomUUID(),
            signal: resumeSignal,
          });
          if (recoveryFinished || resumeSignal.aborted) {
            resumedLease.release();
            throw resumeSignal.reason ?? new DOMException("Request finished", "AbortError");
          }
          lease = resumedLease;
        } finally {
          if (parked) {
            this.#admission.unpark();
            parked = false;
          }
        }
      },
    };
    connection.recoveryAdmission = recoveryAdmission;
    const release = () => lease.release();
    connection.signal.addEventListener("abort", release, { once: true });
    try {
      if (!connection.signal.aborted) await handler(connection, payload);
      else if (typeof payload !== "string") await payload.dispose();
    } finally {
      recoveryFinished = true;
      connection.signal.removeEventListener("abort", release);
      if (parked) {
        this.#admission.unpark();
        parked = false;
      }
      delete connection.recoveryAdmission;
      release();
    }
  }

  async start(): Promise<void> {
    if (this.#state !== "stopped")
      throw new Error(`Cannot start WebSocket server from ${this.#state} state`);
    this.#state = "starting";
    this.#errorCode = null;
    const server =
      this.#providedServer ??
      createServer((_request, response) => {
        response.writeHead(426, { connection: "Upgrade", upgrade: "websocket" });
        response.end();
      });
    if (this.#providedServer === undefined) {
      server.headersTimeout = 10_000;
      server.requestTimeout = 15_000;
      server.maxHeadersCount = 64;
    } else if (!server.listening) {
      this.#state = "error";
      this.#errorCode = "LISTEN_FAILED";
      throw new Error("Shared HTTP server must be listening before WebSocket attachment");
    }
    server.on("upgrade", this.#handleUpgrade);
    this.#server = server;
    try {
      if (this.#providedServer !== undefined) {
        this.#state = "running";
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);
        server.listen({ exclusive: true, host: this.#host, port: this.#port }, () => {
          server.off("error", onError);
          resolve();
        });
      });
      this.#state = "running";
    } catch (error: unknown) {
      server.off("upgrade", this.#handleUpgrade);
      this.#server = undefined;
      this.#state = "error";
      this.#errorCode = "LISTEN_FAILED";
      throw error;
    }
  }

  async stop(): Promise<void> {
    const server = this.#server;
    if (!server) {
      this.#state = "stopped";
      return;
    }
    if (this.#state !== "running" && this.#state !== "error") {
      throw new Error(`Cannot stop WebSocket server from ${this.#state} state`);
    }
    this.#state = "stopping";
    const admissionDrain = this.#admission.shutdown();
    for (const connection of this.#connections.values()) connection.shutdown();
    server.off("upgrade", this.#handleUpgrade);
    if (this.#providedServer === undefined) {
      await Promise.all([
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        }),
        admissionDrain,
      ]);
    } else {
      await admissionDrain;
    }
    this.#server = undefined;
    this.#state = "stopped";
    this.#errorCode = null;
  }

  readonly #handleUpgrade = (request: IncomingMessage, socket: unknown, head: Buffer): void => {
    this.#upgrade(request, socket as Socket, head);
  };

  #upgrade(request: IncomingMessage, socket: Socket, head: Buffer): void {
    const requestUrl = new URL(request.url ?? "/", `http://${this.#host}`);
    if (!isLoopbackAddress(socket.remoteAddress) || !this.#paths.has(requestUrl.pathname)) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (
      request.method !== "GET" ||
      !hasToken(header(request, "connection"), "upgrade") ||
      header(request, "upgrade")?.toLowerCase() !== "websocket"
    ) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    const version = header(request, "sec-websocket-version");
    const key = header(request, "sec-websocket-key");
    if (version !== "13" || key === undefined || Buffer.from(key, "base64").byteLength !== 16) {
      rejectUpgrade(socket, 426, "Upgrade Required");
      return;
    }
    const origin = header(request, "origin");
    if (origin !== undefined && !this.#allowedOrigins.has(origin)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    socket.pause();
    void this.#completeUpgrade(request, socket, head, key);
  }

  async #completeUpgrade(
    request: IncomingMessage,
    socket: Socket,
    head: Buffer,
    key: string,
  ): Promise<void> {
    const verified = await verifyLocalClient(
      request,
      this.#clientTokenVerifier,
      this.#clientTokenHeader,
      this.#nativeBearerVerifier,
    );
    if (!verified || socket.destroyed) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    const oneRunPin = await resolveOneRunAccountPin(
      request.headers[CODEX_SWITCHER_ONE_RUN_HEADER],
      this.#oneRunAccountPinResolver,
    );
    if (oneRunPin.status === "invalid") {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    const oneRunAccountId = oneRunPin.status === "resolved" ? oneRunPin.accountId : undefined;
    const route = codexStreamingRouteForLocalPath(
      new URL(request.url ?? "/", `http://${this.#host}`).pathname,
    );
    if (route === null) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const selectedProtocol = this.#selectProtocol(header(request, "sec-websocket-protocol"));
    if (selectedProtocol === null) {
      rejectUpgrade(socket, 426, "Upgrade Required");
      return;
    }
    if (socket.destroyed || this.#state !== "running") {
      if (!socket.destroyed) rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    if (this.#connections.size >= this.#maxConnections) {
      const metrics = this.#admission.metrics;
      try {
        this.#onLocalAdmissionRejection?.({
          transport: "websocket",
          route,
          status: 503,
          reasonCode: "connection-limit",
          active: metrics.active,
          queued: metrics.queued,
          maxActive: metrics.maxActive,
          maxQueued: metrics.maxQueued,
          connections: this.#connections.size,
          maxConnections: this.#maxConnections,
        });
      } catch {
        // Diagnostics must not affect the connection limit.
      }
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    const id = randomUUID();
    try {
      const response = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${websocketAccept(key)}${selectedProtocol === undefined ? "" : `\r\nSec-WebSocket-Protocol: ${selectedProtocol}`}\r\n\r\n`;
      socket.write(response);
      const client = new WebSocketConnection(
        socket,
        id,
        this.#maxFrameBytes,
        this.#maxBufferedBytes,
        this.#prepareTimeoutMs,
        this.#keepAliveIntervalMs,
        this.#idleTimeoutMs,
        this.#timers,
        oneRunAccountId,
        selectSafeUpstreamRequestHeaders(request),
        route,
        this.#onMessage,
        this.#onRequestBodyEvent,
      );
      this.#connections.set(id, client);
      const release = () => {
        this.#connections.delete(id);
      };
      socket.once("close", release);
      socket.once("error", release);
      socket.once("end", release);
      client.signal.addEventListener("abort", release, { once: true });
      client.acceptInitialData(head);
      socket.resume();
    } catch {
      socket.destroy();
    }
  }

  #selectProtocol(value: string | undefined): string | undefined | null {
    const offered = parseProtocolOffer(value);
    if (offered.length === 0) return undefined;
    const selected = offered.find((protocol) => this.#supportedProtocols.includes(protocol));
    return selected ?? null;
  }
}
