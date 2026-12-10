import { connect, Socket } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CODEX_SWITCHER_ONE_RUN_HEADER, accountId } from "@codex-switcher/core";

import { WorkAdmissionController } from "../admission/admission-controller.js";
import { isReplayableJsonBody } from "../body/replayable-json-body.js";
import { createConstantTimeTokenVerifier } from "./loopback-proxy-server.js";
import {
  LoopbackWebSocketServer,
  type WebSocketTimer,
  type WebSocketTimerPort,
} from "./loopback-websocket-server.js";

const TOKEN = "local-client-token";
const RUN_TOKEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ONE_RUN_ACCOUNT_ID = accountId("11111111-1111-4111-8111-111111111111");
const servers = new Set<LoopbackWebSocketServer>();

class ManualTimerPort implements WebSocketTimerPort {
  readonly #tasks: Array<{
    readonly delayMs: number;
    readonly callback: () => void;
    active: boolean;
  }> = [];

  schedule(delayMs: number, callback: () => void): WebSocketTimer {
    const task = { delayMs, callback, active: true };
    this.#tasks.push(task);
    return { cancel: () => (task.active = false) };
  }

  runNext(delayMs: number): void {
    const task = this.#tasks.find((candidate) => candidate.active && candidate.delayMs === delayMs);
    if (task === undefined) throw new Error(`No active ${delayMs}ms timer`);
    task.active = false;
    task.callback();
  }

  hasActive(delayMs: number): boolean {
    return this.#tasks.some((candidate) => candidate.active && candidate.delayMs === delayMs);
  }

  scheduledCount(delayMs: number): number {
    return this.#tasks.filter((candidate) => candidate.delayMs === delayMs).length;
  }
}

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  servers.clear();
});

async function start(
  options: Partial<ConstructorParameters<typeof LoopbackWebSocketServer>[0]> = {},
): Promise<{ readonly server: LoopbackWebSocketServer; readonly port: number }> {
  const server = new LoopbackWebSocketServer({
    clientTokenVerifier: createConstantTimeTokenVerifier(TOKEN),
    ...options,
    host: "127.0.0.1",
    port: 0,
    path: "/v1/responses",
  });
  servers.add(server);
  await server.start();
  const address = server.status.address;
  if (address === null) throw new Error("WebSocket server did not publish an address");
  return { server, port: address.port };
}

function connectSocket(port: number, allowHalfOpen = false): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port, allowHalfOpen });
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

async function readChunk(socket: Socket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const onData = (chunk: Buffer | string) => {
      cleanup();
      resolve(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
    };
    socket.once("data", onData);
    socket.once("error", onError);
  });
}

async function flushSocketEvents(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function waitForTimer(timers: ManualTimerPort, delayMs: number): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (timers.hasActive(delayMs)) return;
    await flushSocketEvents();
  }
  throw new Error(`Timed out waiting for ${delayMs}ms timer`);
}

async function waitForScheduleCount(
  timers: ManualTimerPort,
  delayMs: number,
  expected: number,
): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (timers.scheduledCount(delayMs) >= expected) return;
    await flushSocketEvents();
  }
  throw new Error(`Timed out waiting for ${expected} scheduled ${delayMs}ms timers`);
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("Timed out waiting for condition");
}

function stallServerCloseFrames() {
  const originalWrite = Reflect.get(Socket.prototype, "write");
  return vi.spyOn(Socket.prototype, "write").mockImplementation(function (this: Socket, ...args) {
    const chunk: unknown = args[0];
    if (Buffer.isBuffer(chunk) && chunk[0] === 0x88 && ((chunk[1] ?? 0) & 0x80) === 0) {
      return false;
    }
    return Reflect.apply(originalWrite, this, args) === true;
  });
}

async function handshake(
  port: number,
  options: {
    readonly token?: string;
    readonly origin?: string;
    readonly protocol?: string;
    readonly allowHalfOpen?: boolean;
    readonly oneRunToken?: string;
    readonly clientToken?: string;
  } = {},
): Promise<{ readonly socket: Socket; readonly response: string }> {
  const socket = await beginHandshake(port, options);
  const response = (await readChunk(socket)).toString("utf8");
  return { socket, response };
}

