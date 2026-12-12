import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { readCodexProfileIdentity } from "@codex-switcher/codex-integration";
import { accountId, type RoutingEvent } from "@codex-switcher/core";
import {
  openMetadataDatabase,
  openEncryptedCredentialVault,
  SqliteAccountRepository,
  SqliteRoutingHistoryRepository,
} from "@codex-switcher/storage";
import type { AccountUpstreamPort, RouterProtocolTraceEvent } from "@codex-switcher/router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FreshAccountCredentialPort } from "../accounts/fresh-account-credential-port.js";
import { NativeAuthModeManager } from "../integration/native-auth-mode.js";
import {
  DesktopRouterRuntime,
  type DesktopRouterRuntimeOptions,
} from "./desktop-router-runtime.js";

const ACCOUNT = accountId("22222222-2222-4222-8222-222222222222");
const TOKEN = "synthetic-shutdown-local-token";
const NOW = "2026-10-02T00:00:00.000Z";
const tempDirectories: string[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function frame(text: string): Buffer {
  const bytes = Buffer.from(text);
  const mask = Buffer.from([1, 2, 3, 4]);
  const header = bytes.length < 126 ? 2 : 4;
  const output = Buffer.alloc(header + 4 + bytes.length);
  output[0] = 0x81;
  output[1] = 0x80 | (bytes.length < 126 ? bytes.length : 126);
  if (header === 4) output.writeUInt16BE(bytes.length, 2);
  mask.copy(output, header);
  for (let index = 0; index < bytes.length; index++)
    output[header + 4 + index] = bytes[index]! ^ mask[index % 4]!;
  return output;
}

async function request(router: DesktopRouterRuntime, transport: string) {
  const port = router.status.address!.port;
  if (transport.startsWith("http")) {
    const route =
      transport === "http-compact" ? "/backend-api/codex/responses/compact" : "/v1/responses";
    const pending = fetch(`http://127.0.0.1:${String(port)}${route}`, {
      method: "POST",
      headers: { "x-codex-switcher-client-token": TOKEN, "content-type": "application/json" },
      body: '{"model":"gpt-fixture","input":"fixture"}',
    })
      .then(async (response) => ({ status: response.status, body: await response.text() }))
      .catch(() => undefined);
    return { pending, close: () => {} };
  }
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.on("error", () => {});
  await new Promise<void>((done) => socket.once("connect", done));
  const upgrade = new Promise<Buffer>((done) => socket.once("data", done));
  socket.write(
    [
      "GET /v1/responses HTTP/1.1",
      `Host: 127.0.0.1:${String(port)}`,
      "Connection: Upgrade",
      "Upgrade: websocket",
      "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==",
      `X-Codex-Switcher-Client-Token: ${TOKEN}`,
      "",
      "",
    ].join("\r\n"),
  );
  expect((await upgrade).toString()).toContain("101 Switching Protocols");
  socket.write(
    frame(
      JSON.stringify({
        type: "response.create",
        model: "gpt-fixture",
        input: "fixture",
        ...(transport === "prewarm" ? { generate: false } : {}),
      }),
    ),
  );
  return { pending: Promise.resolve(), socket, close: () => socket.destroy() };
}

function options(
  overrides: Partial<DesktopRouterRuntimeOptions> = {},
): DesktopRouterRuntimeOptions {
  return {
    host: "127.0.0.1",
    port: 0,
    localToken: TOKEN,
    // Exercise shutdown on both transports even when the product defaults to HTTP-only.
    features: { quotaProbes: true, webSocketResponses: true },
    selector: {
      select: () => Promise.resolve({ accountId: ACCOUNT, providerAccountId: "fixture" }),
    },
    credentials: {
      get: () => Promise.resolve({ accessToken: "fixture-secret", providerAccountId: "fixture" }),
    },
    events: { append: () => {} },
    responseAnchors: {
      resolveOwner: () => Promise.resolve(null),
      recordOwner: () => Promise.resolve(),
    },
    upstream: { send: () => Promise.resolve({ status: 200, body: "data: ok\n\n" }) },
    unaryUpstream: { send: () => Promise.resolve({ status: 200, body: "{}" }) },
    websocketUpstream: { connect: () => Promise.reject(new Error("unused prewarm upstream")) },
    ...overrides,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

describe("desktop router stop diagnostics", () => {
  it("correlates new and anchored HTTP turns from local ingress through delivery", async () => {
    const traces: RouterProtocolTraceEvent[] = [];
    const secretAnchor = "resp_fixture-not-for-logs";
    const router = new DesktopRouterRuntime(
      options({
        features: { quotaProbes: true, webSocketResponses: false },
        protocolTrace: (event) => traces.push(event),
        responseAnchors: {
          resolveOwner: () => Promise.resolve(ACCOUNT),
          recordOwner: () => Promise.resolve(),
        },
      }),
    );
    await router.start();
    try {
      const base = router.connection()!.baseUrl;
      expect(
        (await fetch(`${base}/health`, { headers: { "x-codex-switcher-client-token": TOKEN } }))
          .status,
      ).toBe(200);
      expect(traces).toEqual([]);
      for (const anchored of [false, true]) {
        const response = await fetch(`${base}/responses`, {
          method: "POST",
          headers: { "x-codex-switcher-client-token": TOKEN, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-fixture",
            input: "private fixture input",
            ...(anchored ? { previous_response_id: secretAnchor } : {}),
          }),
        });
        expect(response.status).toBe(200);
        await response.text();
        const id = response.headers.get("x-request-id");
        const forTurn = () => traces.filter((event) => event.requestId === id);
        await vi.waitFor(() =>
          expect(forTurn().at(-1)).toMatchObject({ phase: "downstream", downstreamStatus: 200 }),
        );
        expect(forTurn().map((event) => event.phase)).toEqual(
          expect.arrayContaining([
            "ingress",
            "accepted",
            "account-selection",
            "upstream-send",
            "upstream-headers",
            "terminal",
            "downstream",
          ]),
        );
        expect(forTurn().find((event) => event.phase === "upstream-send")).toMatchObject({
          accountSlot: 1,
          sendOrdinal: 1,
          accountChanged: false,
        });
        expect(forTurn().find((event) => event.phase === "accepted")).toMatchObject({
          previousResponseIdPresent: anchored,
        });
      }
      const rejected = await fetch(`${base}/responses`, { method: "POST" });
      expect(rejected.status).toBe(401);
      await rejected.text();
      const rejectionTrace = () =>
        traces.filter((event) => event.requestId === rejected.headers.get("x-request-id"));
      await vi.waitFor(() =>
        expect(rejectionTrace().map((event) => event.phase)).toEqual(["ingress", "downstream"]),
      );
      expect(rejectionTrace().at(-1)?.downstreamStatus).toBe(401);
      expect(JSON.stringify(traces)).not.toMatch(
        /fixture-secret|private fixture input|resp_fixture-not-for-logs/,
      );
    } finally {
      await router.stop();
    }
  });

  it.each([
    [503, "model_at_capacity", "capacity", "attempts"],
    [429, "usage_limit_reached", "quota", "bound-quota"],
  ] as const)(
    "reports HTTP %s once without retaining provider text",
    async (status, code, reason, stopReason) => {
      const onRecoveryStopped = vi.fn();
      const send = vi.fn<AccountUpstreamPort["send"]>().mockResolvedValue({
        status,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code, message: "private fixture response" } }),
      });
      const router = new DesktopRouterRuntime(
        options({
          onRecoveryStopped,
          upstream: { send },
          responseAnchors: {
            resolveOwner: () => Promise.resolve(ACCOUNT),
            recordOwner: () => Promise.resolve(),
          },
          retryPolicy: () =>
            Promise.resolve({
              retryTransientErrors: true,
              retryCapacityErrors: true,
              maxAttempts: status === 503 ? 1 : 2,
              maxAttemptsPerAccount: 1,
            }),
        }),
      );
      await router.start();
      try {
        const response = await fetch(`${router.connection()!.baseUrl}/responses`, {
          method: "POST",
          headers: { "x-codex-switcher-client-token": TOKEN, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-fixture",
            input: "private fixture request",
            ...(status === 429 ? { previous_response_id: "resp_fixture" } : {}),
          }),
        });
        expect(response.status).toBe(status);
        await response.text();
        expect(send).toHaveBeenCalledOnce();
        expect(onRecoveryStopped).toHaveBeenCalledExactlyOnceWith(router.lastRecoveryStop);
        expect(router.lastRecoveryStop).toMatchObject({ attempt: 1, reason, stopReason });
        expect(JSON.stringify(router.lastRecoveryStop)).not.toContain("private fixture");
        expect(router.recoveries).toEqual([]);
      } finally {
        await router.stop();
      }
      expect(router.lastRecoveryStop).toBeUndefined();
    },
  );
});

