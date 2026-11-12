import { accountId } from "@codex-switcher/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import net from "node:net";
import { DesktopRouterRuntime } from "./desktop-router-runtime.js";

const TOKEN = "synthetic-fence-admission";
const THREAD = "019f0000-0000-7000-8000-000000000001";
const TURN = "019f0000-0000-7000-8000-000000000002";
const SCOPE = "79bfb409722e8e0f1dee1fb9e4e38c8087f2c08a370cd4a4e05c7ceb2a7b4e59";
const metadata = JSON.stringify({ thread_id: THREAD, turn_id: TURN });
const running: DesktopRouterRuntime[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((runtime) => runtime.stop()));
});

async function fixture(denied = true) {
  const forbidden = vi.fn(() => Promise.reject(new Error("External provider must not be called")));
  const select = vi.fn(() =>
    Promise.resolve({
      accountId: accountId("00000000-0000-4000-8000-000000000001"),
      providerAccountId: "synthetic",
    }),
  );
  const credential = vi.fn(() =>
    Promise.resolve({
      accessToken: "synthetic",
      providerAccountId: "synthetic",
    }),
  );
  const hasScope = vi.fn((scope: string) => Promise.resolve(denied && scope === SCOPE));
  const upstream = vi.fn(() =>
    Promise.resolve({
      status: 200,
      headers: { "content-type": "application/json" },
      body: '{"id":"resp_new","output":[]}',
    }),
  );
  const runtime = new DesktopRouterRuntime({
    host: "127.0.0.1",
    port: 0,
    localToken: TOKEN,
    // The legacy admission suite explicitly exercises WebSocket as well as HTTP.
    features: { quotaProbes: true, webSocketResponses: true },
    continuationFenceReader: { hasScope },
    selector: { select },
    credentials: { get: credential },
    events: { append: () => {} },
    responseAnchors: { resolveOwner: () => Promise.resolve(null), recordOwner: async () => {} },
    upstream: { send: upstream },
    unaryUpstream: { send: upstream },
    websocketUpstream: { connect: forbidden },
  });
  running.push(runtime);
  await runtime.start();
  const port = runtime.status.address!.port;
  return { runtime, port, hasScope, select, credential, upstream, forbidden };
}

function frame(text: string): Buffer {
  const bytes = Buffer.from(text),
    mask = Buffer.from([1, 2, 3, 4]),
    header = bytes.length < 126 ? 2 : 4;
  const output = Buffer.alloc(header + 4 + bytes.length);
  output[0] = 0x81;
  output[1] = 0x80 | (bytes.length < 126 ? bytes.length : 126);
  if (header === 4) output.writeUInt16BE(bytes.length, 2);
  mask.copy(output, header);
  for (let index = 0; index < bytes.length; index++)
    output[header + 4 + index] = bytes[index]! ^ mask[index % 4]!;
  return output;
}

async function websocket(port: number, payload: object): Promise<string> {
  const socket = net.connect({ host: "127.0.0.1", port });
  try {
    await new Promise<void>((done, reject) => {
      socket.once("connect", done);
      socket.once("error", reject);
    });
    const upgraded = new Promise<Buffer>((done) => socket.once("data", done));
    socket.write(
      [
        "GET /v1/responses HTTP/1.1",
        `Host: 127.0.0.1:${port}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==",
        `X-Codex-Switcher-Client-Token: ${TOKEN}`,
        "",
        "",
      ].join("\r\n"),
    );
    expect((await upgraded).toString()).toContain("101 Switching Protocols");
    return await new Promise<string>((done, reject) => {
      let result = "";
      const timer = setTimeout(() => reject(new Error("Missing local fence response")), 2000);
      socket.on("data", (chunk) => {
        result += chunk.toString();
        if (result.includes("continuation_state_unsupported")) {
          clearTimeout(timer);
          done(result);
        }
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.write(frame(JSON.stringify(payload)));
    });
  } finally {
    socket.destroy();
  }
}

describe("legacy runtime persistent fence wiring", () => {
  it.each(["/v1/responses", "/v1/responses/compact"])(
    "denies stored scope on %s before account selection",
    async (route) => {
      const f = await fixture();
      const response = await fetch(`http://127.0.0.1:${f.port}${route}`, {
        method: "POST",
        headers: {
          "x-codex-switcher-client-token": TOKEN,
          "x-codex-turn-metadata": metadata,
          "content-type": "application/json",
        },
        body: '{"model":"gpt-fixture","input":"fixture"}',
      });
      expect(response.status).toBe(409);
      expect(await response.text()).toContain("continuation_state_unsupported");
      expect(f.hasScope).toHaveBeenCalledWith(SCOPE);
      expect(f.select).not.toHaveBeenCalled();
      expect(f.credential).not.toHaveBeenCalled();
      expect(f.upstream).not.toHaveBeenCalled();
    },
  );
  it.each([false, true])(
    "denies per-frame WebSocket scope before upstream; prewarm=%s",
    async (prewarm) => {
      const f = await fixture();
      const response = await websocket(f.port, {
        type: "response.create",
        model: "gpt-fixture",
        input: "fixture",
        ...(prewarm ? { generate: false } : {}),
        client_metadata: { "x-codex-turn-metadata": metadata },
      });
      expect(response).toContain("continuation_state_unsupported");
      expect(f.hasScope).toHaveBeenCalledWith(SCOPE);
      expect(f.select).not.toHaveBeenCalled();
      expect(f.credential).not.toHaveBeenCalled();
      expect(f.upstream).not.toHaveBeenCalled();
      expect(f.forbidden).not.toHaveBeenCalled();
    },
  );
  it("routes a new identified turn through the legacy selector", async () => {
    const f = await fixture(false);
    const response = await fetch(`http://127.0.0.1:${f.port}/v1/responses`, {
      method: "POST",
      headers: {
        "x-codex-switcher-client-token": TOKEN,
        "x-codex-turn-metadata": metadata,
        "content-type": "application/json",
      },
      body: '{"model":"gpt-fixture","input":"fixture"}',
    });
    expect(response.status).toBe(200);
    await response.text();
    expect(f.select).toHaveBeenCalledOnce();
    expect(f.upstream).toHaveBeenCalledOnce();
  });
});
