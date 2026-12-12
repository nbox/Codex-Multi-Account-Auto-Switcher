import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { statfs } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { zstdCompressSync } from "node:zlib";

import { CODEX_SWITCHER_ONE_RUN_HEADER, accountId } from "@codex-switcher/core";

import { WorkAdmissionController } from "../admission/admission-controller.js";
import { ReplayableJsonBodyWriter, SpoolCapacityError } from "../body/replayable-json-body.js";
import {
  createConstantTimeTokenVerifier,
  LoopbackProxyServer,
  type RequestBodyEvent,
  type LocalRouteRejectionEvent,
  type ProxyModelsRequest,
  type ResponsesProxyRequest,
  type UnaryProxyRequest,
} from "./loopback-proxy-server.js";

const TOKEN = "local-client-token";
const RUN_TOKEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ONE_RUN_ACCOUNT_ID = accountId("11111111-1111-4111-8111-111111111111");
const servers = new Set<LoopbackProxyServer>();
const MIB = 1024 * 1024;

vi.mock("node:fs/promises", { spy: true });

afterEach(async () => {
  vi.restoreAllMocks();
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

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("LoopbackProxyServer", () => {
  it.each(["identity", "zstd"])(
    "bounds reception inactivity, not total %s upload time or response time",
    async (encoding) => {
      const idle = 250;
      const body = Buffer.from(JSON.stringify({ model: "model-a", input: "slow" }));
      const payload = encoding === "zstd" ? zstdCompressSync(body) : body;
      const responses = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, idle + 50));
        return { status: 204 };
      });
      const onRequestBodyEvent = vi.fn<(event: RequestBodyEvent) => void>();
      const { origin, server } = await start({
        bodyIdleTimeoutMs: idle,
        bodyPreparationIdleTimeoutMs: 200,
        responses,
        onRequestBodyEvent,
      });
      expect(server.sharedHttpServer?.requestTimeout).toBe(0);
      const send = (stall: boolean) =>
        new Promise<number | undefined>((resolve, reject) => {
          const client = httpRequest(
            `${origin}/v1/responses`,
            {
              method: "POST",
              headers: {
                ...authHeaders(),
                "content-type": "application/json",
                "content-encoding": encoding,
                "content-length": payload.byteLength,
              },
            },
            (response) => {
              response.resume();
              resolve(response.statusCode);
            },
          );
          client.on("error", reject);
          client.write(payload.subarray(0, 1));
          if (stall) return;
          let offset = 1;
          const timer = setInterval(() => {
            client.write(payload.subarray(offset, offset + 1));
            offset++;
            if (offset === 6) {
              clearInterval(timer);
              client.end(payload.subarray(offset));
            }
          }, 75);
          client.once("close", () => clearInterval(timer));
        });
      await expect(send(false)).resolves.toBe(204);
      await expect(send(true)).resolves.toBe(408);
      expect(responses).toHaveBeenCalledOnce();
      expect(onRequestBodyEvent).toHaveBeenCalledOnce();
      const [event] = onRequestBodyEvent.mock.calls[0]!;
      expect(event.reasonCode).toBe("request_body_idle_timeout");
      expect(event.requestId).toMatch(/^[0-9a-f-]{36}$/u);
    },
  );

  it.each([
    [
      "identity",
      new SpoolCapacityError(64 * MIB, 64 * 1024, 64 * MIB, 0),
      "disk_headroom",
      "Free disk space",
    ],
    [
      "zstd",
      new SpoolCapacityError(64 * MIB + 64 * 1024, 64 * 1024, 64 * MIB, 64 * 1024),
      "disk_headroom",
      "Other writes are using the remaining disk space",
    ],
    ["zstd", new Error("spool-budget-exhausted"), "spool_budget", "Wait for other requests"],
    [
      "zstd",
      Object.assign(new Error("no space"), { code: "ENOSPC" }),
      "disk_full",
      "Free disk space",
    ],
    [
      "identity",
      Object.assign(new Error("disk quota"), { code: "EDQUOT" }),
      "disk_quota",
      "The system disk quota was reached",
    ],
  ])(
    "returns a correlated 507 for a %s upload before the client finishes (%s)",
    async (encoding, error, storageFailure, instruction) => {
      vi.spyOn(ReplayableJsonBodyWriter.prototype, "write").mockRejectedValueOnce(error);
      const responses = vi.fn();
      const onRequestBodyEvent = vi.fn<(event: RequestBodyEvent) => void>();
      const { origin, server } = await start({ responses, onRequestBodyEvent });
      const raw = Buffer.from(JSON.stringify({ model: "model-a", input: "test" }));
      const body = encoding === "zstd" ? zstdCompressSync(raw) : raw;
      const received = await new Promise<{
        readonly status: number | undefined;
        readonly requestId: string | undefined;
        readonly connection: string | undefined;
        readonly text: string;
      }>((resolve, reject) => {
        const client = httpRequest(
          `${origin}/v1/responses`,
          {
            method: "POST",
            headers: {
              ...authHeaders(),
              "content-type": "application/json",
              "content-encoding": encoding,
              "content-length": body.byteLength + 64,
            },
          },
          (response) => {
            let text = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => {
              text += chunk;
            });
            response.once("error", reject);
            response.once("end", () => {
              resolve({
                status: response.statusCode,
                requestId: response.headers["x-request-id"] as string | undefined,
                connection: response.headers.connection,
                text,
              });
            });
          },
        );
        client.on("error", reject);
        client.setTimeout(3_000, () => client.destroy(new Error("Missing local error response")));
        client.write(body);
      });
      expect(received.status).toBe(507);
      expect(received.connection).toBe("close");
      expect(received.requestId).toMatch(/^[0-9a-f-]{36}$/u);
      const failure = JSON.parse(received.text) as {
        readonly error: { readonly code: string; readonly message: string };
      };
      expect(failure.error.code).toBe("insufficient_local_storage");
      expect(failure.error.message).toContain(instruction);
      expect(onRequestBodyEvent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          outcome: "rejected",
          phase: "prepare",
          status: 507,
          storageFailure,
          requestId: received.requestId,
        }),
      );
      const event = onRequestBodyEvent.mock.calls[0]?.[0];
      expect(event?.durationMs).toBeGreaterThanOrEqual(0);
      expect(event?.storageCapacity).toEqual(
        error instanceof SpoolCapacityError
          ? {
              availableBytes: error.availableBytes,
              requestedBytes: error.requestedBytes,
              headroomBytes: error.headroomBytes,
              pendingBytes: error.pendingBytes,
            }
          : undefined,
      );
      expect(responses).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(server.admissionMetrics.active).toBe(0));
      await expect(fetch(`${origin}/health`)).resolves.toMatchObject({ status: 200 });
    },
  );

  it("ends an inactive local finalization, never forwarding a late body", async () => {
    const stalled = latch();
    vi.spyOn(ReplayableJsonBodyWriter.prototype, "finish").mockImplementationOnce(async function (
      this: ReplayableJsonBodyWriter,
    ) {
      await stalled.promise;
      return this.finish();
    });
    const responses = vi.fn();
    const onRequestBodyEvent = vi.fn<(event: RequestBodyEvent) => void>();
    const { origin, server } = await start({
      responses,
      onRequestBodyEvent,
      bodyPreparationIdleTimeoutMs: 80,
    });
    try {
      const response = await fetch(`${origin}/v1/responses`, {
        method: "POST",
        headers: { ...authHeaders(), "content-type": "application/json" },
        body: '{"model":"model-a"}',
        signal: AbortSignal.timeout(3_000),
      });
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "request_body_preparation_timeout" },
      });
      expect(onRequestBodyEvent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          phase: "prepare",
          status: 503,
          requestId: response.headers.get("x-request-id"),
        }),
      );
      expect(server.admissionMetrics.active).toBe(1);
    } finally {
      stalled.resolve();
    }
    await vi.waitFor(() => expect(server.admissionMetrics.active).toBe(0));
    expect(responses).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "separates local I/O from peer inactivity (peer resumes: %s)",
    async (resumes) => {
      const writing = latch();
      const releaseWrite = latch();
      vi.spyOn(ReplayableJsonBodyWriter.prototype, "write").mockImplementationOnce(async function (
        this: ReplayableJsonBodyWriter,
        chunk,
      ) {
        writing.resolve();
        await releaseWrite.promise;
        await this.write(chunk);
      });
      const { origin, server } = await start({
        bodyIdleTimeoutMs: 200,
        bodyPreparationIdleTimeoutMs: 2_000,
        responses: () => Promise.resolve({ status: 204 }),
      });
      let upload: IncomingMessage | undefined;
      server.sharedHttpServer!.prependOnceListener("request", (request) => {
        upload = request;
      });
      const received = new Promise<number | undefined>((resolve, reject) => {
        const client = httpRequest(
          `${origin}/v1/responses`,
          { method: "POST", headers: { ...authHeaders(), "content-type": "application/json" } },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        );
        client.once("error", reject);
        client.setTimeout(3_000, () => client.destroy(new Error("Upload did not finish")));
        client.write('{"model":"model-a",');
        void writing.promise
          .then(() => {
            // A raw socket timeout can fire while the upload is suspended on
            // local I/O. The local preparation watchdog owns that case.
            releaseWrite.resolve(); // Write resumes at the next microtask, not yet.
            expect(upload?.socket.emit("timeout")).toBe(true);
            if (resumes) client.end('"input":"complete"}');
          })
          .catch((error: unknown) => {
            client.destroy();
            reject(error instanceof Error ? error : new Error("Could not simulate upload timeout"));
          });
      });
      await expect(received).resolves.toBe(resumes ? 204 : 408);
    },
  );

  it("does not apply the local preparation timer to gaps in an upstream stream", async () => {
    const localIdle = 70;
    const { origin } = await start({
      bodyPreparationIdleTimeoutMs: localIdle,
      responses: async () => {
        await new Promise((resolve) => setTimeout(resolve, localIdle * 3));
        return {
          status: 200,
          body: (async function* () {
            yield "first";
            await new Promise((resolve) => setTimeout(resolve, localIdle * 3));
            yield "last";
          })(),
        };
      },
    });
    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: '{"model":"model-a"}',
      signal: AbortSignal.timeout(3_000),
    });
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("firstlast");
  });

  it("does not close an already received upload while the local body reader drains", async () => {
    const { origin, server } = await start({
      responses: () => Promise.resolve({ status: 204 }),
    });
    const onComplete = vi.fn();
    server.sharedHttpServer!.prependOnceListener("request", (request) => {
      request.prependOnceListener("end", () => {
        if (request.complete) {
          onComplete();
          request.socket.emit("timeout");
        }
      });
    });
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const client = httpRequest(
        `${origin}/v1/responses`,
        {
          method: "POST",
          headers: { ...authHeaders(), "content-type": "application/json" },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      client.once("error", reject);
      client.write('{"model":');
      setTimeout(() => client.end('"model-a"}'), 50);
    });
    expect(status).toBe(204);
    expect(onComplete).toHaveBeenCalledOnce();
  });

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
    expect(
      (
        await fetch(`${origin}/backend-api/codex/models`, {
          headers: authHeaders(),
        })
      ).status,
    ).toBe(200);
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

    const onLocalRouteRejection = vi.fn<(event: LocalRouteRejectionEvent) => void>();
    const responses = vi.fn();
    const { origin } = await start({ onLocalRouteRejection, responses });
    const response = await fetch(`${origin}/backend-api/codex/responses`, {
      method: "POST",
      headers: { authorization: "Bearer wrong-token" },
      body: "private request",
    });
    expect(response.status).toBe(401);
    expect(JSON.stringify(await response.json())).not.toContain(TOKEN);
    expect(responses).not.toHaveBeenCalled();
    expect(onLocalRouteRejection).toHaveBeenCalledOnce();
    expect(onLocalRouteRejection.mock.calls[0]?.[0]).toMatchObject({
      route: "responses",
      method: "POST",
      status: 401,
      reasonCode: "invalid_client",
      requestId: response.headers.get("x-request-id"),
    });
    expect(onLocalRouteRejection.mock.calls[0]?.[0].durationMs).toBeGreaterThanOrEqual(0);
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
    expect(requests[0]?.bodyByteLength).toBe(
      Buffer.byteLength(
        JSON.stringify({ model: "model-a", unknown: { preserve: true }, stream: true }),
        "utf8",
      ),
    );
    expect(requests[0]?.headers).toMatchObject({
      accept: "text/event-stream",
      "content-type": "application/json",
    });
    expect(requests[0]?.sessionKey).toBeUndefined();
    expect(JSON.stringify(requests[0])).not.toContain(TOKEN);
  });

  it("routes the fixed unary Codex endpoint allowlist without becoming an open proxy", async () => {
    const requests: UnaryProxyRequest[] = [];
    const { origin } = await start({
      unary: (request) => {
        requests.push(request);
        return Promise.resolve({
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-codex-imagegen-request-id": "image-request-1",
            "set-cookie": "must-not-cross-boundary",
          },
          body: JSON.stringify({ data: [{ b64_json: "opaque" }] }),
        });
      },
    });
    const headers = {
      ...authHeaders(),
      "content-type": "application/json",
      "x-client-request-id": "client-request-1",
      "x-codex-routing-hint": "model=gpt-image-1",
      "x-oai-attestation": "opaque-attestation",
    };

    const response = await fetch(`${origin}/backend-api/codex/images/generations`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "gpt-image-1", prompt: "draw" }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("x-codex-imagegen-request-id")).toBe("image-request-1");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      route: "images-generations",
      requestKind: "image-generation",
      body: { model: "gpt-image-1", prompt: "draw" },
      headers: {
        "x-client-request-id": "client-request-1",
        "x-codex-routing-hint": "model=gpt-image-1",
        "x-oai-attestation": "opaque-attestation",
      },
    });
    expect(JSON.stringify(requests[0])).not.toContain(TOKEN);
    const realtime = await fetch(`${origin}/v1/realtime/calls`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "gpt-realtime" }),
    });
    expect(realtime.status).toBe(501);
    await expect(realtime.json()).resolves.toMatchObject({
      error: { code: "capability_not_supported" },
    });
    expect(
      (
        await fetch(`${origin}/v1/anything/else`, {
          method: "POST",
          headers,
          body: JSON.stringify({ model: "gpt-image-1" }),
        })
      ).status,
    ).toBe(404);
  });

  it("does not invite built-in Codex to retry an ambiguous image generation", async () => {
    const unary = vi.fn().mockResolvedValue({
      status: 502,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: { code: "ambiguous_upstream_result" } }),
    });
    const { origin } = await start({
      unary,
      clientTokenHeader: "x-codex-switcher-client-token",
      nativeBearerVerifier: { verify: (token) => Promise.resolve(token === "trusted-native") },
    });
    const dispatch = async (target: string) => {
      const request = () =>
        fetch(`${origin}/backend-api/codex/${target}`, {
          method: "POST",
          headers: { authorization: "Bearer trusted-native", "content-type": "application/json" },
          body: '{"model":"test"}',
        });
      const response = await request();
      if (response.status < 500) return response;
      await response.text();
      return request();
    };
    const image = await dispatch("images/generations");
    expect(image.status).toBe(409);
    await expect(image.json()).resolves.toMatchObject({
      error: { code: "ambiguous_upstream_result" },
    });
    expect(unary).toHaveBeenCalledTimes(1);
    unary.mockClear();
    const compact = await dispatch("responses/compact");
    expect(compact.status).toBe(502);
    await compact.text();
    expect(unary).toHaveBeenCalledTimes(2);
  });

  it("reports rejected local routes without logging raw paths or query values", async () => {
    const events: Array<{
      readonly route: string;
      readonly method: string;
      readonly status: number;
      readonly reasonCode: string;
    }> = [];
    const { origin } = await start({ onLocalRouteRejection: (event) => events.push(event) });

    await fetch(`${origin}/v1/private-route?token=secret`, {
      headers: authHeaders(),
    });
    await fetch(`${origin}/v1/images/edits`, {
      method: "GET",
      headers: authHeaders(),
    });

    expect(events).toMatchObject([
      { route: "unknown", method: "GET", status: 404, reasonCode: "not_found" },
      {
        route: "images-edits",
        method: "GET",
        status: 405,
        reasonCode: "method_not_allowed",
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("private-route");
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it("signals HTTP fallback for a native WebSocket handshake when WebSockets are disabled", async () => {
    const events: Array<{ readonly status: number; readonly reasonCode: string }> = [];
    const { origin } = await start({
      webSocketResponses: false,
      onLocalRouteRejection: (event) => events.push(event),
    });

    const response = await fetch(`${origin}/v1/responses`, {
      method: "GET",
      headers: authHeaders(),
    });

    expect(response.status).toBe(426);
    expect(response.headers.get("upgrade")).toBe("websocket");
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "upgrade_required" },
    });
    expect(events).toEqual([
      expect.objectContaining({ status: 426, reasonCode: "upgrade_required" }),
    ]);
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

  it("accepts bounded Zstd requests emitted by Codex HTTP fallback", async () => {
    const requests: ResponsesProxyRequest[] = [];
    const { origin } = await start({
      responses: (request) => {
        requests.push(request);
        return Promise.resolve({ status: 204 });
      },
    });
    const compressed = zstdCompressSync(
      Buffer.from(JSON.stringify({ model: "model-a", input: "compressed request" })),
    );

    const response = await fetch(`${origin}/backend-api/codex/responses`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "content-encoding": "zstd",
        "content-type": "application/json",
      },
      body: compressed,
    });

    expect(response.status).toBe(204);
    expect(requests[0]?.body).toEqual({ model: "model-a", input: "compressed request" });
    expect(requests[0]?.headers).not.toHaveProperty("content-encoding");
  });

  it("rejects malformed and decompression-bomb Zstd bodies within the configured bound", async () => {
    const { origin } = await start({
      maxBodyBytes: 128,
      responses: () => Promise.resolve({ status: 204 }),
    });
    const headers = {
      ...authHeaders(),
      "content-encoding": "zstd",
      "content-type": "application/json",
    };
    const malformed = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers,
      body: Buffer.from("not-zstd"),
    });
    expect(malformed.status).toBe(400);
    await expect(malformed.json()).resolves.toMatchObject({
      error: { code: "invalid_compressed_body" },
    });

    const oversized = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers,
      body: zstdCompressSync(
        Buffer.from(JSON.stringify({ model: "model-a", input: "x".repeat(1_024) })),
      ),
    });
    expect(oversized.status).toBe(400);
    await expect(oversized.json()).resolves.toMatchObject({
      error: { code: "payload_too_large" },
    });

    const compressedIngress = zstdCompressSync(
      Buffer.from(
        JSON.stringify({ model: "model-a", input: randomBytes(1_024).toString("base64") }),
      ),
    );
    expect(compressedIngress.byteLength).toBeGreaterThan(128);
    const ingressOversized = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers,
      body: compressedIngress,
    });
    expect(ingressOversized.status).toBe(400);
    await expect(ingressOversized.json()).resolves.toMatchObject({
      error: { code: "payload_too_large" },
    });
    await expect(fetch(`${origin}/health`)).resolves.toMatchObject({ status: 200 });
  });

  it("survives a client abort while decoding a Zstd request", async () => {
    const { origin } = await start({
      responses: () => Promise.resolve({ status: 204 }),
    });
    const compressed = zstdCompressSync(
      Buffer.from(JSON.stringify({ model: "model-a", input: "partial request" })),
    );
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(compressed.subarray(0, Math.max(1, compressed.byteLength - 1)));
      },
    });
    const pending = fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "content-encoding": "zstd",
        "content-type": "application/json",
      },
      body,
      signal: controller.signal,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    setTimeout(() => controller.abort(), 20);

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(fetch(`${origin}/health`)).resolves.toMatchObject({ status: 200 });
  });

  it("accepts a 10 MiB decoded Codex context with only 400 MiB free", async () => {
    const statfsResult = await statfs(".");
    vi.mocked(statfs).mockResolvedValue({
      ...statfsResult,
      bavail: Math.floor((400 * MIB) / statfsResult.bsize),
    });
    const onRequestBodyEvent = vi.fn<(event: RequestBodyEvent) => void>();
    const responses = vi.fn(() => Promise.resolve({ status: 204 }));
    const { origin } = await start({ responses, onRequestBodyEvent });
    const body = JSON.stringify({ model: "model-a", input: "x".repeat(10 * MIB) });
    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "content-type": "application/json",
        "content-encoding": "zstd",
      },
      body: zstdCompressSync(Buffer.from(body)),
    });

    expect(response.status).toBe(204);
    expect(onRequestBodyEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        phase: "prepare",
        outcome: "spooled",
        storage: "file",
        forwardedBytes: Buffer.byteLength(body),
        requestId: response.headers.get("x-request-id"),
      }),
    );
    expect(responses).toHaveBeenCalledOnce();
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
    const onLocalAdmissionRejection = vi.fn();
    const { origin } = await start({
      admission,
      onLocalAdmissionRejection,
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
    expect(onLocalAdmissionRejection).toHaveBeenCalledWith({
      transport: "http",
      route: "responses",
      status: 429,
      reasonCode: "queue-full",
      active: 1,
      queued: 0,
      maxActive: 1,
      maxQueued: 0,
    });
    expect(JSON.stringify(onLocalAdmissionRejection.mock.calls)).not.toContain(TOKEN);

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

  it("releases active capacity during recovery and reacquires behind other work", async () => {
    let markParked: () => void = () => undefined;
    const parked = new Promise<void>((resolve) => {
      markParked = resolve;
    });
    let releaseWait: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      releaseWait = resolve;
    });
    let markOtherStarted: () => void = () => undefined;
    const otherStarted = new Promise<void>((resolve) => {
      markOtherStarted = resolve;
    });
    let releaseOther: () => void = () => undefined;
    const otherWait = new Promise<void>((resolve) => {
      releaseOther = resolve;
    });
    let markResumeStarted: () => void = () => undefined;
    const resumeStarted = new Promise<void>((resolve) => {
      markResumeStarted = resolve;
    });
    const admission = new WorkAdmissionController({ maxActive: 1, maxQueued: 1, maxParked: 1 });
    let calls = 0;
    const { origin } = await start({
      admission,
      responses: async ({ recoveryAdmission }) => {
        calls += 1;
        if (calls === 1) {
          expect(recoveryAdmission?.pause()).toBe(true);
          markParked();
          await wait;
          const resumed = recoveryAdmission!.resume();
          markResumeStarted();
          await resumed;
          expect(admission.metrics).toMatchObject({ active: 1, queued: 0, parked: 0 });
          return { status: 200, body: "recovered" };
        }
        markOtherStarted();
        await otherWait;
        return { status: 200, body: "other" };
      },
    });
    const options = {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a" }),
    };
    const first = fetch(`${origin}/v1/responses`, options);
    await parked;
    expect(admission.metrics).toMatchObject({ active: 0, parked: 1 });
    const second = fetch(`${origin}/v1/responses`, options);
    await otherStarted;
    expect(admission.metrics).toMatchObject({ active: 1, parked: 1 });
    releaseWait();
    await resumeStarted;
    expect(admission.metrics).toMatchObject({ active: 1, queued: 1, parked: 1 });
    releaseOther();
    expect(await (await second).text()).toBe("other");
    expect(await (await first).text()).toBe("recovered");
    expect(admission.metrics).toMatchObject({ active: 0, queued: 0, parked: 0, peakActive: 1 });
  });

  it("honors the recovery caller's cancellation signal while admission is queued", async () => {
    const admission = new WorkAdmissionController({ maxActive: 1 });
    const { origin } = await start({
      admission,
      responses: async ({ recoveryAdmission }) => {
        expect(recoveryAdmission?.pause()).toBe(true);
        const blocker = await admission.acquire({ requestId: "recovery-blocker" });
        const controller = new AbortController();
        const resumed = recoveryAdmission!.resume(controller.signal);
        expect(admission.metrics).toMatchObject({ active: 1, queued: 1, parked: 1 });
        controller.abort(new DOMException("Recovery deadline exceeded", "TimeoutError"));
        await expect(resumed).rejects.toThrow();
        expect(admission.metrics).toMatchObject({ active: 1, queued: 0, parked: 0 });
        blocker.release();
        return { status: 504, body: "retry_timeout" };
      },
    });
    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a" }),
    });
    expect(response.status).toBe(504);
    expect(await response.text()).toBe("retry_timeout");
    expect(admission.metrics).toMatchObject({ active: 0, queued: 0, parked: 0 });
  });

  it("releases a late recovery lease after the HTTP request has finished", async () => {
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
    const { origin } = await start({
      admission,
      responses: ({ recoveryAdmission }) => {
        expect(recoveryAdmission?.pause()).toBe(true);
        interceptResume = true;
        resumed = recoveryAdmission!.resume(new AbortController().signal);
        return Promise.resolve({ status: 504, body: "retry_timeout" });
      },
    });
    const response = await fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a" }),
    });
    expect(response.status).toBe(504);
    await response.text();
    expect(admission.metrics).toMatchObject({ active: 0, queued: 0, parked: 0 });
    const outcome = expect(resumed).rejects.toThrow("Request finished");
    resolveLate(await acquire({ requestId: "late-http-recovery" }));
    await outcome;
    expect(admission.metrics).toMatchObject({ active: 0, queued: 0, parked: 0, admittedTotal: 2 });
  });

  it("rejects recovery parking overflow without releasing the active owner", async () => {
    let markParked: () => void = () => undefined;
    const parked = new Promise<void>((resolve) => {
      markParked = resolve;
    });
    let releaseWait: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      releaseWait = resolve;
    });
    const admission = new WorkAdmissionController({ maxActive: 1, maxQueued: 0, maxParked: 1 });
    let calls = 0;
    const { origin } = await start({
      admission,
      responses: async ({ recoveryAdmission }) => {
        calls += 1;
        if (calls === 1) {
          expect(recoveryAdmission?.pause()).toBe(true);
          markParked();
          await wait;
          await recoveryAdmission?.resume();
          return { status: 204 };
        }
        expect(recoveryAdmission?.pause()).toBe(false);
        expect(admission.metrics).toMatchObject({ active: 1, parked: 1 });
        return { status: 429, body: "recovery_capacity" };
      },
    });
    const options = {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a" }),
    };
    const first = fetch(`${origin}/v1/responses`, options);
    await parked;
    const overflow = await fetch(`${origin}/v1/responses`, options);
    expect(overflow.status).toBe(429);
    expect(await overflow.text()).toBe("recovery_capacity");
    expect(admission.metrics).toMatchObject({ active: 0, parked: 1 });
    releaseWait();
    expect((await first).status).toBe(204);
    expect(admission.metrics).toMatchObject({ active: 0, parked: 0 });
  });

  it("cleans a parked recovery slot on client disconnect", async () => {
    let markParked: () => void = () => undefined;
    const parked = new Promise<void>((resolve) => {
      markParked = resolve;
    });
    const admission = new WorkAdmissionController({ maxActive: 1, maxParked: 1 });
    const { origin } = await start({
      admission,
      responses: ({ recoveryAdmission }) => {
        expect(recoveryAdmission?.pause()).toBe(true);
        markParked();
        return new Promise<never>(() => undefined);
      },
    });
    const abortController = new AbortController();
    const pending = fetch(`${origin}/v1/responses`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ model: "model-a" }),
      signal: abortController.signal,
    });
    await parked;
    expect(admission.metrics).toMatchObject({ active: 0, parked: 1 });
    const cancelled = expect(pending).rejects.toThrow();
    abortController.abort();
    await cancelled;
    await admission.waitForIdle();
    expect(admission.metrics).toMatchObject({ active: 0, queued: 0, parked: 0 });
  });

  it("rejects wildcard bind configuration", () => {
    expect(() => new LoopbackProxyServer({ host: "0.0.0.0" })).toThrow("must be");
    expect(() => new LoopbackProxyServer({ host: "localhost" })).toThrow("must be");
  });
});
