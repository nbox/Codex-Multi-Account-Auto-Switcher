import { accountId } from "@codex-switcher/core";
import {
  createAccountAwareResponsesHandler,
  type ReplayableJsonBody,
  type AccountUpstreamRequest,
  type AccountCredentialPort,
  type AccountSelectionPort,
} from "@codex-switcher/router";
import { describe, expect, it, vi } from "vitest";

import {
  FetchAccountUnaryUpstream,
  FetchAccountUpstream,
  type HttpAttemptFailureDiagnostic,
  type HttpAttemptHeadersDiagnostic,
} from "./fetch-account-upstream.js";

const REQUEST = {
  requestId: "timeout-test",
  accountId: accountId("00000000-0000-4000-8000-000000000701"),
  providerAccountId: "provider-account",
  accessToken: "ephemeral-test-token",
  model: "gpt-5.6-sol",
  body: { model: "gpt-5.6-sol" },
  headers: {},
} as const;

function hangingFetch(): typeof fetch {
  return vi.fn((_input: string | URL | Request, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted === true) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
        once: true,
      });
    });
  });
}

function stalledResponse(signal: AbortSignal | null | undefined, onCancel: () => void): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const abort = () => {
        onCancel();
        controller.error(new DOMException("Aborted", "AbortError"));
      };
      if (signal?.aborted === true) abort();
      else signal?.addEventListener("abort", abort, { once: true });
    },
    cancel() {
      onCancel();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("FetchAccountUpstream", () => {
  it("distinguishes a stalled replayable source from a caller cancellation", async () => {
    const reports: HttpAttemptFailureDiagnostic[] = [];
    const request = vi.fn<typeof fetch>((_input, init) => {
      const body = init?.body;
      if (!(body instanceof ReadableStream)) throw new TypeError("Expected a Web stream body");
      const consume = new Response(body).arrayBuffer();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            void consume.catch(() => undefined);
            const reason: unknown = init.signal?.reason;
            reject(reason instanceof Error ? reason : new Error("Aborted"));
          },
          { once: true },
        );
      });
    });
    const body: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "memory",
      byteLength: 8,
      metadata: { model: REQUEST.model },
      async *open() {
        await Promise.resolve();
        yield new Uint8Array([1]);
        await new Promise<void>(() => undefined);
      },
      readText: () => Promise.resolve("{}"),
      dispose: () => Promise.resolve(),
    };
    const upstream = new FetchAccountUpstream(
      request,
      "https://example.invalid",
      20,
      (event) => reports.push(event),
      undefined,
      100,
      20,
    );

    await expect(
      upstream.send({ ...REQUEST, body, signal: new AbortController().signal }),
    ).rejects.toBeDefined();
    expect(reports[0]).toMatchObject({
      timeoutReason: "upload-inactivity",
      bodySourceState: "reading",
      bodyBytesProvided: 1,
      effectiveBudgetMs: 100,
    });
  });

  it("allows progressive upload beyond the headers budget and reports headers", async () => {
    const reports: HttpAttemptFailureDiagnostic[] = [];
    const headersReports: HttpAttemptHeadersDiagnostic[] = [];
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      const body = init?.body;
      if (!(body instanceof ReadableStream)) throw new TypeError("Expected a Web stream body");
      await new Response(body).arrayBuffer();
      return new Response('data: {"type":"response.completed"}\n\n', { status: 200 });
    });
    const body: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "memory",
      byteLength: 4 * 1024 * 1024,
      metadata: { model: REQUEST.model },
      async *open() {
        await Promise.resolve();
        yield new Uint8Array([1]);
        await new Promise((resolve) => setTimeout(resolve, 8));
        yield new Uint8Array([2]);
        await new Promise((resolve) => setTimeout(resolve, 8));
        yield new Uint8Array([3]);
      },
      readText: () => Promise.resolve("{}"),
      dispose: () => Promise.resolve(),
    };
    const upstream = new FetchAccountUpstream(
      request,
      "https://example.invalid",
      10,
      (event) => reports.push(event),
      (event) => headersReports.push(event),
      100,
      30,
    );

    const response = await upstream.send({
      ...REQUEST,
      body,
      signal: new AbortController().signal,
      attempt: 2,
      sendOrdinal: 3,
    });

    expect(response.status).toBe(200);
    expect(reports).toEqual([]);
    expect(headersReports[0]).toMatchObject({
      attempt: 2,
      sendOrdinal: 3,
      bodyBytes: 4 * 1024 * 1024,
      bodyBytesProvided: 3,
      bodySourceState: "complete",
      upstreamStatus: 200,
    });
  });

  it("does not re-arm upload timers when headers arrive before source EOF", async () => {
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      const body = init?.body;
      if (!(body instanceof ReadableStream)) throw new TypeError("Expected a Web stream body");
      await body.getReader().read();
      return new Response("ok", { status: 200 });
    });
    const body: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "memory",
      byteLength: 1,
      metadata: { model: REQUEST.model },
      async *open() {
        yield new Uint8Array([1]);
        await new Promise<void>(() => undefined);
      },
      readText: () => Promise.resolve("{}"),
      dispose: () => Promise.resolve(),
    };
    const upstream = new FetchAccountUpstream(
      request,
      "https://example.invalid",
      10,
      undefined,
      undefined,
      50,
      10,
    );
    const response = await upstream.send({
      ...REQUEST,
      body,
      signal: new AbortController().signal,
    });
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe("ok");
  });

  it("does not let header diagnostics alter a successful response", async () => {
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      const body = init?.body;
      if (!(body instanceof ReadableStream)) throw new TypeError("Expected a Web stream body");
      await new Response(body).arrayBuffer();
      return new Response("ok", { status: 200 });
    });
    const body: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "memory",
      byteLength: 4 * 1024 * 1024,
      metadata: { model: REQUEST.model },
      async *open() {
        await Promise.resolve();
        yield new Uint8Array([1]);
      },
      readText: () => Promise.resolve("{}"),
      dispose: () => Promise.resolve(),
    };
    const upstream = new FetchAccountUpstream(
      request,
      "https://example.invalid",
      100,
      undefined,
      () => {
        throw new Error("diagnostics must be isolated");
      },
      200,
      100,
    );

    const response = await upstream.send({
      ...REQUEST,
      body,
      signal: new AbortController().signal,
    });
    expect(response.status).toBe(200);
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe("ok");
  });

  it("stops continuously progressing uploads at the absolute attempt cap", async () => {
    const reports: HttpAttemptFailureDiagnostic[] = [];
    const request = vi.fn<typeof fetch>((_input, init) => {
      const body = init?.body;
      if (!(body instanceof ReadableStream)) throw new TypeError("Expected a Web stream body");
      const consume = new Response(body).arrayBuffer();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            void consume.catch(() => undefined);
            const reason: unknown = init.signal?.reason;
            reject(reason instanceof Error ? reason : new Error("Aborted"));
          },
          { once: true },
        );
      });
    });
    const body: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "memory",
      byteLength: 1_000_000,
      metadata: { model: REQUEST.model },
      async *open() {
        while (true) {
          yield new Uint8Array([1]);
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      },
      readText: () => Promise.resolve("{}"),
      dispose: () => Promise.resolve(),
    };
    const upstream = new FetchAccountUpstream(
      request,
      "https://example.invalid",
      10,
      (event) => reports.push(event),
      undefined,
      50,
      20,
    );

    await expect(
      upstream.send({ ...REQUEST, body, signal: new AbortController().signal }),
    ).rejects.toBeDefined();
    expect(reports[0]).toMatchObject({ timeoutReason: "upload-attempt-cap" });
  });

  it("clips the upstream attempt to the shared recovery budget", async () => {
    const reports: HttpAttemptFailureDiagnostic[] = [];
    const upstream = new FetchAccountUpstream(
      hangingFetch(),
      "https://example.invalid",
      100,
      (event) => reports.push(event),
      undefined,
      1_000,
      1_000,
    );

    await expect(
      upstream.send({
        ...REQUEST,
        remainingRecoveryMs: 20,
        signal: new AbortController().signal,
      }),
    ).rejects.toBeDefined();
    expect(reports[0]).toMatchObject({
      timeoutReason: "recovery-deadline",
      effectiveBudgetMs: 20,
      recoveryRemainingMs: 20,
    });
  });

  it.each([
    ["guardian", "https://chatgpt.com/backend-api/codex/guardian"],
    ["guardian-classifier", "https://chatgpt.com/backend-api/codex/guardian-classifier"],
  ] as const)("maps the %s streaming route to its fixed backend endpoint", async (route, url) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('data: {"type":"response.completed"}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );
    const upstream = new FetchAccountUpstream(request);

    await upstream.send({
      ...REQUEST,
      route,
      signal: new AbortController().signal,
    });

    expect(request.mock.calls[0]?.[0]).toBe(url);
  });

  it("bounds an upstream that hangs before producing headers", async () => {
    const upstream = new FetchAccountUpstream(hangingFetch(), "https://example.invalid", 10);
    const startedAt = Date.now();

    await expect(
      upstream.send({ ...REQUEST, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("preserves caller cancellation and rejects invalid timeout configuration", async () => {
    const controller = new AbortController();
    const upstream = new FetchAccountUpstream(hangingFetch(), "https://example.invalid", 1_000);
    const pending = upstream.send({ ...REQUEST, signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(() => new FetchAccountUpstream(hangingFetch(), "https://example.invalid", 0)).toThrow(
      RangeError,
    );
  });

  it("applies the timeout only until headers arrive and keeps a long response stream alive", async () => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(
                  new TextEncoder().encode('data: {"type":"response.completed"}\n\n'),
                );
                controller.close();
              }, 30);
            },
          }),
          { status: 200 },
        ),
      ),
    );
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 10);

    const response = await upstream.send({
      ...REQUEST,
      signal: new AbortController().signal,
    });
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) chunks.push(chunk);

    expect(new TextDecoder().decode(Buffer.concat(chunks))).toContain("response.completed");
  });

  it("cancels a concrete stalled response body before retrying the request", async () => {
    let cancelled = false;
    let calls = 0;
    const request = vi.fn<typeof fetch>((_input, init) => {
      calls += 1;
      if (calls > 1) return Promise.resolve(new Response(null, { status: 200 }));
      return Promise.resolve(
        stalledResponse(init?.signal, () => {
          cancelled = true;
        }),
      );
    });
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 1_000);
    const selector: AccountSelectionPort = {
      select: vi.fn().mockResolvedValue({
        accountId: REQUEST.accountId,
        providerAccountId: REQUEST.providerAccountId,
      }),
    };
    const credentials: AccountCredentialPort = {
      get: vi.fn().mockResolvedValue({
        accessToken: REQUEST.accessToken,
        providerAccountId: REQUEST.providerAccountId,
      }),
    };
    const handler = createAccountAwareResponsesHandler({
      selector,
      credentials,
      upstream,
      previsibleInspectionTimeoutMs: 20,
      retryDelay: () => Promise.resolve(),
      retryJitter: () => 0.5,
    });

    await expect(
      handler({
        requestId: REQUEST.requestId,
        body: REQUEST.body,
        headers: { accept: "text/event-stream", "content-type": "application/json" },
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({ status: 200, body: "" });

    expect(cancelled).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("cancels a replayable upload without delivering chunks after abort", async () => {
    const caller = new AbortController();
    let firstChunkRead: (() => void) | undefined;
    const firstChunk = new Promise<void>((resolve) => {
      firstChunkRead = resolve;
    });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const request = vi.fn<typeof fetch>((_input, init) => {
      const body = init?.body;
      if (!(body instanceof ReadableStream)) throw new TypeError("Expected a Web stream body");
      reader = body.getReader();
      void reader.read().then(({ done }) => {
        if (!done) firstChunkRead?.();
      });
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            void reader?.cancel();
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    });
    const replayable: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "memory",
      byteLength: 256 * 1024,
      metadata: { model: "gpt-5.6-sol" },
      async *open() {
        for (let index = 0; index < 32; index += 1) {
          await Promise.resolve();
          yield new Uint8Array(8 * 1024);
        }
      },
      readText: () => Promise.resolve('{"model":"gpt-5.6-sol"}'),
      dispose: () => Promise.resolve(),
    };
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 1_000);
    const pending = upstream.send({
      ...REQUEST,
      body: replayable,
      signal: caller.signal,
    } satisfies AccountUpstreamRequest);

    await firstChunk;
    caller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(reader).toBeDefined();
  });

  it("returns a structured timeout after every concrete response attempt stalls", async () => {
    let cancelled = 0;
    const request = vi.fn<typeof fetch>((_input, init) =>
      Promise.resolve(
        stalledResponse(init?.signal, () => {
          cancelled += 1;
        }),
      ),
    );
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 1_000);
    const selector: AccountSelectionPort = {
      select: vi.fn().mockResolvedValue({
        accountId: REQUEST.accountId,
        providerAccountId: REQUEST.providerAccountId,
      }),
    };
    const credentials: AccountCredentialPort = {
      get: vi.fn().mockResolvedValue({
        accessToken: REQUEST.accessToken,
        providerAccountId: REQUEST.providerAccountId,
      }),
    };
    const handler = createAccountAwareResponsesHandler({
      selector,
      credentials,
      upstream,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
          maxAttemptsPerAccount: 3,
        }),
      previsibleInspectionTimeoutMs: 20,
      retryDelay: () => Promise.resolve(),
      retryJitter: () => 0.5,
    });

    const response = await handler({
      requestId: REQUEST.requestId,
      body: REQUEST.body,
      headers: { accept: "text/event-stream", "content-type": "application/json" },
      signal: new AbortController().signal,
    });

    expect(response.status).toBe(504);
    expect(typeof response.body).toBe("string");
    if (typeof response.body !== "string") throw new TypeError("Expected a JSON error body");
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: "retry_timeout" } });
    expect(request).toHaveBeenCalledTimes(3);
    expect(cancelled).toBe(3);
  });

  it("does not clip healthy response reads to the remaining pre-visible budget", async () => {
    vi.useFakeTimers();
    try {
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          output = controller;
        },
      });
      const request = vi.fn<typeof fetch>(() => Promise.resolve(new Response(stream)));
      const upstream = new FetchAccountUpstream(
        request,
        "https://example.invalid",
        1_000,
        undefined,
        undefined,
        1_000,
        1_000,
        1_000,
      );
      const response = await upstream.send({
        ...REQUEST,
        remainingRecoveryMs: 50,
        signal: new AbortController().signal,
      });
      const iterator = (response.body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
      const first = iterator.next();
      output.enqueue(new TextEncoder().encode("visible"));
      await expect(first).resolves.toMatchObject({ done: false });
      const next = iterator.next();
      await vi.advanceTimersByTimeAsync(60);
      expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      output.enqueue(new TextEncoder().encode("completed"));
      output.close();
      await expect(next).resolves.toMatchObject({ done: false });
      await expect(iterator.next()).resolves.toMatchObject({ done: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds idle time after streamed response headers", async () => {
    const reports: HttpAttemptFailureDiagnostic[] = [];
    let cancelled = 0;
    const request = vi.fn<typeof fetch>((_input, init) =>
      Promise.resolve(
        stalledResponse(init?.signal, () => {
          cancelled += 1;
        }),
      ),
    );
    const upstream = new FetchAccountUpstream(
      request,
      "https://example.invalid",
      1_000,
      (event) => reports.push(event),
      undefined,
      1_000,
      1_000,
      20,
    );

    const response = await upstream.send({
      ...REQUEST,
      signal: new AbortController().signal,
    });
    await expect(
      (async () => {
        for await (const _chunk of response.body as AsyncIterable<Uint8Array>) void _chunk;
      })(),
    ).rejects.toBeDefined();
    expect(cancelled).toBeGreaterThan(0);
    expect(reports).toContainEqual(
      expect.objectContaining({
        timeoutReason: "response-body",
        stage: "response-body",
        abortSource: "local-timeout",
      }),
    );
  });

  it("returns exact quota headers while filtering credentials and unrelated metadata", async () => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response("ok", {
          headers: {
            authorization: "must-not-cross-boundary",
            "content-type": "text/event-stream",
            "set-cookie": "must-not-cross-boundary",
            "x-codex-primary-used-percent": "42",
            "x-codex-credits-balance": "3",
            "x-codex-turn-state": "opaque-turn-state",
            "x-unrelated": "private",
          },
          status: 200,
        }),
      ),
    );
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 1_000);

    const response = await upstream.send({
      ...REQUEST,
      signal: new AbortController().signal,
    });

    expect(response.headers).toMatchObject({
      "content-type": "text/event-stream",
      "x-codex-primary-used-percent": "42",
      "x-codex-credits-balance": "3",
      "x-codex-turn-state": "opaque-turn-state",
    });
    expect(response.headers).not.toHaveProperty("authorization");
    expect(response.headers).not.toHaveProperty("set-cookie");
    expect(response.headers).not.toHaveProperty("x-unrelated");
  });

  it("preserves the native request fingerprint but replaces all account credentials", async () => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('data: {"type":"response.completed"}\n\n', { status: 200 })),
    );
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 1_000);

    await upstream.send({
      ...REQUEST,
      headers: {
        authorization: "Bearer native-codex-token",
        cookie: "must-not-cross",
        originator: "codex_app",
        session_id: "session-1",
        "user-agent": "Codex Desktop/1.2.3",
        version: "1.2.3",
        "x-codex-switcher-client-token": "local-capability",
        "x-codex-turn-metadata": JSON.stringify({
          installation_id: "native-account-installation",
          turn_id: "turn-1",
        }),
        "x-openai-client-os": "macos",
        "x-client-request-id": "client-request-1",
        "x-codex-routing-hint": "model=gpt-5.6-sol",
        "x-oai-attestation": "opaque-attestation",
      },
      signal: new AbortController().signal,
    });

    const init = request.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${REQUEST.accessToken}`);
    expect(headers.get("chatgpt-account-id")).toBe(REQUEST.providerAccountId);
    expect(headers.get("originator")).toBe("codex_app");
    expect(headers.get("session_id")).toBe("session-1");
    expect(headers.get("user-agent")).toBe("Codex Desktop/1.2.3");
    expect(headers.get("version")).toBe("1.2.3");
    expect(headers.get("x-openai-client-os")).toBe("macos");
    expect(headers.get("x-client-request-id")).toBe("client-request-1");
    expect(headers.get("x-codex-routing-hint")).toBe("model=gpt-5.6-sol");
    expect(headers.get("x-oai-attestation")).toBe("opaque-attestation");
    expect(headers.get("x-codex-installation-id")).toBe(REQUEST.accountId);
    expect(JSON.parse(headers.get("x-codex-turn-metadata") ?? "{}")).toEqual({
      installation_id: REQUEST.accountId,
      turn_id: "turn-1",
    });
    expect(headers.has("cookie")).toBe(false);
    expect(headers.has("x-codex-switcher-client-token")).toBe(false);
  });

  it.each([
    ["images-generations", "https://chatgpt.com/backend-api/codex/images/generations"],
    ["images-edits", "https://chatgpt.com/backend-api/codex/images/edits"],
    ["responses-compact", "https://chatgpt.com/backend-api/codex/responses/compact"],
    ["memories-trace-summarize", "https://chatgpt.com/backend-api/codex/memories/trace_summarize"],
    ["alpha-search", "https://chatgpt.com/backend-api/codex/alpha/search"],
  ] as const)("maps %s only to its fixed subscription endpoint", async (route, expectedUrl) => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-codex-imagegen-request-id": "image-request-1",
            "set-cookie": "must-not-cross-boundary",
          },
        }),
      ),
    );
    const upstream = new FetchAccountUnaryUpstream(request);

    const response = await upstream.send({
      ...REQUEST,
      route,
      headers: {
        authorization: "Bearer native-token",
        "x-codex-switcher-client-token": "local-token",
        "x-client-request-id": "client-request-1",
      },
      signal: new AbortController().signal,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe(expectedUrl);
    const init = request.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(init?.method).toBe("POST");
    expect(headers.get("accept")).toBe("application/json");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("authorization")).toBe(`Bearer ${REQUEST.accessToken}`);
    expect(headers.get("chatgpt-account-id")).toBe(REQUEST.providerAccountId);
    expect(headers.get("x-client-request-id")).toBe("client-request-1");
    expect(headers.has("x-codex-switcher-client-token")).toBe(false);
    expect(headers.has("openai-beta")).toBe(false);
    const requestBody = init?.body;
    expect(typeof requestBody).toBe("string");
    expect(JSON.parse(typeof requestBody === "string" ? requestBody : "")).toEqual(REQUEST.body);
    expect(response.headers).toMatchObject({
      "content-type": "application/json",
      "x-codex-imagegen-request-id": "image-request-1",
    });
    expect(response.headers).not.toHaveProperty("set-cookie");
  });

  it("keeps the unary timeout active until the response body is exhausted", async () => {
    let cancelled = false;
    const request = vi.fn<typeof fetch>((_input, init) =>
      Promise.resolve(
        stalledResponse(init?.signal, () => {
          cancelled = true;
        }),
      ),
    );
    const upstream = new FetchAccountUnaryUpstream(
      request,
      "https://example.invalid/backend-api/codex/",
      20,
    );
    const response = await upstream.send({
      ...REQUEST,
      route: "images-generations",
      signal: new AbortController().signal,
    });

    await expect(
      (async () => {
        for await (const chunk of response.body as AsyncIterable<Uint8Array>) void chunk;
      })(),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toBe(true);
  });
});
