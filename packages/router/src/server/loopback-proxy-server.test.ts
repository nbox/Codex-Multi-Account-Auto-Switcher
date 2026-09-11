import { afterEach, describe, expect, it, vi } from "vitest";

import { CODEX_SWITCHER_ONE_RUN_HEADER, accountId } from "@codex-switcher/core";

import { WorkAdmissionController } from "../admission/admission-controller.js";
import {
  createConstantTimeTokenVerifier,
  LoopbackProxyServer,
  type ProxyModelsRequest,
  type ResponsesProxyRequest,
} from "./loopback-proxy-server.js";

const TOKEN = "local-client-token";
const RUN_TOKEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ONE_RUN_ACCOUNT_ID = accountId("11111111-1111-4111-8111-111111111111");
const servers = new Set<LoopbackProxyServer>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  servers.clear();
});

async function start(options: ConstructorParameters<typeof LoopbackProxyServer>[0] = {}) {
  const server = new LoopbackProxyServer({
    clientTokenVerifier: createConstantTimeTokenVerifier(TOKEN),
    ...options,
    host: "127.0.0.1",
    port: 0,
  });
  servers.add(server);
  await server.start();
  const address = server.status.address;
  if (address === null) throw new Error("Proxy did not publish an address");
  return { origin: `http://${address.host}:${address.port}`, server };
}

function authHeaders(): Record<string, string> {
  return { authorization: `Bearer ${TOKEN}` };
}

