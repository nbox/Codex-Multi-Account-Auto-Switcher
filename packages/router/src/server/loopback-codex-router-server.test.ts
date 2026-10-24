import { randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { LoopbackCodexRouterServer } from "./loopback-codex-router-server.js";
import { createConstantTimeTokenVerifier } from "./loopback-proxy-server.js";

const TOKEN = "shared-loopback-client-token";
const servers = new Set<LoopbackCodexRouterServer>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  servers.clear();
});

function openSocket(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

function readChunk(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    socket.once("data", (chunk) => resolve(chunk.toString("utf8")));
    socket.once("error", reject);
  });
}

describe("LoopbackCodexRouterServer", () => {
  it.each([
    { headers: ["Authorization: Bearer trusted-native"], accepted: true },
    { headers: [`X-Codex-Switcher-Client-Token: ${TOKEN}`], accepted: true },
    { headers: [], accepted: false },
    { headers: ["Authorization: Bearer other-account"], accepted: false },
    { headers: [`Authorization: Bearer ${TOKEN}`], accepted: false },
    {
      headers: ["X-Codex-Switcher-Client-Token: wrong", "Authorization: Bearer trusted-native"],
      accepted: false,
    },
    {
      headers: ["X-Codex-Switcher-Client-Token: ", "Authorization: Bearer trusted-native"],
      accepted: false,
    },
    {
      headers: ["Authorization: Bearer trusted-native", "Authorization: Bearer trusted-native"],
      accepted: false,
    },
    {
      headers: [
        `X-Codex-Switcher-Client-Token: ${TOKEN}`,
        `X-Codex-Switcher-Client-Token: ${TOKEN}`,
      ],
      accepted: false,
    },
  ])(
    "applies exact native admission to HTTP and WS without invalid-header fallback: $headers",
    async ({ headers, accepted }) => {
      const server = new LoopbackCodexRouterServer({
        clientTokenVerifier: createConstantTimeTokenVerifier(TOKEN),
        clientTokenHeader: "x-codex-switcher-client-token",
        nativeBearerVerifier: createConstantTimeTokenVerifier("trusted-native"),
        models: () => Promise.resolve({ object: "list", data: [] }),
        websocket: { path: "/v1/responses" },
      });
      servers.add(server);
      await server.start();
      const port = server.status.address!.port;
      for (const websocket of [false, true]) {
        const socket = await openSocket(port);
        try {
          const response = readChunk(socket);
          socket.write(
            [
              `GET ${websocket ? "/v1/responses" : "/v1/models"} HTTP/1.1`,
              `Host: 127.0.0.1:${String(port)}`,
              ...(websocket
                ? [
                    "Connection: Upgrade",
                    "Upgrade: websocket",
                    "Sec-WebSocket-Version: 13",
                    `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
                  ]
                : ["Connection: close"]),
              ...headers,
              "",
              "",
            ].join("\r\n"),
          );
          expect(await response).toContain(
            `HTTP/1.1 ${accepted ? (websocket ? "101" : "200") : "401"}`,
          );
        } finally {
          socket.destroy();
        }
      }
    },
  );

  it("serves HTTP and authenticated WebSocket upgrades on one loopback port", async () => {
    const server = new LoopbackCodexRouterServer({
      host: "127.0.0.1",
      port: 0,
      clientTokenVerifier: createConstantTimeTokenVerifier(TOKEN),
      models: () =>
        Promise.resolve({ object: "list", data: [{ id: "gpt-test", object: "model" }] }),
      websocket: { path: "/v1/responses" },
    });
    servers.add(server);
    await server.start();
    const address = server.status.address;
    if (address === null) throw new Error("Router did not publish its address");

    const models = await fetch(`http://127.0.0.1:${String(address.port)}/v1/models`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(models.status).toBe(200);
    await expect(models.json()).resolves.toMatchObject({ data: [{ id: "gpt-test" }] });

    const socket = await openSocket(address.port);
    const responsePromise = readChunk(socket);
    const key = randomBytes(16).toString("base64");
    socket.write(
      [
        "GET /v1/responses HTTP/1.1",
        `Host: 127.0.0.1:${String(address.port)}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        `Sec-WebSocket-Key: ${key}`,
        `Authorization: Bearer ${TOKEN}`,
        "",
        "",
      ].join("\r\n"),
    );
    await expect(responsePromise).resolves.toContain("101 Switching Protocols");
    socket.destroy();
  });

  it("keeps authenticated HTTP available when the WebSocket feature is disabled", async () => {
    const server = new LoopbackCodexRouterServer({
      host: "127.0.0.1",
      port: 0,
      clientTokenVerifier: createConstantTimeTokenVerifier(TOKEN),
      models: () => Promise.resolve({ object: "list", data: [] }),
    });
    servers.add(server);
    await server.start();
    const address = server.status.address;
    if (address === null) throw new Error("Router did not publish its address");

    const models = await fetch(`http://127.0.0.1:${String(address.port)}/v1/models`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(models.status).toBe(200);

    const socket = await openSocket(address.port);
    const responsePromise = readChunk(socket);
    socket.write(
      [
        "GET /v1/responses HTTP/1.1",
        `Host: 127.0.0.1:${String(address.port)}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
        `Authorization: Bearer ${TOKEN}`,
        "",
        "",
      ].join("\r\n"),
    );
    await expect(responsePromise).resolves.not.toContain("101 Switching Protocols");
    socket.destroy();
  });
});