async function beginHandshake(
  port: number,
  options: {
    readonly token?: string;
    readonly origin?: string;
    readonly protocol?: string;
    readonly allowHalfOpen?: boolean;
    readonly oneRunToken?: string;
    readonly clientToken?: string;
  } = {},
): Promise<Socket> {
  const socket = await connectSocket(port, options.allowHalfOpen);
  const key = Buffer.from("0123456789abcdef").toString("base64");
  const headers = [
    "GET /v1/responses HTTP/1.1",
    "Host: 127.0.0.1",
    "Connection: Upgrade",
    "Upgrade: websocket",
    "Sec-WebSocket-Version: 13",
    `Sec-WebSocket-Key: ${key}`,
    ...(options.token === undefined ? [] : [`Authorization: Bearer ${options.token}`]),
    ...(options.clientToken === undefined
      ? []
      : [`X-Codex-Switcher-Client-Token: ${options.clientToken}`]),
    ...(options.origin === undefined ? [] : [`Origin: ${options.origin}`]),
    ...(options.protocol === undefined ? [] : [`Sec-WebSocket-Protocol: ${options.protocol}`]),
    ...(options.oneRunToken === undefined
      ? []
      : [`${CODEX_SWITCHER_ONE_RUN_HEADER}: ${options.oneRunToken}`]),
    "",
    "",
  ];
  socket.write(headers.join("\r\n"));
  return socket;
}

function clientFrame(
  payload: string | Uint8Array,
  options: { fin?: boolean; opcode?: number } = {},
): Buffer {
  const bytes = Buffer.from(payload);
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const length = bytes.byteLength;
  const headerBytes = length < 126 ? 2 : length <= 65_535 ? 4 : 10;
  const output = Buffer.allocUnsafe(headerBytes + 4 + length);
  output[0] = (options.fin === false ? 0 : 0x80) | (options.opcode ?? 0x1);
  output[1] = 0x80 | (length < 126 ? length : length <= 65_535 ? 126 : 127);
  if (length >= 126 && length <= 65_535) output.writeUInt16BE(length, 2);
  else if (length > 65_535) {
    output.writeUInt32BE(0, 2);
    output.writeUInt32BE(length, 6);
  }
  mask.copy(output, headerBytes);
  for (let index = 0; index < length; index += 1) {
    output[headerBytes + 4 + index] = (bytes[index] ?? 0) ^ (mask[index % 4] ?? 0);
  }
  return output;
}

function serverFramePayload(frame: Buffer): { readonly opcode: number; readonly payload: Buffer } {
  const first = frame[0] ?? 0;
  const second = frame[1] ?? 0;
  const marker = second & 0x7f;
  const length =
    marker < 126 ? marker : marker === 126 ? frame.readUInt16BE(2) : frame.readUInt32BE(6);
  const offset = marker < 126 ? 2 : marker === 126 ? 4 : 10;
  return { opcode: first & 0x0f, payload: frame.subarray(offset, offset + length) };
}

function frameCloseCode(frame: Buffer): number {
  const parsed = serverFramePayload(frame);
  if (parsed.opcode !== 0x8 || parsed.payload.byteLength < 2) {
    throw new Error("Expected a WebSocket close frame");
  }
  return parsed.payload.readUInt16BE(0);
}

