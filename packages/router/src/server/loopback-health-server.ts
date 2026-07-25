import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export type LoopbackHost = "127.0.0.1" | "::1";
export type LoopbackServerState = "stopped" | "starting" | "running" | "stopping" | "error";

export interface LoopbackAddress {
  readonly host: LoopbackHost;
  readonly port: number;
}

export interface LoopbackServerStatus {
  readonly state: LoopbackServerState;
  readonly address: LoopbackAddress | null;
  readonly errorCode: string | null;
}

export interface LoopbackHealthServerOptions {
  readonly host?: string;
  readonly port?: number;
}

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function isLoopbackAddress(address: string | undefined): boolean {
  return address !== undefined && LOOPBACK_ADDRESSES.has(address);
}

function validateHost(host: string): asserts host is LoopbackHost {
  if (host !== "127.0.0.1" && host !== "::1") {
    throw new Error("Loopback server host must be 127.0.0.1 or ::1");
  }
}

function validatePort(port: number): void {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("Loopback server port must be an integer from 0 through 65535");
  }
}

function sendJson(response: ServerResponse, statusCode: number, body: object): void {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
  response.end(payload);
}

function handleRequest(request: IncomingMessage, response: ServerResponse): void {
  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    sendJson(response, 403, { error: "loopback_required" });
    return;
  }

  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (pathname !== "/health") {
    sendJson(response, 404, { error: "not_found" });
    return;
  }
  if (request.method !== "GET") {
    response.setHeader("allow", "GET");
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }

  sendJson(response, 200, { status: "ok" });
}

export class LoopbackHealthServer {
  readonly name = "loopback-health-server";
  readonly #host: LoopbackHost;
  readonly #port: number;
  #server: Server | undefined;
  #state: LoopbackServerState = "stopped";
  #errorCode: string | null = null;

  constructor(options: LoopbackHealthServerOptions = {}) {
    const host = options.host ?? "127.0.0.1";
    const port = options.port ?? 0;
    validateHost(host);
    validatePort(port);
    this.#host = host;
    this.#port = port;
  }

  get status(): LoopbackServerStatus {
    const address = this.#server?.address();
    return {
      state: this.#state,
      address:
        address && typeof address !== "string" ? { host: this.#host, port: address.port } : null,
      errorCode: this.#errorCode,
    };
  }

  async start(): Promise<void> {
    if (this.#state !== "stopped") {
      throw new Error(`Cannot start loopback server from ${this.#state} state`);
    }

    this.#state = "starting";
    this.#errorCode = null;
    const server = createServer(handleRequest);
    server.headersTimeout = 10_000;
    server.requestTimeout = 15_000;
    server.keepAliveTimeout = 5_000;
    server.maxHeadersCount = 64;
    this.#server = server;

    try {
      await new Promise<void>((resolve, reject) => {
        const handleError = (error: Error) => {
          reject(error);
        };
        server.once("error", handleError);
        server.listen({ exclusive: true, host: this.#host, port: this.#port }, () => {
          server.off("error", handleError);
          resolve();
        });
      });
      this.#state = "running";
    } catch (error: unknown) {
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
      throw new Error(`Cannot stop loopback server from ${this.#state} state`);
    }

    this.#state = "stopping";
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeAllConnections();
    });
    this.#server = undefined;
    this.#state = "stopped";
    this.#errorCode = null;
  }
}
