import type { LoopbackServerStatus } from "./loopback-health-server.js";
import { LoopbackProxyServer, type LoopbackProxyServerOptions } from "./loopback-proxy-server.js";
import {
  LoopbackWebSocketServer,
  type LoopbackWebSocketServerOptions,
} from "./loopback-websocket-server.js";

export interface LoopbackCodexRouterServerOptions extends LoopbackProxyServerOptions {
  readonly clientTokenVerifier: NonNullable<LoopbackProxyServerOptions["clientTokenVerifier"]>;
  readonly websocket?: Omit<
    LoopbackWebSocketServerOptions,
    | "host"
    | "port"
    | "server"
    | "clientTokenVerifier"
    | "clientTokenHeader"
    | "nativeBearerVerifier"
    | "oneRunAccountPinResolver"
  >;
}

/** Owns one loopback listener shared by HTTP routes and WebSocket upgrades. */
export class LoopbackCodexRouterServer {
  readonly name = "loopback-codex-router-server";
  readonly #proxy: LoopbackProxyServer;
  readonly #options: LoopbackCodexRouterServerOptions;
  #websocket: LoopbackWebSocketServer | undefined;

  public constructor(options: LoopbackCodexRouterServerOptions) {
    if (options.clientTokenVerifier === undefined) {
      throw new TypeError("Codex router requires a local client token verifier");
    }
    this.#options = options;
    this.#proxy = new LoopbackProxyServer({
      ...options,
      webSocketResponses: options.webSocketResponses ?? options.websocket !== undefined,
    });
  }

  public get status(): LoopbackServerStatus {
    return this.#proxy.status;
  }

  public async start(): Promise<void> {
    await this.#proxy.start();
    if (this.#options.websocket === undefined) return;
    const server = this.#proxy.sharedHttpServer;
    if (server === null) {
      await this.#proxy.stop();
      throw new Error("HTTP listener was not available for WebSocket attachment");
    }
    const websocket = new LoopbackWebSocketServer({
      ...this.#options.websocket,
      ...(this.#options.host === undefined ? {} : { host: this.#options.host }),
      ...(this.#options.port === undefined ? {} : { port: this.#options.port }),
      server,
      clientTokenVerifier: this.#options.clientTokenVerifier,
      ...(this.#options.nativeBearerVerifier === undefined
        ? {}
        : { nativeBearerVerifier: this.#options.nativeBearerVerifier }),
      ...(this.#options.clientTokenHeader === undefined
        ? {}
        : { clientTokenHeader: this.#options.clientTokenHeader }),
      ...(this.#options.oneRunAccountPinResolver === undefined
        ? {}
        : { oneRunAccountPinResolver: this.#options.oneRunAccountPinResolver }),
      ...(this.#options.onLocalAdmissionRejection === undefined
        ? {}
        : { onLocalAdmissionRejection: this.#options.onLocalAdmissionRejection }),
    });
    try {
      await websocket.start();
      this.#websocket = websocket;
    } catch (error) {
      await this.#proxy.stop();
      throw error;
    }
  }

  public async stop(): Promise<void> {
    const websocket = this.#websocket;
    this.#websocket = undefined;
    let websocketFailure: Error | undefined;
    if (websocket !== undefined) {
      try {
        await websocket.stop();
      } catch (error) {
        websocketFailure = error instanceof Error ? error : new Error("WebSocket shutdown failed");
      }
    }
    await this.#proxy.stop();
    if (websocketFailure !== undefined) throw websocketFailure;
  }
}
