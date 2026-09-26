import type {
  AccountWebSocketUpstreamConnection,
  AccountWebSocketUpstreamMessage,
  AccountWebSocketUpstreamPort,
  AccountWebSocketUpstreamRequest,
} from "@codex-switcher/router";
import { WebSocket } from "undici";

import { buildAccountUpstreamHeaders } from "./account-upstream-headers.js";
import { UPSTREAM_RESPONSES_URL } from "./fetch-account-upstream.js";

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_RECEIVE_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;

type WebSocketFactory = (
  url: string,
  options: { readonly headers: Readonly<Record<string, string>> },
) => InstanceType<typeof WebSocket>;

function timeout(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 10 || value > MAX_TIMEOUT_MS) {
    throw new RangeError(`${name} must be between 10 ms and 120 seconds`);
  }
  return value;
}

function websocketEndpoint(endpoint: string): string {
  const parsed = new URL(endpoint);
  if (parsed.protocol === "https:") parsed.protocol = "wss:";
  else if (parsed.protocol === "http:") parsed.protocol = "ws:";
  if (parsed.protocol !== "wss:" && parsed.protocol !== "ws:") {
    throw new TypeError("Responses WebSocket endpoint must use HTTP(S) or WS(S)");
  }
  return parsed.toString();
}

function headerRecord(headers: Headers): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  headers.forEach((value, name) => {
    result[name] = value;
  });
  return result;
}

class UndiciAccountWebSocketConnection implements AccountWebSocketUpstreamConnection {
  readonly #socket: InstanceType<typeof WebSocket>;
  readonly #signal: AbortSignal;
  readonly #connectTimeoutMs: number;
  readonly #receiveTimeoutMs: number;
  readonly #messages: AccountWebSocketUpstreamMessage[] = [];
  readonly #waiters: Array<(message: AccountWebSocketUpstreamMessage) => void> = [];
  readonly #opened: Promise<void>;
  #settled = false;
  #closed = false;

  public constructor(
    socket: InstanceType<typeof WebSocket>,
    signal: AbortSignal,
    connectTimeoutMs: number,
    receiveTimeoutMs: number,
  ) {
    this.#socket = socket;
    this.#signal = signal;
    this.#connectTimeoutMs = connectTimeoutMs;
    this.#receiveTimeoutMs = receiveTimeoutMs;
    this.#opened = this.#waitForOpen();
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        this.#enqueue({ kind: "error", code: "upstream_binary_event" });
        return;
      }
      this.#enqueue({ kind: "text", text: event.data });
    });
    socket.addEventListener("error", () => {
      this.#enqueue({
        kind: "error",
        code: this.#settled ? "upstream_websocket_error" : "upstream_connect_failed",
      });
    });
    socket.addEventListener("close", (event) => {
      this.#closed = true;
      this.#enqueue({
        kind: "close",
        code: Number.isInteger(event.code) ? event.code : null,
      });
    });
    signal.addEventListener("abort", () => this.#abort(), { once: true });
    if (signal.aborted) this.#abort();
  }

  public opened(): Promise<void> {
    return this.#opened;
  }

  public async sendText(payload: string): Promise<void> {
    await this.#opened;
    if (this.#signal.aborted || this.#closed || this.#socket.readyState !== WebSocket.OPEN) {
      throw new Error("upstream-websocket-closed");
    }
    this.#socket.send(payload);
  }

  public async receive(): Promise<AccountWebSocketUpstreamMessage> {
    await this.#opened;
    const queued = this.#messages.shift();
    if (queued !== undefined) return queued;
    if (this.#signal.aborted) return { kind: "error", code: "request_cancelled" };
    if (this.#closed) return { kind: "close", code: null };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const index = this.#waiters.indexOf(deliver);
        if (index >= 0) this.#waiters.splice(index, 1);
        resolve({ kind: "error", code: "upstream_receive_timeout" });
      }, this.#receiveTimeoutMs);
      const deliver = (message: AccountWebSocketUpstreamMessage) => {
        clearTimeout(timer);
        resolve(message);
      };
      this.#waiters.push(deliver);
    });
  }

  public close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    if (
      this.#socket.readyState === WebSocket.CONNECTING ||
      this.#socket.readyState === WebSocket.OPEN
    ) {
      this.#socket.close(1000, "exchange complete");
    }
    return Promise.resolve();
  }

  async #waitForOpen(): Promise<void> {
    if (this.#signal.aborted) throw new Error("request-cancelled");
    if (this.#socket.readyState === WebSocket.OPEN) {
      this.#settled = true;
      return;
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => finish(new Error("upstream-connect-timeout")),
        this.#connectTimeoutMs,
      );
      const cleanup = () => {
        clearTimeout(timer);
        this.#socket.removeEventListener("open", onOpen);
        this.#socket.removeEventListener("error", onError);
        this.#socket.removeEventListener("close", onClose);
        this.#signal.removeEventListener("abort", onAbort);
      };
      const finish = (error?: Error) => {
        if (this.#settled) return;
        this.#settled = true;
        cleanup();
        if (error === undefined) resolve();
        else reject(error);
      };
      const onOpen = () => finish();
      const onError = () => finish(new Error("upstream-connect-failed"));
      const onClose = () => finish(new Error("upstream-closed-during-connect"));
      const onAbort = () => finish(new Error("request-cancelled"));
      this.#socket.addEventListener("open", onOpen, { once: true });
      this.#socket.addEventListener("error", onError, { once: true });
      this.#socket.addEventListener("close", onClose, { once: true });
      this.#signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  #enqueue(message: AccountWebSocketUpstreamMessage): void {
    const waiter = this.#waiters.shift();
    if (waiter === undefined) this.#messages.push(message);
    else waiter(message);
  }

  #abort(): void {
    if (
      this.#socket.readyState === WebSocket.CONNECTING ||
      this.#socket.readyState === WebSocket.OPEN
    ) {
      this.#socket.close(1000, "request cancelled");
    }
    this.#enqueue({ kind: "error", code: "request_cancelled" });
  }
}

/** Native selected-account WebSocket connector used only by verified prewarm exchanges. */
export class UndiciAccountWebSocketUpstream implements AccountWebSocketUpstreamPort {
  readonly #endpoint: string;
  readonly #connectTimeoutMs: number;
  readonly #receiveTimeoutMs: number;
  readonly #factory: WebSocketFactory;

  public constructor(
    endpoint = UPSTREAM_RESPONSES_URL,
    connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
    receiveTimeoutMs = DEFAULT_RECEIVE_TIMEOUT_MS,
    factory: WebSocketFactory = (url, options) => new WebSocket(url, options),
  ) {
    this.#endpoint = websocketEndpoint(endpoint);
    this.#connectTimeoutMs = timeout(connectTimeoutMs, "Connect timeout");
    this.#receiveTimeoutMs = timeout(receiveTimeoutMs, "Receive timeout");
    this.#factory = factory;
  }

  public async connect(
    request: AccountWebSocketUpstreamRequest,
  ): Promise<AccountWebSocketUpstreamConnection> {
    const socket = this.#factory(this.#endpoint, {
      headers: headerRecord(buildAccountUpstreamHeaders(request, "websocket")),
    });
    const connection = new UndiciAccountWebSocketConnection(
      socket,
      request.signal,
      this.#connectTimeoutMs,
      this.#receiveTimeoutMs,
    );
    try {
      await connection.opened();
      return connection;
    } catch (error) {
      try {
        await connection.close();
      } catch {
        // Keep the connect failure; closing a failed handshake is best effort.
      }
      throw error;
    }
  }
}