describe("desktop router shutdown owner boundary", () => {
  it("advertises diagnostic binding only with native admission and keeps selected upstream credentials separate", async () => {
    const send = vi
      .fn<AccountUpstreamPort["send"]>()
      .mockResolvedValue({ status: 200, body: "data: ok\n\n" });
    const verifyNativeBearer = vi.fn((token: string) =>
      Promise.resolve(token === "trusted-native"),
    );
    const router = new DesktopRouterRuntime(options({ verifyNativeBearer, upstream: { send } }));
    await router.start();
    try {
      expect(router.connection()).toMatchObject({ nativeProviderDiagnostic: true });
      const response = await fetch(`${router.connection()!.baseUrl}/responses`, {
        method: "POST",
        headers: { authorization: "Bearer trusted-native", "content-type": "application/json" },
        body: '{"model":"gpt-fixture","input":"fixture"}',
      });
      expect(response.status).toBe(200);
      await response.text();
      expect(verifyNativeBearer).toHaveBeenCalledWith("trusted-native");
      expect(send).toHaveBeenCalledTimes(1);
      const serialized = JSON.stringify(send.mock.calls[0]);
      expect(serialized).toContain("fixture-secret");
      expect(serialized).not.toContain("trusted-native");
    } finally {
      await router.stop();
    }
  });

  it.each(["http", "http-compact", "websocket", "prewarm"])(
    "drains real native/vault/SQLite ownership for %s without late callbacks",
    async (transport) => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), "codex-native-shutdown-test-"));
      tempDirectories.push(directory);
      const codexHome = path.join(directory, "codex");
      const dataDirectory = path.join(directory, "data");
      await fs.mkdir(codexHome, { mode: 0o700 });
      await fs.mkdir(dataDirectory, { mode: 0o700 });
      const jwt = (value: unknown) =>
        `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify(value)).toString("base64url")}.fixture`;
      const accessToken = jwt({
        sub: "fixture",
        email: "fixture@example.invalid",
        exp: 1_900_000_000,
        "https://api.openai.com/auth": { chatgpt_account_id: "fixture" },
      });
      const idToken = jwt({ sub: "fixture", email: "fixture@example.invalid" });
      const secret = {
        accessToken,
        idToken,
        refreshToken: "fixture-refresh",
        accountId: "fixture",
        tokenVersion: 1,
      };
      const auth = JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: accessToken,
          id_token: idToken,
          refresh_token: secret.refreshToken,
          account_id: "fixture",
        },
      });
      const authPath = path.join(codexHome, "auth.json");
      await fs.writeFile(authPath, auth, { mode: 0o600 });
      await fs.writeFile(
        path.join(dataDirectory, "native-auth-mode.json"),
        JSON.stringify({
          schemaVersion: 1,
          mode: "automatic-router",
          profileIdentity: await readCodexProfileIdentity(codexHome),
          activeAccountId: null,
          interfaceAccountId: ACCOUNT,
          originalAuthCiphertext: null,
          installedAuthSha256: createHash("sha256").update(auth).digest("hex"),
          trustedVaultCredentialDigest: null,
          operation: null,
          updatedAt: NOW,
        }),
        { mode: 0o600 },
      );
      const database = await openMetadataDatabase(":memory:", { now: () => NOW });
      const accounts = new SqliteAccountRepository(database);
      await accounts.create({
        id: ACCOUNT,
        email: "fixture@example.invalid",
        normalizedEmail: "fixture@example.invalid",
        enabled: true,
        status: "ready",
        routingPriority: 3,
        manuallyPinned: false,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const history = new SqliteRoutingHistoryRepository(database);
      const result = await openEncryptedCredentialVault({
        store: { load: () => Promise.resolve(null), save: () => Promise.resolve() },
        keyProtector: {
          isAvailable: () => true,
          protect: (key) => Promise.resolve(Uint8Array.from(key)),
          unprotect: (key) => Promise.resolve(Uint8Array.from(key)),
        },
      });
      if (result.state !== "ready") throw new Error("Fixture vault is unavailable");
      const vault = result.vault;
      await vault.put(ACCOUNT, secret);
      const native = await NativeAuthModeManager.open({
        dataDirectory,
        codexHome,
        accounts,
        vault,
        secureStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (value) => Buffer.from(value),
          decryptString: (value) => value.toString(),
        },
        background: { pause: () => Promise.resolve(), resume() {}, resumeQuota() {} },
        platform: "darwin",
        now: () => new Date(NOW),
      });
      const started = deferred<void>();
      const read = deferred<void>();
      const originalRead = fs.readFile;
      vi.spyOn(fs, "readFile").mockImplementation(
        async (...args: Parameters<typeof fs.readFile>) => {
          if (args[0] === authPath) {
            started.resolve();
            await read.promise;
          }
          return originalRead(...args);
        },
      );
      let closed = false;
      const lateErrors: unknown[] = [];
      const originalList = accounts.list.bind(accounts);
      vi.spyOn(accounts, "list").mockImplementation(() => {
        if (closed) lateErrors.push("late-account-read");
        return originalList();
      });
      const credentials = new FreshAccountCredentialPort(
        vault,
        { refresh: () => Promise.reject(new Error("Unexpected refresh")) },
        { now: () => new Date(NOW) },
        undefined,
        {
          get: (id) =>
            native.interfaceCredential(id).catch((error: unknown) => {
              lateErrors.push(error);
              return null;
            }),
        },
      );
      const events: RoutingEvent[] = [];
      const provider = vi.fn(() => Promise.reject(new Error("No external provider allowed")));
      const router = new DesktopRouterRuntime(
        options({
          credentials,
          events: {
            append: async (event) => {
              if (closed) lateErrors.push("late-event-write");
              events.push(event);
              await history.appendEvent(event);
            },
          },
          upstream: { send: provider },
          unaryUpstream: { send: provider },
          websocketUpstream: { connect: provider },
        }),
      );
      let client: Awaited<ReturnType<typeof request>> | undefined;
      try {
        await router.start();
        client = await request(router, transport);
        await started.promise;
        await router.stop();
        expect(events.filter((event) => event.kind === "request-cancelled")).toHaveLength(1);
        credentials.close();
        let drained = false;
        const drain = native.close().then(() => {
          drained = true;
        });
        await Promise.resolve();
        expect(drained).toBe(false);
        await expect(native.interfaceCredential(ACCOUNT)).rejects.toThrow("closed");
        read.resolve();
        await drain;
        const storedEvents = await history.listEvents(events[0]!.requestId);
        expect(storedEvents.map((event) => event.kind)).toEqual([
          "request-accepted",
          "account-selected",
          "request-cancelled",
        ]);
        await vault.close();
        database.close();
        closed = true;
        await client.pending;
        for (let index = 0; index < 4; index++)
          await new Promise<void>((done) => setImmediate(done));
        expect(lateErrors).toEqual([]);
        expect(provider).not.toHaveBeenCalled();
        expect(events).toHaveLength(3);
      } finally {
        read.resolve();
        client?.close();
        await router.stop();
        await native.close();
        await vault.close();
        database.close();
      }
    },
  );

  it.each(["http", "websocket"])(
    "flushes cancellation once for hostile %s upstream without awaiting it",
    async (transport) => {
      const started = deferred<void>();
      const write = deferred<void>();
      const events: RoutingEvent[] = [];
      const router = new DesktopRouterRuntime(
        options({
          upstream: {
            send: () => {
              started.resolve();
              return new Promise<never>(() => {});
            },
          },
          events: {
            append: async (event) => {
              events.push(event);
              if (event.kind === "request-cancelled") await write.promise;
            },
          },
        }),
      );
      let client: Awaited<ReturnType<typeof request>> | undefined;
      try {
        await router.start();
        client = await request(router, transport);
        await started.promise;
        let stopped = false;
        const stopping = router.stop().then(() => {
          stopped = true;
        });
        await vi.waitFor(() =>
          expect(events.filter((event) => event.kind === "request-cancelled")).toHaveLength(1),
        );
        expect(stopped).toBe(false);
        write.resolve();
        await stopping;
        expect(stopped).toBe(true);
        await client.pending;
        expect(
          events.filter((event) =>
            ["request-cancelled", "request-failed", "request-completed"].includes(event.kind),
          ),
        ).toHaveLength(1);
      } finally {
        write.resolve();
        client?.close();
        await router.stop();
      }
    },
  );

  it("does not reopen old callbacks when the same runtime starts a new generation", async () => {
    const started = deferred<void>();
    const oldCredential = deferred<{ accessToken: string; providerAccountId: string }>();
    const get = vi
      .fn()
      .mockImplementationOnce(() => {
        started.resolve();
        return oldCredential.promise;
      })
      .mockResolvedValue({ accessToken: "new-fixture-token", providerAccountId: "fixture" });
    const provider = vi
      .fn<AccountUpstreamPort["send"]>()
      .mockResolvedValue({ status: 200, body: "data: ok\n\n" });
    const events: RoutingEvent[] = [];
    const router = new DesktopRouterRuntime(
      options({
        credentials: { get },
        upstream: { send: provider },
        events: {
          append: (event) => {
            events.push(event);
          },
        },
      }),
    );
    try {
      await router.start();
      const old = await request(router, "http");
      await started.promise;
      await router.stop();
      await old.pending;
      await router.start();
      const beforeRelease = events.length;
      oldCredential.resolve({ accessToken: "old-fixture-token", providerAccountId: "fixture" });
      await new Promise<void>((done) => setImmediate(done));
      expect(provider).not.toHaveBeenCalled();
      expect(events).toHaveLength(beforeRelease);
      const fresh = await request(router, "http");
      await fresh.pending;
      expect(provider).toHaveBeenCalledOnce();
      expect(provider.mock.calls[0]?.[0]).toMatchObject({ accessToken: "new-fixture-token" });
    } finally {
      oldCredential.resolve({ accessToken: "old", providerAccountId: "fixture" });
      await router.stop();
    }
  });

  it.each(["http", "websocket"])(
    "disposes an accepted %s scope when the actual handler rejects unexpectedly",
    async (transport) => {
      const events: RoutingEvent[] = [];
      const provider = vi.fn<AccountUpstreamPort["send"]>();
      const fault = new Error("synthetic local policy failure must not leak");
      const router = new DesktopRouterRuntime(
        options({
          retryPolicy: () =>
            Promise.resolve({
              retryTransientErrors: true,
              retryCapacityErrors: true,
              get maxAttempts(): number {
                throw fault;
              },
              maxAttemptsPerAccount: 2,
            }),
          events: {
            append: (event) => {
              events.push(event);
            },
          },
          upstream: { send: provider },
        }),
      );
      let client: Awaited<ReturnType<typeof request>> | undefined;
      try {
        await router.start();
        client = await request(router, transport);
        await vi.waitFor(() =>
          expect(events.map((event) => event.kind)).toEqual(["request-accepted", "request-failed"]),
        );
        if (transport === "http") {
          expect(await client.pending).toMatchObject({ status: 502 });
        }
        await router.stop();
        expect(events).toHaveLength(2);
        expect(events[1]?.reasonCode).toBe("local-handler-failed");
        expect(JSON.stringify(events)).not.toContain(fault.message);
        expect(provider).not.toHaveBeenCalled();
      } finally {
        client?.close();
        await router.stop();
      }
    },
  );

  it("retains stream ownership after handler return until the response terminal is consumed", async () => {
    const finish = deferred<void>();
    const events: RoutingEvent[] = [];
    async function* body() {
      yield Buffer.from('data: {"type":"response.created","response":{"id":"resp_fixture"}}\n\n');
      yield Buffer.from('data: {"type":"response.output_text.delta","delta":"fixture"}\n\n');
      await finish.promise;
      yield Buffer.from('data: {"type":"response.completed","response":{"id":"resp_fixture"}}\n\n');
    }
    const router = new DesktopRouterRuntime(
      options({
        upstream: {
          send: () =>
            Promise.resolve({
              status: 200,
              headers: { "content-type": "text/event-stream" },
              body: body(),
            }),
        },
        events: {
          append: (event) => {
            events.push(event);
          },
        },
      }),
    );
    try {
      await router.start();
      const response = await fetch(
        `http://127.0.0.1:${String(router.status.address!.port)}/v1/responses`,
        {
          method: "POST",
          headers: { "x-codex-switcher-client-token": TOKEN, "content-type": "application/json" },
          body: '{"model":"gpt-fixture","input":"fixture"}',
        },
      );
      const reader = response.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      expect(
        events.some(
          (event) => event.kind.startsWith("request-") && event.kind !== "request-accepted",
        ),
      ).toBe(false);
      finish.resolve();
      while (!(await reader.read()).done) {
        /* Consume the actual returned response stream. */
      }
      reader.releaseLock();
      expect(events.filter((event) => event.kind === "request-completed")).toHaveLength(1);
      await router.stop();
      expect(events.filter((event) => event.kind === "request-cancelled")).toHaveLength(0);
    } finally {
      finish.resolve();
      await router.stop();
    }
  });

  it.each(["acceptance", "token-usage", "response-anchor", "response-metadata"])(
    "drains an admitted %s local write before shutdown resolves",
    async (kind) => {
      const started = deferred<void>();
      const write = deferred<void>();
      const commit = () => {
        started.resolve();
        return write.promise;
      };
      const events: RoutingEvent[] = [];
      const selected = { accountId: ACCOUNT, providerAccountId: "fixture" };
      const router = new DesktopRouterRuntime(
        options({
          selector: {
            select: () => Promise.resolve(selected),
            ...(kind === "acceptance" ? { recordAccepted: commit } : {}),
          },
          upstream: {
            send: () =>
              Promise.resolve({
                status: 200,
                body: 'data: {"type":"response.created","response":{"id":"resp_fixture"}}\n\ndata: {"type":"response.completed","response":{"id":"resp_fixture","usage":{"input_tokens":3,"output_tokens":4,"total_tokens":7}}}\n\n',
              }),
          },
          events: {
            append: (event) => {
              events.push(event);
            },
          },
          ...(kind === "token-usage" ? { tokenUsage: { record: commit } } : {}),
          ...(kind === "response-metadata" ? { responseMetadata: { observe: commit } } : {}),
          ...(kind === "response-anchor"
            ? {
                responseAnchors: { resolveOwner: () => Promise.resolve(null), recordOwner: commit },
              }
            : {}),
        }),
      );
      let client: Awaited<ReturnType<typeof request>> | undefined;
      try {
        await router.start();
        client = await request(router, "http");
        await started.promise;
        let stopped = false;
        const stopping = router.stop().then(() => {
          stopped = true;
        });
        await Promise.resolve();
        expect(stopped).toBe(false);
        write.resolve();
        await stopping;
        await client.pending;
        expect(events.filter((event) => event.kind === "request-cancelled")).toHaveLength(1);
        expect(events.filter((event) => event.kind === "request-completed")).toHaveLength(0);
      } finally {
        write.resolve();
        client?.close();
        await router.stop();
      }
    },
  );
});
