import { accountId, type RoutingEvent } from "../../packages/core/src/index.js";
import {
  createAccountAwareResponsesHandler,
  createConstantTimeTokenVerifier,
  createWebSocketHttpBridge,
  LoopbackProxyServer,
  type LoopbackWebSocketConnection,
} from "../../packages/router/src/index.js";
import { afterEach, describe, expect, it } from "vitest";

const TOKEN = "chaos-local-client-token";
const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000713");
const servers = new Set<LoopbackProxyServer>();

function track(server: LoopbackProxyServer): LoopbackProxyServer {
  servers.add(server);
  return server;
}

function connection(controller: AbortController, sent: string[]): LoopbackWebSocketConnection {
  return {
    id: "chaos-websocket",
    remoteAddress: "127.0.0.1",
    signal: controller.signal,
    oneRunAccountId: undefined,
    upstreamHeaders: {},
    sendText: (payload) => {
      sent.push(payload);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

async function settleWithin<T>(promise: Promise<T>, timeoutMs = 2_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Chaos operation did not settle")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

afterEach(async () => {
  await Promise.all(
    [...servers].map(async (server) => {
      await server.stop().catch(() => undefined);
    }),
  );
  servers.clear();
});

describe("chaos: loopback and upstream transport", () => {
  it("recovers deterministically from a port collision and still rejects an invalid token", async () => {
    const owner = track(
      new LoopbackProxyServer({
        host: "127.0.0.1",
        port: 0,
        clientTokenVerifier: createConstantTimeTokenVerifier(TOKEN),
      }),
    );
    await owner.start();
    const port = owner.status.address?.port;
    if (port === undefined) throw new Error("Owner listener did not publish a port");

    const contender = track(
      new LoopbackProxyServer({
        host: "127.0.0.1",
        port,
        clientTokenVerifier: createConstantTimeTokenVerifier(TOKEN),
      }),
    );
    await expect(contender.start()).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(contender.status).toMatchObject({ state: "error", errorCode: "LISTEN_FAILED" });

    await contender.stop();
    await owner.stop();
    await contender.start();
    expect(contender.status.state).toBe("running");

    const response = await fetch(`http://127.0.0.1:${String(port)}/v1/models`, {
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_client" } });
  });

  it("aborts a hanging pre-response upstream and drains shutdown", async () => {
    let upstreamAborted = false;
    let markUpstreamEntered!: () => void;
    const upstreamEntered = new Promise<void>((resolve) => {
      markUpstreamEntered = resolve;
    });
    const server = track(
      new LoopbackProxyServer({
        host: "127.0.0.1",
        port: 0,
        clientTokenVerifier: createConstantTimeTokenVerifier(TOKEN),
        responses: (request) => {
          markUpstreamEntered();
          return new Promise((_resolve, reject) => {
            request.signal.addEventListener(
              "abort",
              () => {
                upstreamAborted = true;
                reject(new Error("aborted"));
              },
              { once: true },
            );
          });
        },
      }),
    );
    await server.start();
    const port = server.status.address?.port;
    if (port === undefined) throw new Error("Listener did not publish a port");
    const client = fetch(`http://127.0.0.1:${String(port)}/v1/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "gpt-5.6-sol" }),
    }).catch((error: unknown) => error);

    await settleWithin(upstreamEntered);
    await settleWithin(server.stop());
    await settleWithin(client);
    expect(upstreamAborted).toBe(true);
    expect(server.status.state).toBe("stopped");
  });

  it("fails malformed SSE and cancels a silent WebSocket stream without leaking an event", async () => {
    const malformedSent: string[] = [];
    const malformedController = new AbortController();
    const malformedBridge = createWebSocketHttpBridge({
      responses: () => Promise.resolve({ status: 200, body: "data: {broken-json}\n\n" }),
    });
    await expect(
      malformedBridge(
        connection(malformedController, malformedSent),
        JSON.stringify({ type: "response.create" }),
      ),
    ).resolves.toBeUndefined();
    expect(malformedSent).toEqual([
      JSON.stringify({
        type: "error",
        status: 502,
        error: {
          type: "invalid_request_error",
          code: "invalid_upstream_event",
          message: "Request could not be completed",
        },
      }),
    ]);

    const controller = new AbortController();
    const sent: string[] = [];
    const bridge = createWebSocketHttpBridge({
      responses: () =>
        Promise.resolve({
          status: 200,
          body: (async function* () {
            await new Promise<void>((resolve) => {
              controller.signal.addEventListener("abort", () => resolve(), { once: true });
            });
          })(),
        }),
    });
    const pending = bridge(
      connection(controller, sent),
      JSON.stringify({ type: "response.create" }),
    );
    controller.abort();
    await expect(settleWithin(pending)).resolves.toBeUndefined();
    expect(sent).toEqual([]);
  });

  it("records a visible stream disconnect as terminal failure without selecting again", async () => {
    const events: RoutingEvent[] = [];
    let selections = 0;
    const handler = createAccountAwareResponsesHandler({
      selector: {
        select: () => {
          selections += 1;
          return Promise.resolve({
            accountId: ACCOUNT_ID,
            providerAccountId: "provider-account",
          });
        },
      },
      credentials: {
        get: () =>
          Promise.resolve({
            accessToken: "ephemeral-chaos-token",
            providerAccountId: "provider-account",
          }),
      },
      upstream: {
        send: () =>
          Promise.resolve({
            status: 200,
            body: (async function* () {
              await Promise.resolve();
              yield 'data: {"type":"response.output_text.delta"}\n\n';
              throw new Error("stream disconnected");
            })(),
          }),
      },
      events: {
        append: (event) => {
          events.push(event);
        },
      },
      now: () => new Date("2026-07-23T00:00:00.000Z"),
    });
    const response = await handler({
      requestId: "00000000-0000-4000-8000-000000000714",
      body: { model: "gpt-5.6-sol" },
      headers: {},
      signal: new AbortController().signal,
    });
    const body = response.body;
    if (
      body === undefined ||
      typeof body === "string" ||
      body instanceof Uint8Array ||
      typeof (body as ReadableStream<Uint8Array>).getReader === "function"
    ) {
      throw new TypeError("Expected an asynchronous chaos stream");
    }
    const iterator = (body as AsyncIterable<string | Uint8Array>)[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ done: false });
    await expect(iterator.next()).rejects.toThrow("stream disconnected");

    expect(selections).toBe(1);
    expect(events.at(-1)).toMatchObject({
      kind: "request-failed",
      reasonCode: "stream-failed",
      accountId: ACCOUNT_ID,
    });
    expect(events.filter((event) => event.kind === "account-selected")).toHaveLength(1);
  });
});
