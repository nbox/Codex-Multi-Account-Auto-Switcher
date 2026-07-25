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