describe("LoopbackProxyServer", () => {
  it("keeps health public, protects v1 routes, and exposes only the exact allowlist", async () => {
    const modelRequests: Array<{ readonly clientVersion?: string }> = [];
    const { origin } = await start({
      models: (request) => {
        modelRequests.push(request);
        return Promise.resolve({ object: "list", data: [{ id: "model-a", object: "model" }] });
      },
    });

    await expect(fetch(`${origin}/health`)).resolves.toMatchObject({ status: 200 });
    expect((await fetch(`${origin}/v1/health`)).status).toBe(401);
    const authenticatedHealth = await fetch(`${origin}/v1/health`, { headers: authHeaders() });
    expect(authenticatedHealth.status).toBe(200);
    await expect(authenticatedHealth.json()).resolves.toEqual({
      status: "ok",
      service: "codex-switcher-router",
    });
    const unauthenticated = await fetch(`${origin}/v1/models`);
    expect(unauthenticated.status).toBe(401);
    await expect(unauthenticated.json()).resolves.toEqual({
      error: { code: "invalid_client", message: "Request could not be completed" },
    });
    const models = await fetch(`${origin}/v1/models?client_version=0.145.0`, {
      headers: authHeaders(),
    });
    expect(models.status).toBe(200);
    await expect(models.json()).resolves.toEqual({
      object: "list",
      data: [{ id: "model-a", object: "model" }],
    });
    expect(modelRequests).toEqual([{ clientVersion: "0.145.0" }]);
    expect((await fetch(`${origin}/v1/files`, { headers: authHeaders() })).status).toBe(404);
    expect(
      (await fetch(`${origin}/v1/models`, { method: "POST", headers: authHeaders() })).status,
    ).toBe(405);
  });

  it("verifies the local bearer token in constant time and never echoes it", async () => {
    const verifier = createConstantTimeTokenVerifier(TOKEN);
    expect(await verifier.verify(TOKEN)).toBe(true);
    expect(await verifier.verify("other-token")).toBe(false);
    expect(() => createConstantTimeTokenVerifier("")).toThrow();

    const { origin } = await start();
    const response = await fetch(`${origin}/v1/models`, {
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(response.status).toBe(401);
    expect(JSON.stringify(await response.json())).not.toContain(TOKEN);
  });

  it("keeps native Authorization separate from the dedicated local capability", async () => {
    const requests: ResponsesProxyRequest[] = [];
    const clientTokenHeader = "x-codex-switcher-client-token";
    const { origin } = await start({
      clientTokenHeader,
      responses: (request) => {
        requests.push(request);
        return Promise.resolve({ status: 204 });
      },
    });
    const nativeAuthorization = "Bearer native-codex-session-token";
    const body = JSON.stringify({ model: "model-a" });

    const health = await fetch(`${origin}/v1/health`, {
      headers: { [clientTokenHeader]: TOKEN },
    });
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({
      status: "ok",
      service: "codex-switcher-router",
    });

    const missingCapability = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: {
        authorization: nativeAuthorization,
        "content-type": "application/json",
      },
      body,
    });
    expect(missingCapability.status).toBe(401);

    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: {
        authorization: nativeAuthorization,
        [clientTokenHeader]: TOKEN,
        "content-type": "application/json",
        originator: "codex_app",
      },
      body,
    });
    expect(response.status).toBe(204);
    expect(requests[0]?.headers).toMatchObject({
      "content-type": "application/json",
      originator: "codex_app",
    });
    expect(requests[0]?.headers).not.toHaveProperty("authorization");
    expect(requests[0]?.headers).not.toHaveProperty(clientTokenHeader);
    expect(JSON.stringify(requests[0])).not.toContain("native-codex-session-token");
    expect(JSON.stringify(requests[0])).not.toContain(TOKEN);
  });

  it("resolves an authenticated one-run pin without forwarding its header upstream", async () => {
    const modelRequests: ProxyModelsRequest[] = [];
    const responseRequests: ResponsesProxyRequest[] = [];
    const { origin } = await start({
      oneRunAccountPinResolver: {
        resolve: (token) => (token === RUN_TOKEN ? ONE_RUN_ACCOUNT_ID : null),
      },
      models: (request) => {
        modelRequests.push(request);
        return Promise.resolve({ object: "list", data: [] });
      },
      responses: (request) => {
        responseRequests.push(request);
        return Promise.resolve({ status: 204 });
      },
    });
    const headers = {
      ...authHeaders(),
      [CODEX_SWITCHER_ONE_RUN_HEADER]: RUN_TOKEN,
    };

    expect((await fetch(`${origin}/v1/models`, { headers })).status).toBe(200);
    expect(modelRequests).toEqual([{ oneRunAccountId: ONE_RUN_ACCOUNT_ID }]);
    expect(
      (
        await fetch(`${origin}/v1/responses`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ model: "model-a" }),
        })
      ).status,
    ).toBe(204);
    expect(responseRequests[0]?.oneRunAccountId).toBe(ONE_RUN_ACCOUNT_ID);
    expect(responseRequests[0]?.headers[CODEX_SWITCHER_ONE_RUN_HEADER]).toBeUndefined();

    const invalid = await fetch(`${origin}/v1/models`, {
      headers: { ...authHeaders(), [CODEX_SWITCHER_ONE_RUN_HEADER]: "invalid" },
    });
    expect(invalid.status).toBe(403);
    expect(await invalid.json()).toMatchObject({ error: { code: "invalid_one_run_pin" } });
  });

  it("parses bounded JSON, strips local authorization, and streams the injected response", async () => {
    const requests: ResponsesProxyRequest[] = [];
    const handler = vi.fn((request: ResponsesProxyRequest) => {
      requests.push(request);
      return Promise.resolve({
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "x-codex-primary-used-percent": "42",
          "x-codex-credits-balance": "3",
          "x-unrelated": "must-not-cross-boundary",
          authorization: "must-not-cross-boundary",
        },
        body: (async function* () {
          await Promise.resolve();
          yield "data: first\n\n";
          yield "data: second\n\n";
        })(),
      });
    });
    const { origin } = await start({ responses: handler });
    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        accept: "text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "model-a", unknown: { preserve: true }, stream: true }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("authorization")).toBeNull();
    expect(response.headers.get("x-codex-primary-used-percent")).toBe("42");
    expect(response.headers.get("x-codex-credits-balance")).toBe("3");
    expect(response.headers.get("x-unrelated")).toBeNull();
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/u);
    expect(await response.text()).toBe("data: first\n\ndata: second\n\n");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(requests[0]).toMatchObject({ body: { model: "model-a", unknown: { preserve: true } } });
    expect(requests[0]?.headers).toMatchObject({
      accept: "text/event-stream",
      "content-type": "application/json",
    });
    expect(requests[0]?.sessionKey).toBeUndefined();
    expect(JSON.stringify(requests[0])).not.toContain(TOKEN);
  });

  it("derives one bounded session key and preserves the allowlisted native session header", async () => {
    const requests: ResponsesProxyRequest[] = [];
    const { origin } = await start({
      responses: (request) => {
        requests.push(request);
        return Promise.resolve({ status: 204 });
      },
    });
    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "content-type": "application/json",
        "x-codex-session-id": "session-from-header",
        "prompt-cache-key": "must-not-be-forwarded",
      },
      body: JSON.stringify({ model: "model-a", prompt_cache_key: "session-from-body" }),
    });
    expect(response.status).toBe(204);
    expect(requests[0]?.sessionKey).toBe("session-from-header");
    expect(requests[0]?.headers).toMatchObject({
      "content-type": "application/json",
      "x-codex-session-id": "session-from-header",
    });

    const bodyFallback = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a", prompt_cache_key: "session-from-body" }),
    });
    expect(bodyFallback.status).toBe(204);
    expect(requests[1]?.sessionKey).toBe("session-from-body");
  });

  it("rejects malformed, encoded, wrong-content-type and oversized requests with stable errors", async () => {
    const { origin } = await start({ maxBodyBytes: 32 });
    const base = { ...authHeaders(), "content-type": "application/json" };
    const malformed = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: base,
      body: "{bad",
    });
    expect(malformed.status).toBe(400);
    const malformedBody: unknown = await malformed.json();
    expect(malformedBody).toMatchObject({ error: { code: "invalid_json" } });
    const wrongType = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "text/plain" },
      body: JSON.stringify({ model: "model-a" }),
    });
    expect(wrongType.status).toBe(415);
    const encoded = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...base, "content-encoding": "gzip" },
      body: JSON.stringify({ model: "model-a" }),
    });
    expect(encoded.status).toBe(415);
    const oversized = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: base,
      body: JSON.stringify({ model: "x".repeat(100) }),
    });
    expect(oversized.status).toBe(400);
    await expect(oversized.json()).resolves.toMatchObject({
      error: { code: "payload_too_large" },
    });
  });

  it("accepts current Codex contexts larger than four MiB within the 512 MiB ingress bound", async () => {
    const { origin } = await start({
      responses: () => Promise.resolve({ status: 204 }),
    });
    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a", input: "x".repeat(4 * 1024 * 1024) }),
    });

    expect(response.status).toBe(204);
  });

  it("returns an explicit unavailable result until upstream selection is composed", async () => {
    const { origin, server } = await start();
    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a" }),
    });
    expect(response.status).toBe(503);
    await server.stop();
    servers.delete(server);
    await expect(fetch(`${origin}/health`)).rejects.toThrow();
  });

  it("holds bounded admission through the complete response stream", async () => {
    let beginStream: (() => void) | undefined;
    const streamStarted = new Promise<void>((resolve) => {
      beginStream = resolve;
    });
    let releaseStream: (() => void) | undefined;
    const streamRelease = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    const admission = new WorkAdmissionController({ maxActive: 1, maxQueued: 0 });
    const { origin } = await start({
      admission,
      responses: () =>
        Promise.resolve({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: (async function* () {
            beginStream?.();
            await streamRelease;
            yield "data: done\n\n";
          })(),
        }),
    });
    const request = {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a", stream: true }),
    };
    const firstPromise = fetch(`${origin}/v1/responses`, request);
    await streamStarted;
    expect(admission.metrics).toMatchObject({ active: 1, queued: 0, saturated: true });

    const overflow = await fetch(`${origin}/v1/responses`, request);
    expect(overflow.status).toBe(429);
    await expect(overflow.json()).resolves.toMatchObject({
      error: { code: "admission_queue_full" },
    });
    expect(admission.metrics.rejectedTotal["queue-full"]).toBe(1);

    releaseStream?.();
    const first = await firstPromise;
    expect(await first.text()).toBe("data: done\n\n");
    expect(admission.metrics).toMatchObject({ active: 0, queued: 0, releasedTotal: 1 });
  });

  it("propagates client cancellation once and releases admission even when upstream is pending", async () => {
    let requestStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    let cancellationObserved: (() => void) | undefined;
    const cancelled = new Promise<void>((resolve) => {
      cancellationObserved = resolve;
    });
    let abortCount = 0;
    const { origin, server } = await start({
      responses: ({ signal }) => {
        requestStarted?.();
        signal.addEventListener(
          "abort",
          () => {
            abortCount += 1;
            cancellationObserved?.();
          },
          { once: true },
        );
        return new Promise<never>(() => undefined);
      },
    });
    const clientAbort = new AbortController();
    const pending = fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a", stream: true }),
      signal: clientAbort.signal,
    });
    await started;
    clientAbort.abort();
    await expect(pending).rejects.toThrow();
    await cancelled;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(server.admissionMetrics).toMatchObject({ active: 0, queued: 0 });
    expect(abortCount).toBe(1);
  });

  it("rejects wildcard bind configuration", () => {
    expect(() => new LoopbackProxyServer({ host: "0.0.0.0" })).toThrow("must be");
    expect(() => new LoopbackProxyServer({ host: "localhost" })).toThrow("must be");
  });
});