describe("LoopbackWebSocketServer", () => {
  it("requires loopback, bearer authentication and an exact allowed origin", async () => {
    const { port } = await start({ allowedOrigins: ["http://127.0.0.1"] });
    const missing = await handshake(port);
    expect(missing.response).toMatch(/^HTTP\/1\.1 401 Unauthorized/u);
    missing.socket.destroy();

    const wrongOrigin = await handshake(port, { token: TOKEN, origin: "https://evil.example" });
    expect(wrongOrigin.response).toMatch(/^HTTP\/1\.1 403 Forbidden/u);
    wrongOrigin.socket.destroy();

    const accepted = await handshake(port, { token: TOKEN, origin: "http://127.0.0.1" });
    expect(accepted.response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    accepted.socket.destroy();
  });

  it("authenticates with a dedicated capability while preserving native handshake metadata", async () => {
    const observed: Readonly<Record<string, string>>[] = [];
    const { port } = await start({
      clientTokenHeader: "x-codex-switcher-client-token",
      onMessage: (connection) => {
        observed.push(connection.upstreamHeaders);
      },
    });
    const missingCapability = await handshake(port, { token: "native-codex-session-token" });
    expect(missingCapability.response).toMatch(/^HTTP\/1\.1 401 Unauthorized/u);
    missingCapability.socket.destroy();

    const accepted = await handshake(port, {
      token: "native-codex-session-token",
      clientToken: TOKEN,
    });
    expect(accepted.response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    expect(accepted.response).not.toContain(TOKEN);
    accepted.socket.write(clientFrame("{}"));
    await waitUntil(() => observed.length === 1);
    expect(observed[0]).toEqual({});
    accepted.socket.destroy();
  });

  it("accepts fragmented text and answers ping without exposing the bearer token", async () => {
    const messages: string[] = [];
    const { server, port } = await start({
      onMessage: async (connection, payload) => {
        if (typeof payload !== "string") throw new Error("Expected a small text message");
        messages.push(payload);
        await connection.sendText(`echo:${payload}`);
      },
    });
    const { socket, response } = await handshake(port, { token: TOKEN });
    expect(response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    expect(response).not.toContain(TOKEN);
    expect(server.status.connections).toBe(1);

    socket.write(clientFrame("hel", { fin: false }));
    socket.write(clientFrame("ignored", { opcode: 0x9 }));
    const pong = serverFramePayload(await readChunk(socket));
    socket.write(clientFrame("lo", { opcode: 0x0 }));
    const echo = serverFramePayload(await readChunk(socket));
    expect(pong).toEqual({ opcode: 0xa, payload: Buffer.from("ignored") });
    expect(echo).toEqual({ opcode: 0x1, payload: Buffer.from("echo:hello") });
    expect(messages).toEqual(["hello"]);
    socket.destroy();
  });

  it("streams a single text frame beyond the socket buffer without materializing it", async () => {
    const source = JSON.stringify({
      type: "response.create",
      model: "gpt-test",
      input: "x".repeat(128 * 1_024),
    });
    let observed = "";
    const { port } = await start({
      maxFrameBytes: 256 * 1_024,
      maxBufferedBytes: 16 * 1_024,
      onMessage: async (_connection, payload) => {
        expect(isReplayableJsonBody(payload)).toBe(true);
        if (!isReplayableJsonBody(payload)) return;
        observed = await payload.readText(256 * 1_024);
        await payload.dispose();
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    const frame = clientFrame(source);
    for (let offset = 0; offset < frame.byteLength; offset += 4 * 1_024) {
      socket.write(frame.subarray(offset, offset + 4 * 1_024));
      await flushSocketEvents();
    }
    await waitUntil(() => observed.length > 0);
    expect(observed).toBe(source);
    socket.destroy();
  });

  it("spools a fragmented message once its aggregate size exceeds the memory threshold", async () => {
    const source = JSON.stringify({ model: "gpt-test", input: "y".repeat(1_024) });
    let observed: string | undefined;
    const { port } = await start({
      maxFrameBytes: 4 * 1_024,
      maxBufferedBytes: 512,
      onMessage: async (_connection, payload) => {
        expect(isReplayableJsonBody(payload)).toBe(true);
        if (!isReplayableJsonBody(payload)) return;
        const text = await payload.readText(4 * 1_024);
        await payload.dispose();
        observed = text;
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    for (const [offset, opcode] of [
      [0, 0x1],
      [400, 0x0],
    ] as const) {
      // Wait until the server has consumed each fragment instead of relying on
      // timed writes to arrive in separate socket reads.
      const pong = readChunk(socket);
      socket.write(
        Buffer.concat([
          clientFrame(source.slice(offset, offset + 400), { fin: false, opcode }),
          clientFrame("fragment", { opcode: 0x9 }),
        ]),
      );
      expect(serverFramePayload(await pong)).toEqual({
        opcode: 0xa,
        payload: Buffer.from("fragment"),
      });
    }
    socket.write(clientFrame(source.slice(800), { opcode: 0x0 }));
    await vi.waitFor(() => expect(observed).toBe(source));
    socket.destroy();
  });

  it("resolves one-run pins for an authenticated connection and rejects stale tokens", async () => {
    const observed: Array<string | undefined> = [];
    const { port } = await start({
      oneRunAccountPinResolver: {
        resolve: (token) => (token === RUN_TOKEN ? ONE_RUN_ACCOUNT_ID : null),
      },
      onMessage: (connection) => {
        observed.push(connection.oneRunAccountId);
      },
    });
    const invalid = await handshake(port, { token: TOKEN, oneRunToken: "invalid" });
    expect(invalid.response).toMatch(/^HTTP\/1\.1 403 Forbidden/u);
    invalid.socket.destroy();

    const accepted = await handshake(port, { token: TOKEN, oneRunToken: RUN_TOKEN });
    expect(accepted.response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    accepted.socket.write(clientFrame("prepare"));
    await waitUntil(() => observed.length === 1);
    expect(observed).toEqual([ONE_RUN_ACCOUNT_ID]);
    accepted.socket.destroy();
  });

  it("rejects malformed frames with stable close codes and drains connections on stop", async () => {
    const { server, port } = await start({ maxFrameBytes: 125, maxBufferedBytes: 512 });
    const { socket, response } = await handshake(port, { token: TOKEN });
    expect(response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    socket.write(Buffer.from([0x81, 0x01, 0x78]));
    expect(frameCloseCode(await readChunk(socket))).toBe(1002);
    socket.destroy();

    for (const [frame, expectedCode] of [
      [clientFrame(Buffer.from([0xff])), 1007],
      [clientFrame("binary", { opcode: 0x2 }), 1003],
    ] as const) {
      const candidate = await handshake(port, { token: TOKEN });
      candidate.socket.write(frame);
      expect(frameCloseCode(await readChunk(candidate.socket))).toBe(expectedCode);
      candidate.socket.destroy();
    }

    const events: unknown[] = [];
    await server.stop();
    servers.delete(server);
    const bounded = await start({
      maxFrameBytes: 256,
      maxBufferedBytes: 512,
      onRequestBodyEvent: (event) => events.push(event),
    });
    const oversized = await handshake(bounded.port, { token: TOKEN });
    oversized.socket.write(clientFrame("x".repeat(257)));
    const error = serverFramePayload(await readChunk(oversized.socket));
    expect(error.opcode).toBe(0x1);
    expect(JSON.parse(error.payload.toString("utf8"))).toMatchObject({
      status: 400,
      error: { code: "payload_too_large" },
    });
    expect(events).toEqual([
      { transport: "websocket", outcome: "rejected", reasonCode: "payload_too_large" },
    ]);
    oversized.socket.destroy();

    const second = await handshake(bounded.port, { token: TOKEN });
    expect(second.response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    await bounded.server.stop();
    expect(bounded.server.status).toMatchObject({
      state: "stopped",
      connections: 0,
      address: null,
    });
    second.socket.destroy();
  });

  it("bounds the output queue and reports overload with close code 1013", async () => {
    const { port } = await start({
      maxFrameBytes: 125,
      maxBufferedBytes: 125,
      onMessage: async (connection) => connection.sendText("x".repeat(125)),
    });
    const { socket } = await handshake(port, { token: TOKEN });
    socket.write(clientFrame("{}"));
    expect(frameCloseCode(await readChunk(socket))).toBe(1013);
    socket.destroy();
  });

  it("bounds pending application messages and stops dispatch after cancellation", async () => {
    let invocations = 0;
    const { port } = await start({
      onMessage: (connection) => {
        invocations += 1;
        return new Promise<void>((resolve) => {
          connection.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    socket.write(Buffer.concat(Array.from({ length: 33 }, () => clientFrame("{}"))));
    expect(frameCloseCode(await readChunk(socket))).toBe(1013);
    await flushSocketEvents();
    expect(invocations).toBe(1);
    socket.destroy();
  });

  it("closes an authenticated connection that never reaches the prepare phase", async () => {
    const { port } = await start({ prepareTimeoutMs: 20 });
    const { socket, response } = await handshake(port, { token: TOKEN });
    expect(response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    const close = serverFramePayload(await readChunk(socket));
    expect(close.opcode).toBe(0x8);
    expect(close.payload.readUInt16BE(0)).toBe(1008);
    socket.destroy();
  });

  it("uses injected keepalive timers and closes a peer that stops answering pings", async () => {
    const timers = new ManualTimerPort();
    const { port } = await start({
      prepareTimeoutMs: 100,
      keepAliveIntervalMs: 10,
      idleTimeoutMs: 30,
      timers,
    });
    const { socket } = await handshake(port, { token: TOKEN });
    socket.write(clientFrame("{}"));
    await waitForTimer(timers, 10);

    timers.runNext(10);
    const firstPing = serverFramePayload(await readChunk(socket));
    expect(firstPing.opcode).toBe(0x9);
    const idleScheduleCount = timers.scheduledCount(30);
    socket.write(clientFrame(firstPing.payload, { opcode: 0xa }));
    await waitForScheduleCount(timers, 30, idleScheduleCount + 1);

    timers.runNext(10);
    const secondPing = serverFramePayload(await readChunk(socket));
    expect(secondPing.opcode).toBe(0x9);
    timers.runNext(10);
    const close = serverFramePayload(await readChunk(socket));
    expect(close.opcode).toBe(0x8);
    expect(close.payload.readUInt16BE(0)).toBe(1001);
    socket.destroy();
  });

  it("rearms activity and closes a prepared idle peer with a documented code", async () => {
    const timers = new ManualTimerPort();
    const { port } = await start({
      prepareTimeoutMs: 100,
      keepAliveIntervalMs: 10,
      idleTimeoutMs: 30,
      timers,
    });
    const { socket } = await handshake(port, { token: TOKEN });
    socket.write(clientFrame("{}"));
    await waitForTimer(timers, 30);
    timers.runNext(30);
    const close = serverFramePayload(await readChunk(socket));
    expect(close.opcode).toBe(0x8);
    expect(close.payload.readUInt16BE(0)).toBe(1001);
    socket.destroy();
  });

  it("propagates peer cancellation exactly once to active application work", async () => {
    let observedSignal: AbortSignal | undefined;
    let abortEvents = 0;
    let handlerStartedResolve: (() => void) | undefined;
    const handlerStarted = new Promise<void>((resolve) => {
      handlerStartedResolve = resolve;
    });
    const { server, port } = await start({
      onMessage: (connection) => {
        observedSignal = connection.signal;
        connection.signal.addEventListener("abort", () => {
          abortEvents += 1;
        });
        handlerStartedResolve?.();
        return new Promise<void>((resolve) => {
          connection.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    socket.write(clientFrame("{}"));
    await handlerStarted;

    const closePayload = Buffer.allocUnsafe(2);
    closePayload.writeUInt16BE(1000, 0);
    socket.write(clientFrame(closePayload, { opcode: 0x8 }));
    expect(serverFramePayload(await readChunk(socket)).opcode).toBe(0x8);
    await waitUntil(() => observedSignal?.aborted === true && server.status.connections === 0);
    expect(abortEvents).toBe(1);
    expect(observedSignal?.reason).toMatchObject({ code: "downstream-websocket-close" });
    socket.destroy();
  });

  it("releases admitted work before a peer close frame waits for drain", async () => {
    const timers = new ManualTimerPort();
    const admission = new WorkAdmissionController({ maxActive: 1, maxQueued: 0 });
    let observedSignal: AbortSignal | undefined;
    const { server, port } = await start({
      admission,
      timers,
      onMessage: (connection) => {
        observedSignal = connection.signal;
        return new Promise<void>((resolve) => {
          connection.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    socket.write(clientFrame("{}"));
    await waitUntil(() => server.admissionMetrics.active === 1);

    const stalledWrite = stallServerCloseFrames();
    try {
      const payload = Buffer.allocUnsafe(2);
      payload.writeUInt16BE(1000, 0);
      socket.write(clientFrame(payload, { opcode: 0x8 }));

      await waitUntil(
        () => observedSignal?.aborted === true && server.admissionMetrics.active === 0,
      );
      expect(observedSignal?.reason).toMatchObject({ code: "downstream-websocket-close" });
      await waitForTimer(timers, 1_000);
      timers.runNext(1_000);
      await waitUntil(() => server.status.connections === 0);
    } finally {
      stalledWrite.mockRestore();
      socket.destroy();
    }
  });

  it("settles a server close when its pending write loses the socket", async () => {
    const timers = new ManualTimerPort();
    let observedSignal: AbortSignal | undefined;
    let closePromise: Promise<void> | undefined;
    const { server, port } = await start({
      timers,
      onMessage: (connection) => {
        observedSignal = connection.signal;
        closePromise = connection.close(1000, "complete");
        return closePromise;
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    const stalledWrite = stallServerCloseFrames();
    try {
      socket.write(clientFrame("{}"));
      await waitUntil(() => closePromise !== undefined && observedSignal?.aborted === true);
      expect(server.admissionMetrics.active).toBe(0);
      socket.destroy();
      await expect(closePromise).rejects.toThrow("WebSocket closed before write drained");
      await waitUntil(() => server.status.connections === 0);
    } finally {
      stalledWrite.mockRestore();
      socket.destroy();
    }
  });

  it("fully closes a peer-initiated session before server shutdown", async () => {
    const { server, port } = await start();
    const { socket } = await handshake(port, { token: TOKEN, allowHalfOpen: true });
    const payload = Buffer.allocUnsafe(2);
    payload.writeUInt16BE(1000, 0);

    socket.write(clientFrame(payload, { opcode: 0x8 }));
    expect(frameCloseCode(await readChunk(socket))).toBe(1000);
    await waitUntil(() => server.status.connections === 0);

    const stopped = server.stop();
    const completedPromptly = await Promise.race([
      stopped.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 250)),
    ]);
    if (!completedPromptly) {
      socket.destroy();
      await stopped;
    }
    expect(completedPromptly).toBe(true);
    expect(server.status).toMatchObject({ state: "stopped", connections: 0, address: null });
    socket.destroy();
  });

  it("cancels active application work exactly once during server shutdown", async () => {
    let abortEvents = 0;
    let observedSignal: AbortSignal | undefined;
    let handlerStartedResolve: (() => void) | undefined;
    const handlerStarted = new Promise<void>((resolve) => {
      handlerStartedResolve = resolve;
    });
    const { server, port } = await start({
      onMessage: (connection) => {
        observedSignal = connection.signal;
        connection.signal.addEventListener("abort", () => {
          abortEvents += 1;
        });
        handlerStartedResolve?.();
        return new Promise<void>(() => undefined);
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    socket.write(clientFrame("{}"));
    await handlerStarted;
    await server.stop();
    await waitUntil(() => abortEvents === 1);
    expect(server.status.connections).toBe(0);
    expect(observedSignal?.reason).toMatchObject({ code: "router-websocket-shutdown" });
    socket.destroy();
  });

  it("honors the recovery caller's cancellation signal while admission is queued", async () => {
    const admission = new WorkAdmissionController({ maxActive: 1 });
    let markDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (markDone = resolve));
    const { port } = await start({
      admission,
      onMessage: async (connection) => {
        expect(connection.recoveryAdmission?.pause()).toBe(true);
        const blocker = await admission.acquire({ requestId: "ws-recovery-blocker" });
        const controller = new AbortController();
        const resumed = connection.recoveryAdmission!.resume(controller.signal);
        expect(admission.metrics).toMatchObject({ active: 1, queued: 1, parked: 1 });
        controller.abort(new DOMException("Recovery deadline exceeded", "TimeoutError"));
        await expect(resumed).rejects.toThrow();
        expect(admission.metrics).toMatchObject({ active: 1, queued: 0, parked: 0 });
        blocker.release();
        markDone();
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    try {
      socket.write(clientFrame("recover"));
      await done;
      expect(admission.metrics).toMatchObject({ active: 0, queued: 0, parked: 0 });
    } finally {
      socket.destroy();
    }
  });

  it("releases a late recovery lease after the WebSocket message has finished", async () => {
    const admission = new WorkAdmissionController({ maxActive: 1 });
    const acquire = admission.acquire.bind(admission);
    let interceptResume = false;
    let resolveLate: (lease: Awaited<ReturnType<typeof acquire>>) => void = () => undefined;
    const lateLease = new Promise<Awaited<ReturnType<typeof acquire>>>(
      (resolve) => (resolveLate = resolve),
    );
    vi.spyOn(admission, "acquire").mockImplementation((input) => {
      if (interceptResume) {
        interceptResume = false;
        return lateLease;
      }
      return acquire(input);
    });
    let resumed: Promise<void> | undefined;
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const { port } = await start({
      admission,
      onMessage: (connection) => {
        expect(connection.recoveryAdmission?.pause()).toBe(true);
        interceptResume = true;
        resumed = connection.recoveryAdmission!.resume(new AbortController().signal);
        markStarted();
      },
    });
    const { socket } = await handshake(port, { token: TOKEN });
    try {
      socket.write(clientFrame("recover"));
      await started;
      await waitUntil(() => admission.metrics.parked === 0);
      expect(admission.metrics).toMatchObject({ active: 0, queued: 0, parked: 0 });
      const outcome = expect(resumed).rejects.toThrow("Request finished");
      resolveLate(await acquire({ requestId: "late-ws-recovery" }));
      await outcome;
      expect(admission.metrics).toMatchObject({
        active: 0,
        queued: 0,
        parked: 0,
        admittedTotal: 2,
      });
    } finally {
      socket.destroy();
    }
  });

  it("keeps idle sockets outside work admission and separately bounds connections", async () => {
    const admission = new WorkAdmissionController({ maxActive: 1, maxQueued: 0 });
    const onLocalAdmissionRejection = vi.fn();
    const { server, port } = await start({
      admission,
      maxConnections: 2,
      onLocalAdmissionRejection,
    });
    const first = await handshake(port, { token: TOKEN });
    expect(first.response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    const second = await handshake(port, { token: TOKEN });
    expect(second.response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
    expect(server.admissionMetrics).toMatchObject({ active: 0, queued: 0 });

    const rejected = await handshake(port, { token: TOKEN });
    expect(rejected.response).toMatch(/^HTTP\/1\.1 503 Service Unavailable/u);
    expect(onLocalAdmissionRejection).toHaveBeenCalledWith({
      transport: "websocket",
      route: "responses",
      status: 503,
      reasonCode: "connection-limit",
      active: 0,
      queued: 0,
      maxActive: 1,
      maxQueued: 0,
      connections: 2,
      maxConnections: 2,
    });
    rejected.socket.destroy();
    first.socket.destroy();
    second.socket.destroy();
    await waitUntil(() => server.status.connections === 0);
  });

  it("accepts more than sixteen idle connections without consuming work slots", async () => {
    const admission = new WorkAdmissionController({ maxActive: 16, maxQueued: 0 });
    const { server, port } = await start({ admission });
    const sockets: Socket[] = [];
    try {
      for (let index = 0; index < 17; index += 1) {
        const opened = await handshake(port, { token: TOKEN });
        expect(opened.response).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u);
        sockets.push(opened.socket);
      }
      expect(server.status.connections).toBe(17);
      expect(server.admissionMetrics).toMatchObject({ active: 0, queued: 0 });
    } finally {
      for (const socket of sockets) socket.destroy();
    }
  });

  it("admits work per message and releases it after completion or socket cancellation", async () => {
    const admission = new WorkAdmissionController({ maxActive: 1, maxQueued: 0 });
    const onLocalAdmissionRejection = vi.fn();
    let finishFirst: (() => void) | undefined;
    let calls = 0;
    const { server, port } = await start({
      admission,
      onLocalAdmissionRejection,
      onMessage: () => {
        calls += 1;
        if (calls === 1)
          return new Promise<void>((resolve) => {
            finishFirst = resolve;
          });
        return undefined;
      },
    });
    const first = await handshake(port, { token: TOKEN });
    const second = await handshake(port, { token: TOKEN });
    first.socket.write(clientFrame("{}"));
    await waitUntil(() => server.admissionMetrics.active === 1 && calls === 1);
    second.socket.write(clientFrame("{}"));
    const rejected = (await readChunk(second.socket)).toString("utf8");
    expect(rejected).toContain("admission_timeout");
    expect(onLocalAdmissionRejection).toHaveBeenCalledWith({
      transport: "websocket",
      route: "responses",
      status: 429,
      reasonCode: "queue-full",
      active: 1,
      queued: 0,
      maxActive: 1,
      maxQueued: 0,
    });
    expect(JSON.stringify(onLocalAdmissionRejection.mock.calls)).not.toContain(TOKEN);
    finishFirst?.();
    await waitUntil(() => server.admissionMetrics.active === 0);
    expect(server.admissionMetrics.releasedTotal).toBe(1);
    first.socket.destroy();
    second.socket.destroy();
  });

  it("times out queued messages and drains a running message on shutdown", async () => {
    const admission = new WorkAdmissionController({
      maxActive: 1,
      maxQueued: 1,
      acquisitionTimeoutMs: 20,
    });
    const onMessage = vi.fn(
      (connection: { readonly signal: AbortSignal }) =>
        new Promise<void>((resolve) => {
          connection.signal.addEventListener("abort", () => resolve(), { once: true });
        }),
    );
    const { server, port } = await start({ admission, onMessage });
    const active = await handshake(port, { token: TOKEN });
    const queued = await handshake(port, { token: TOKEN });
    active.socket.write(clientFrame("{}"));
    await waitUntil(() => server.admissionMetrics.active === 1);
    queued.socket.write(clientFrame("{}"));
    await waitUntil(() => server.admissionMetrics.queued === 1);
    expect((await readChunk(queued.socket)).toString("utf8")).toContain("admission_timeout");
    await waitUntil(() => server.admissionMetrics.queued === 0);
    expect(server.admissionMetrics.rejectedTotal["timed-out"]).toBe(1);
    expect(onMessage).toHaveBeenCalledTimes(1);
    await server.stop();
    active.socket.destroy();
    queued.socket.destroy();
    expect(server.admissionMetrics).toMatchObject({
      state: "closed",
      active: 0,
      queued: 0,
    });
  });

  it("cancels queued work when its socket closes without leaking a lease", async () => {
    const admission = new WorkAdmissionController({
      maxActive: 1,
      maxQueued: 1,
      acquisitionTimeoutMs: 1_000,
    });
    const { server, port } = await start({
      admission,
      onMessage: (connection) =>
        new Promise<void>((resolve) => {
          connection.signal.addEventListener("abort", () => resolve(), { once: true });
        }),
    });
    const active = await handshake(port, { token: TOKEN });
    const queued = await handshake(port, { token: TOKEN });
    active.socket.write(clientFrame("{}"));
    await waitUntil(() => server.admissionMetrics.active === 1);
    queued.socket.write(clientFrame("{}"));
    await waitUntil(() => server.admissionMetrics.queued === 1);
    queued.socket.destroy();
    await waitUntil(() => server.admissionMetrics.queued === 0);
    expect(server.admissionMetrics.rejectedTotal.cancelled).toBe(1);
    active.socket.destroy();
    await waitUntil(() => server.admissionMetrics.active === 0);
    expect(server.admissionMetrics.releasedTotal).toBe(1);
  });

  it("returns upgrade required for ordinary HTTP requests", async () => {
    const { port } = await start();
    const response = await fetch(`http://127.0.0.1:${port}/v1/responses`);
    expect(response.status).toBe(426);
    expect(response.headers.get("upgrade")).toBe("websocket");
  });
});
