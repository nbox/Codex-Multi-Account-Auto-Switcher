import { createServer } from "node:http";

import { accountId } from "@codex-switcher/core";
import type { ReplayableJsonBody } from "@codex-switcher/router";
import { describe, expect, it, vi } from "vitest";

import {
  FetchAccountUnaryUpstream,
  FetchAccountUpstream,
  type HttpAttemptFailureDiagnostic,
  type HttpErrorResponseBodyDiagnostic,
} from "./fetch-account-upstream.js";

const REQUEST = {
  requestId: "http-diagnostic-test",
  accountId: accountId("00000000-0000-4000-8000-000000000701"),
  providerAccountId: "private-account-not-for-logs",
  accessToken: "private-token-not-for-logs",
  model: "gpt-5.6-sol",
  body: { model: "gpt-5.6-sol", input: "private-prompt-not-for-logs" },
  headers: { "x-codex-turn-state": "private-state-not-for-logs" },
} as const;

describe("HTTP attempt diagnostics", () => {
  it.each([false, true])(
    "captures complete unredacted HTTP error bodies (unary=%s)",
    async (unary) => {
      const reports: HttpErrorResponseBodyDiagnostic[] = [];
      const text = JSON.stringify({
        detail: "Unsupported parameter: context_management",
        token: "Bearer sensitive-upstream-token",
        owner: "private@example.com",
        privateText: `${"x".repeat(20_000)}🙂привет`,
      });
      const bytes = new TextEncoder().encode(text);
      const request = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes.subarray(0, bytes.byteLength - 5));
              controller.enqueue(bytes.subarray(bytes.byteLength - 5));
              controller.close();
            },
          }),
          { status: 400 },
        ),
      );
      const record = (event: HttpErrorResponseBodyDiagnostic) => void reports.push(event);
      const upstream = unary
        ? new FetchAccountUnaryUpstream(request, undefined, undefined, undefined, undefined, record)
        : new FetchAccountUpstream(
            request,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            record,
          );
      const response = unary
        ? await (upstream as FetchAccountUnaryUpstream).send({
            ...REQUEST,
            route: "responses-compact",
            signal: new AbortController().signal,
          })
        : await (upstream as FetchAccountUpstream).send({
            ...REQUEST,
            signal: new AbortController().signal,
          });
      const received: Uint8Array[] = [];
      for await (const chunk of response.body as AsyncIterable<Uint8Array>) received.push(chunk);
      expect(Buffer.concat(received)).toEqual(Buffer.from(bytes));
      expect(reports.at(-1)).toMatchObject({
        phase: "complete",
        bytesReceived: bytes.byteLength,
        upstreamStatus: 400,
        transport: unary ? "http-json" : "http",
      });
      expect(reports.map((event) => event.bodyText).join("")).toBe(text);
      expect(
        Buffer.concat(reports.map((event) => Buffer.from(event.bodyBase64, "base64"))),
      ).toEqual(Buffer.from(bytes));
      expect(reports.map((event) => event.chunkIndex)).toEqual(reports.map((_, index) => index));
      expect(JSON.stringify(reports)).not.toContain(REQUEST.accessToken);
      expect(JSON.stringify(reports)).not.toContain(REQUEST.body.input);
      expect(JSON.stringify(reports)).not.toContain("private-state-not-for-logs");
    },
  );

  it("does not capture successful responses and cannot break a response if the logger throws", async () => {
    for (const status of [200, 400]) {
      const record = vi.fn(() => {
        throw new Error("broken sensitive sink");
      });
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("original-body", { status }));
      const upstream = new FetchAccountUpstream(
        request,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        record,
      );
      const response = await upstream.send({ ...REQUEST, signal: new AbortController().signal });
      const chunks: Uint8Array[] = [];
      for await (const chunk of response.body as AsyncIterable<Uint8Array>) chunks.push(chunk);
      expect(Buffer.concat(chunks).toString()).toBe("original-body");
      expect(record).toHaveBeenCalledTimes(status === 400 ? 2 : 0);
    }
  });

  it("marks partial error bodies incomplete when the consumer stops reading", async () => {
    const reports: HttpErrorResponseBodyDiagnostic[] = [];
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("partial-private-body"));
          },
        }),
        { status: 400 },
      ),
    );
    const upstream = new FetchAccountUpstream(
      request,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (event) => void reports.push(event),
    );
    const response = await upstream.send({ ...REQUEST, signal: new AbortController().signal });
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      expect(chunk.byteLength).toBeGreaterThan(0);
      break;
    }
    expect(reports.at(-1)).toMatchObject({ phase: "incomplete", bytesReceived: 20 });
    expect(reports.some((event) => event.phase === "complete")).toBe(false);
  });

  it("records an empty complete body for a bodyless HTTP error", async () => {
    const reports: HttpErrorResponseBodyDiagnostic[] = [];
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    const upstream = new FetchAccountUpstream(
      request,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (event) => void reports.push(event),
    );
    await upstream.send({ ...REQUEST, signal: new AbortController().signal });
    expect(reports).toMatchObject([
      { phase: "complete", bodyText: "", bodyBase64: "", bytesReceived: 0 },
    ]);
  });

  it.each([false, true])(
    "separates a local deadline from a caller abort (caller=%s)",
    async (callerAbort) => {
      const caller = new AbortController();
      const reports: HttpAttemptFailureDiagnostic[] = [];
      const request = vi.fn<typeof fetch>(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                const reason: unknown = init.signal?.reason;
                reject(reason instanceof Error ? reason : new Error("Aborted"));
              },
              {
                once: true,
              },
            );
          }),
      );
      const upstream = new FetchAccountUpstream(request, "https://example.invalid", 20, (event) => {
        reports.push(event);
      });
      const pending = upstream.send({ ...REQUEST, signal: caller.signal });
      if (callerAbort) caller.abort(new DOMException("private-abort-detail", "AbortError"));

      await expect(pending).rejects.toMatchObject({
        name: callerAbort ? "AbortError" : "TimeoutError",
      });
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({
        requestId: REQUEST.requestId,
        stage: "before-response-headers",
        abortSource: callerAbort ? "caller" : "local-timeout",
        timeoutMs: 20,
        bodyMode: "buffered",
        bodyBytes: Buffer.byteLength(JSON.stringify(REQUEST.body)),
        bodySourceState: "complete",
      });
      expect(reports[0]).not.toHaveProperty("upstreamStatus");
      expect(JSON.stringify(reports)).not.toContain("private-");
    },
  );

  it("records only allowlisted error metadata and preserves the original exception", async () => {
    const reports: HttpAttemptFailureDiagnostic[] = [];
    const cause = Object.assign(new Error("private-network-detail"), { code: "ECONNRESET" });
    const failure = new TypeError("private-fetch-detail", { cause });
    const request = vi.fn<typeof fetch>().mockRejectedValue(failure);
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 100, (event) => {
      reports.push(event);
      throw new Error("logger-is-unavailable");
    });

    await expect(upstream.send({ ...REQUEST, signal: new AbortController().signal })).rejects.toBe(
      failure,
    );
    expect(reports[0]).toMatchObject({
      abortSource: "none",
      errorName: "TypeError",
      errorCode: "other",
      causeName: "Error",
      causeCode: "ECONNRESET",
    });
    expect(JSON.stringify(reports)).not.toContain("private-");

    failure.name = "private-error-name";
    cause.code = "private-error-code";
    await expect(upstream.send({ ...REQUEST, signal: new AbortController().signal })).rejects.toBe(
      failure,
    );
    expect(reports[1]).toMatchObject({ errorName: "other", causeCode: "other" });
  });

  it("distinguishes unary response-body timeout from a failure before headers", async () => {
    const reports: HttpAttemptFailureDiagnostic[] = [];
    const request = vi.fn<typeof fetch>((_input, init) =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), {
                once: true,
              });
            },
          }),
          { status: 200 },
        ),
      ),
    );
    const upstream = new FetchAccountUnaryUpstream(
      request,
      "https://example.invalid/",
      20,
      (event) => {
        reports.push(event);
      },
    );
    const response = await upstream.send({
      ...REQUEST,
      route: "responses-compact",
      signal: new AbortController().signal,
    });

    await expect(
      (async () => {
        for await (const chunk of response.body as AsyncIterable<Uint8Array>) void chunk;
      })(),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      stage: "response-body",
      transport: "http-json",
      abortSource: "local-timeout",
      upstreamStatus: 200,
    });
    expect(reports[0]?.headersReceivedMs).toBeTypeOf("number");
  });

  it("does not change streamed request bytes or report a successful response as a failure", async () => {
    const text = JSON.stringify(REQUEST.body);
    const bytes = new TextEncoder().encode(text);
    const reports: HttpAttemptFailureDiagnostic[] = [];
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      if (!(init?.body instanceof ReadableStream)) throw new Error("Expected a stream");
      expect(await new Response(init.body).text()).toBe(text);
      return new Response("ok");
    });
    const body: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "memory",
      byteLength: bytes.byteLength,
      metadata: { model: REQUEST.model },
      async *open() {
        yield await Promise.resolve(bytes.subarray(0, 7));
        yield bytes.subarray(7);
      },
      readText: () => Promise.resolve(text),
      dispose: () => Promise.resolve(),
    };
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 100, (event) => {
      reports.push(event);
    });
    const response = await upstream.send({
      ...REQUEST,
      body,
      signal: new AbortController().signal,
    });
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe("ok");
    expect(reports).toEqual([]);
  });

  it("records a body-source failure without replacing its error", async () => {
    const reports: HttpAttemptFailureDiagnostic[] = [];
    const failure = Object.assign(new Error("private-file-path"), { code: "EIO" });
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      if (!(init?.body instanceof ReadableStream)) throw new Error("Expected a stream");
      await new Response(init.body).arrayBuffer();
      throw new Error("Unreachable");
    });
    const body: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "file",
      byteLength: 100,
      metadata: { model: REQUEST.model },
      async *open() {
        yield await Promise.resolve(new Uint8Array(10));
        throw failure;
      },
      readText: () => Promise.reject(failure),
      dispose: () => Promise.resolve(),
    };
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 100, (event) => {
      reports.push(event);
    });

    await expect(
      upstream.send({ ...REQUEST, body, signal: new AbortController().signal }),
    ).rejects.toBe(failure);
    expect(reports[0]).toMatchObject({
      bodySourceState: "failed",
      bodyBytesProvided: 10,
      errorCode: "EIO",
      abortSource: "none",
    });
    expect(JSON.stringify(reports)).not.toContain("private-");
  });

  it.each([false, true])(
    "diagnoses a 44 MiB body on a real local server (complete source=%s)",
    async (completeSource) => {
      const size = 44 * 1024 * 1024;
      const chunk = new Uint8Array(64 * 1024);
      let releaseSource: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        releaseSource = resolve;
      });
      let received = 0;
      let serverReceivedAll: (() => void) | undefined;
      const receivedAll = new Promise<void>((resolve) => {
        serverReceivedAll = resolve;
      });
      const server = createServer((req) => {
        req.on("data", (data: Buffer) => {
          received += data.byteLength;
        });
        req.on("end", () => serverReceivedAll?.());
        // Intentionally do not return headers, even after the body arrives.
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("Expected a test port");
      const reports: HttpAttemptFailureDiagnostic[] = [];
      const body: ReplayableJsonBody = {
        kind: "replayable-json",
        storage: "memory",
        byteLength: size,
        metadata: { model: REQUEST.model },
        async *open() {
          yield chunk;
          if (!completeSource) await gate;
          for (let offset = chunk.byteLength; offset < size; offset += chunk.byteLength)
            yield chunk;
        },
        readText: () => Promise.reject(new Error("Must not materialize a large body")),
        dispose: () => Promise.resolve(),
      };
      const upstream = new FetchAccountUpstream(
        globalThis.fetch,
        `http://127.0.0.1:${address.port}`,
        1_000,
        (event) => {
          reports.push(event);
        },
      );
      try {
        await expect(
          upstream.send({ ...REQUEST, body, signal: new AbortController().signal }),
        ).rejects.toBeDefined();
        expect(reports).toHaveLength(1);
        expect(reports[0]).toMatchObject({
          stage: "before-response-headers",
          abortSource: "local-timeout",
          bodyMode: "streamed",
          bodyBytes: size,
          bodySourceState: completeSource ? "complete" : "reading",
          bodyBytesProvided: completeSource ? size : chunk.byteLength,
        });
        expect(reports[0]).not.toHaveProperty("upstreamStatus");
        if (completeSource) {
          await receivedAll;
          expect(received).toBe(size);
          expect(reports[0]?.bodySourceCompletedMs).toBeLessThan(1_000);
        } else {
          expect(received).toBeLessThan(size);
        }
      } finally {
        releaseSource?.();
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  );
});
