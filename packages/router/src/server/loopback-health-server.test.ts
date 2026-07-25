import { afterEach, describe, expect, it } from "vitest";

import { isLoopbackAddress, LoopbackHealthServer } from "./loopback-health-server.js";

const servers = new Set<LoopbackHealthServer>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  servers.clear();
});

async function startServer(): Promise<{ server: LoopbackHealthServer; origin: string }> {
  const server = new LoopbackHealthServer({ host: "127.0.0.1", port: 0 });
  servers.add(server);
  await server.start();
  const address = server.status.address;
  if (!address) throw new Error("Server did not publish its bound address");
  return { server, origin: `http://${address.host}:${address.port}` };
}

describe("LoopbackHealthServer", () => {
  it("binds an ephemeral IPv4 loopback port and serves only GET /health", async () => {
    const { origin, server } = await startServer();

    expect(server.status).toMatchObject({ state: "running", errorCode: null });
    const response = await fetch(`${origin}/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ status: "ok" });

    expect((await fetch(`${origin}/v1/models`)).status).toBe(404);
    const methodResponse = await fetch(`${origin}/health`, { method: "POST" });
    expect(methodResponse.status).toBe(405);
    expect(methodResponse.headers.get("allow")).toBe("GET");
  });

  it("rejects wildcard and non-loopback bind addresses", () => {
    expect(() => new LoopbackHealthServer({ host: "0.0.0.0" })).toThrow("must be");
    expect(() => new LoopbackHealthServer({ host: "localhost" })).toThrow("must be");
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("192.168.1.10")).toBe(false);
  });

  it("stops deterministically and releases its bound port", async () => {
    const { origin, server } = await startServer();
    await server.stop();
    servers.delete(server);

    expect(server.status).toEqual({ state: "stopped", address: null, errorCode: null });
    await expect(fetch(`${origin}/health`)).rejects.toThrow();
  });
});
