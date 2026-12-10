import { accountId, type AccountId } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import type { LoopbackWebSocketConnection } from "../server/loopback-websocket-server.js";
import type { RouterProtocolTraceEvent } from "../diagnostics/protocol-trace.js";
import {
  createAccountAwareResponsesHandler,
  type AccountSelectionPort,
  type AccountUpstreamPort,
  type ResponseAnchorOwnershipPort,
} from "../upstream/account-aware-responses.js";
import { createWebSocketHttpBridge } from "./websocket-http-bridge.js";
import { collectReplayableJsonBody, isReplayableJsonBody } from "../body/replayable-json-body.js";

type WebSocketResponseHandler = Parameters<typeof createWebSocketHttpBridge>[0]["responses"];

const ONE_RUN_ACCOUNT = accountId("11111111-1111-4111-8111-111111111111");
const ALTERNATE_ACCOUNT = accountId("22222222-2222-4222-8222-222222222222");

function connection(
  controller = new AbortController(),
  oneRunAccountId: AccountId | undefined = ONE_RUN_ACCOUNT,
  upstreamHeaders: Readonly<Record<string, string>> = {},
): {
  readonly value: LoopbackWebSocketConnection;
  readonly sent: string[];
  readonly closed: Array<{
    readonly code: number | undefined;
    readonly reason: string | undefined;
  }>;
} {
  const sent: string[] = [];
  const closed: Array<{
    readonly code: number | undefined;
    readonly reason: string | undefined;
  }> = [];
  return {
    sent,
    closed,
    value: {
      id: "connection-1",
      remoteAddress: "127.0.0.1",
      signal: controller.signal,
      oneRunAccountId,
      upstreamHeaders,
      sendText: (payload) => {
        sent.push(payload);
        return Promise.resolve();
      },
      close: (code, reason) => {
        closed.push({ code, reason });
        return Promise.resolve();
      },
    },
  };
}

describe("createWebSocketHttpBridge", () => {
  it.each([
    ['{"input":"private-input"', "invalid-json"],
    ["[]", "invalid-envelope"],
    ['{"input":"private-input"}', "missing-message-type"],
    ['{"type":"private-message-type","input":"private-input"}', "unexpected-message-type"],
  ])("diagnoses a local text rejection (%s)", async (payload, reason) => {
    const state = connection();
    const responses = vi.fn<WebSocketResponseHandler>();
    const protocolTrace = vi.fn<(event: RouterProtocolTraceEvent) => void>();
    const bridge = createWebSocketHttpBridge({
      responses,
      protocolTrace,
      createRequestId: () => "local-request-id",
    });

    await bridge(state.value, payload);

    expect(responses).not.toHaveBeenCalled();
    expect(protocolTrace).toHaveBeenCalledOnce();
    expect(protocolTrace.mock.calls[0]?.[0]).toMatchObject({
      requestId: "local-request-id",
      eventType: "router.downstream-error-written",
      localRequestRejection: {
        stage: "parse-message",
        reason,
        ingressBytes: Buffer.byteLength(payload),
        storage: "memory",
      },
    });
    expect(JSON.stringify(protocolTrace.mock.calls)).not.toContain("private-input");
    expect(state.sent).toEqual([
      JSON.stringify({
        type: "error",
        status: 400,
        error: {
          type: "invalid_request_error",
          code: "invalid_request",
          message: "Request could not be completed",
        },
      }),
    ]);
  });

  it("captures the complete rejected local frame and its message type in forensic mode", async () => {
    const payload = JSON.stringify({
      type: "response.cancel",
      response_id: "resp-private",
      unexpected: { changed: true, nested: ["value"] },
    });
    const state = connection();
    const responses = vi.fn<WebSocketResponseHandler>();
    const forensic = vi.fn();
    const bridge = createWebSocketHttpBridge({
      responses,
      onSensitiveLocalMessage: forensic,
      createRequestId: () => "forensic-request-id",
    });

    await bridge(state.value, payload);

    expect(forensic).toHaveBeenCalledExactlyOnceWith({
      requestId: "forensic-request-id",
      transport: "websocket-http",
      route: "responses",
      stage: "parse-message",
      reason: "unexpected-message-type",
      messageType: "response.cancel",
      ingressBytes: Buffer.byteLength(payload, "utf8"),
      storage: "memory",
      complete: true,
      rawBodyText: payload,
      rawBodyBase64: Buffer.from(payload, "utf8").toString("base64"),
    });
  });

  it("records why a spooled request was rejected without forwarding it", async () => {
    const payload =
      '{"type":"response.create","previous_response_id":"private-anchor","previous_response_id":null}';
    const source = await collectReplayableJsonBody(
      (async function* () {
        await Promise.resolve();
        yield payload;
      })(),
      { maxBytes: 4_096, memoryBytes: 32 },
    );
    const state = connection();
    const responses = vi.fn<WebSocketResponseHandler>();
    const protocolTrace = vi.fn();
    const bridge = createWebSocketHttpBridge({ responses, protocolTrace });

    try {
      await bridge(state.value, source);

      expect(responses).not.toHaveBeenCalled();
      expect(protocolTrace).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          eventType: "router.downstream-error-written",
          localRequestRejection: {
            stage: "prepare-body",
            reason: "duplicate-response-anchor",
            ingressBytes: Buffer.byteLength(payload),
            storage: "file",
          },
        }),
      );
      expect(JSON.stringify(protocolTrace.mock.calls)).not.toContain("private-anchor");
    } finally {
      await source.dispose();
    }
  });

  it.each(["string", "file"] as const)(
    "delegates an unsupported client anchor, then accepts full input without reinjecting one (%s)",
    async (bodyMode) => {
      const captured: Array<{ input: unknown; anchor: unknown; hasAnchor: boolean }> = [];
      const output = [{ role: "assistant", content: "done" }];
      const upstream = vi.fn<AccountUpstreamPort["send"]>(async (request) => {
        const body = isReplayableJsonBody(request.body)
          ? (JSON.parse(await request.body.readText(6 * 1024 * 1024)) as Record<string, unknown>)
          : request.body;
        captured.push({
          input: body["input"],
          anchor: body["previous_response_id"],
          hasAnchor: Object.hasOwn(body, "previous_response_id"),
        });
        if (captured.length === 1) {
          return {
            status: 400,
            body: '{"detail":"Unsupported parameter: previous_response_id"}',
          };
        }
        return {
          status: 200,
          body: (async function* () {
            await Promise.resolve();
            yield `data: ${JSON.stringify({
              type: "response.completed",
              response: { id: "resp_full", output },
            })}\n\n`;
          })(),
        };
      });
      const select = vi.fn<AccountSelectionPort["select"]>().mockResolvedValue({
        accountId: ONE_RUN_ACCOUNT,
        providerAccountId: "provider-1",
      });
      const handler = createAccountAwareResponsesHandler({
        selector: { select },
        credentials: {
          get: () =>
            Promise.resolve({ accessToken: "fixture-token", providerAccountId: "provider-1" }),
        },
        responseAnchors: {
          resolveOwner: () => Promise.resolve(ONE_RUN_ACCOUNT),
          recordOwner: () => Promise.resolve(),
        },
        upstream: { send: upstream },
      });
      const traces: RouterProtocolTraceEvent[] = [];
      const bridge = createWebSocketHttpBridge({
        responses: handler,
        protocolTrace: (event) => traces.push(event),
      });
      const send = async (input: unknown[], anchor?: string | null) => {
        const state = connection(new AbortController(), undefined, { "session-id": "same-chat" });
        const payload = JSON.stringify({
          type: "response.create",
          model: "gpt-test",
          input,
          ...(anchor === undefined ? {} : { previous_response_id: anchor }),
          // Exercise the file path via the explicit memory threshold below,
          // without making each recovery turn scan megabytes under coverage.
          ...(bodyMode === "file" ? { padding: "x".repeat(1_024) } : {}),
        });
        if (bodyMode === "string") await bridge(state.value, payload);
        else {
          const source = await collectReplayableJsonBody(
            (async function* () {
              await Promise.resolve();
              yield payload;
            })(),
            { maxBytes: 6 * 1024 * 1024, memoryBytes: 64 },
          );
          expect(source.storage).toBe("file");
          await bridge(state.value, source);
        }
        return state;
      };
      // An incremental window can contain prior assistant evidence without
      // containing the complete conversation. It must never be replayed locally.
      const delta = [
        { role: "user", content: "partial window" },
        { role: "assistant", content: "partial answer" },
        { role: "user", content: "compact" },
      ];
      const failed = await send(delta, "resp_ws_anchor");
      expect(upstream).toHaveBeenCalledOnce();
      expect(failed.sent.map((entry) => JSON.parse(entry) as unknown)).toEqual([
        {
          type: "error",
          status: 400,
          error: {
            type: "invalid_request_error",
            code: "previous_response_not_found",
            param: "previous_response_id",
            message: "Previous response was not found. Retrying the full request.",
          },
        },
      ]);
      expect(captured[0]).toEqual({ input: delta, anchor: "resp_ws_anchor", hasAnchor: true });
      expect(failed.closed).toEqual([{ code: 1011, reason: "request failed" }]);
      expect(traces).toContainEqual(
        expect.objectContaining({
          phase: "terminal",
          eventType: "router.downstream-error-written",
          upstreamStatus: 400,
          upstreamErrorCode: "previous_response_not_found",
          upstreamErrorParam: "previous_response_id",
        }),
      );

      // This simulates the native client's next request; it does not prove
      // that an installed Codex version performs that fallback.
      const full = [{ role: "user", content: "earliest history" }, ...delta];
      const recovered = await send(full, null);
      expect(recovered.sent.some((entry) => entry.includes("response.completed"))).toBe(true);
      const followUp = [...full, ...output, { role: "user", content: "next" }];
      await send(followUp);
      expect(upstream).toHaveBeenCalledTimes(3);
      expect(captured.slice(1)).toEqual([
        { input: full, anchor: undefined, hasAnchor: false },
        { input: followUp, anchor: undefined, hasAnchor: false },
      ]);
      expect(select.mock.calls.every(([input]) => input.excludeAccountIds === undefined)).toBe(
        true,
      );
    },
  );

  it.each(["pre-visible", "text", "tool"] as const)(
    "keeps capacity recovery inside the existing replay boundary (%s)",
    async (barrier) => {
      const state = connection(new AbortController(), undefined);
      const prefix =
        barrier === "pre-visible"
          ? { type: "response.created", response: { id: "resp_busy" } }
          : barrier === "text"
            ? { type: "response.output_text.delta", delta: "already visible" }
            : {
                type: "response.output_item.added",
                item: { type: "function_call", call_id: "tool-once", name: "fixture_tool" },
              };
      const capacity = {
        type: "response.failed",
        response: { status: "failed", error: { code: "model_at_capacity" } },
      };
      const completed = { type: "response.completed", response: { id: "resp_recovered" } };
      const upstream = vi
        .fn<AccountUpstreamPort["send"]>()
        .mockResolvedValueOnce({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: (async function* () {
            await Promise.resolve();
            yield `data: ${JSON.stringify(prefix)}\n\n`;
            yield `data: ${JSON.stringify(capacity)}\n\n`;
          })(),
        })
        .mockResolvedValueOnce({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: `data: ${JSON.stringify(completed)}\n\n`,
        });
      const select = vi
        .fn<AccountSelectionPort["select"]>()
        .mockResolvedValueOnce({ accountId: ONE_RUN_ACCOUNT, providerAccountId: "provider-1" })
        .mockResolvedValueOnce({ accountId: ALTERNATE_ACCOUNT, providerAccountId: "provider-2" });
      const bridge = createWebSocketHttpBridge({
        responses: createAccountAwareResponsesHandler({
          selector: { select },
          credentials: {
            get: (selected) =>
              Promise.resolve({
                accessToken: "fixture-token",
                providerAccountId: selected === ONE_RUN_ACCOUNT ? "provider-1" : "provider-2",
              }),
          },
          upstream: { send: upstream },
          retryPolicy: () =>
            Promise.resolve({
              retryTransientErrors: true,
              retryCapacityErrors: true,
              maxAttempts: 2,
              maxAttemptsPerAccount: 1,
            }),
          retryDelay: () => Promise.resolve(),
        }),
      });

      await bridge(
        state.value,
        JSON.stringify({
          type: "response.create",
          model: "gpt-test",
          input: "full input",
        }),
      );

      expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual(
        barrier === "pre-visible" ? [completed] : [prefix, capacity],
      );
      expect(state.closed).toEqual([]);
      expect(upstream.mock.calls.map(([request]) => request.accountId)).toEqual(
        barrier === "pre-visible" ? [ONE_RUN_ACCOUNT, ALTERNATE_ACCOUNT] : [ONE_RUN_ACCOUNT],
      );
    },
  );

  it("keeps a pre-visible recovery request alive without creating model output", async () => {
    vi.useFakeTimers();
    try {
      const state = connection(new AbortController(), undefined);
      const recoveryAdmission = {
        pause: vi.fn(() => true),
        resume: vi.fn().mockResolvedValue(undefined),
      };
      state.value.recoveryAdmission = recoveryAdmission;
      const traces: RouterProtocolTraceEvent[] = [];
      let resolveResponse:
        ((value: { readonly status: number; readonly body: string }) => void) | undefined;
      const responses = vi.fn(
        () =>
          new Promise<{ readonly status: number; readonly body: string }>((resolve) => {
            resolveResponse = resolve;
          }),
      );
      const bridge = createWebSocketHttpBridge({
        responses,
        recoveryHeartbeatIntervalMs: 15_000,
        createRequestId: () => "recovery-request",
        protocolTrace: (event) => traces.push(event),
      });

      const pending = bridge(
        state.value,
        JSON.stringify({ type: "response.create", model: "gpt-test" }),
      );
      await vi.advanceTimersByTimeAsync(45_000);

      expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([
        { type: "ping" },
        { type: "ping" },
        { type: "ping" },
      ]);
      expect(traces.filter(({ phase }) => phase === "recovery-heartbeat")).toHaveLength(3);

      resolveResponse?.({
        status: 200,
        body: 'data: {"type":"response.completed"}\n\n',
      });
      await pending;
      expect(responses).toHaveBeenCalledWith(expect.objectContaining({ recoveryAdmission }));
      await vi.advanceTimersByTimeAsync(45_000);

      expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([
        { type: "ping" },
        { type: "ping" },
        { type: "ping" },
        { type: "response.completed" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("strips the WebSocket command envelope and forwards bounded SSE events", async () => {
    const state = connection();
    const traces: RouterProtocolTraceEvent[] = [];
    const responses = vi.fn().mockResolvedValue({
      status: 200,
      body: (async function* () {
        await Promise.resolve();
        yield 'event: response.created\r\ndata: {"type":"response.created","sequence_number":0}\r\n\r\n';
        yield 'data: {"type":"response.completed","sequence_number":1}\n\n';
        yield "data: [DONE]\n\n";
      })(),
    });
    const bridge = createWebSocketHttpBridge({
      responses,
      createRequestId: () => "request-1",
      protocolTrace: (event) => traces.push(event),
    });

    await bridge(
      state.value,
      JSON.stringify({
        type: "response.create",
        model: "gpt-test",
        prompt_cache_key: "session-1",
      }),
    );

    expect(responses).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "request-1",
        body: { model: "gpt-test", prompt_cache_key: "session-1", stream: true },
        headers: {},
        sessionKey: "session-1",
        oneRunAccountId: ONE_RUN_ACCOUNT,
        transport: "websocket-http",
        requestKind: "ordinary-generation",
      }),
    );
    expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([
      { type: "response.created", sequence_number: 0 },
      { type: "response.completed", sequence_number: 1 },
    ]);
    expect(traces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: "request-1",
          transport: "websocket-http",
          requestKind: "generation",
          eventType: "response.created",
          sequenceNumber: 0,
          phase: "upstream-event",
        }),
        expect.objectContaining({
          eventType: "response.completed",
          sequenceNumber: 1,
          phase: "upstream-event",
        }),
      ]),
    );
  });

  it("normalizes native WebSocket metadata into an HTTP streaming request", async () => {
    const state = connection(new AbortController(), ONE_RUN_ACCOUNT, {
      originator: "codex_app",
      session_id: "session-from-handshake",
      version: "1.2.3",
      "x-openai-client-os": "macos",
    });
    const responses = vi.fn().mockResolvedValue({
      status: 200,
      body: 'data: {"type":"response.completed"}\n\n',
    });
    const traces: RouterProtocolTraceEvent[] = [];
    const bridge = createWebSocketHttpBridge({
      responses,
      protocolTrace: (event) => traces.push(event),
      createRequestId: () => "metadata-request",
    });

    await bridge(
      state.value,
      JSON.stringify({
        type: "response.create",
        background: true,
        client_metadata: {
          "x-codex-parent-thread-id": "thread-1",
          "x-codex-turn-metadata": '{"turn_id":"turn-1"}',
          "x-codex-turn-state": "opaque-turn-state",
          ws_request_header_x_openai_internal_codex_responses_lite: true,
          authorization: "must-not-cross",
          unknown_secret: "must-not-cross",
        },
        model: "gpt-test",
        stream: false,
      }),
    );

    expect(responses).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { model: "gpt-test", stream: true },
        sessionKey: "session-from-handshake",
        requestKind: "background-generation",
        headers: {
          originator: "codex_app",
          session_id: "session-from-handshake",
          version: "1.2.3",
          "x-codex-parent-thread-id": "thread-1",
          "x-codex-turn-metadata": '{"turn_id":"turn-1"}',
          "x-codex-turn-state": "opaque-turn-state",
          "x-openai-client-os": "macos",
          "x-openai-internal-codex-responses-lite": "true",
        },
      }),
    );
    expect(traces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: "metadata-request",
          phase: "accepted",
          clientMetadataPresent: true,
          turnMetadataProjection: "frame",
          turnMetadataSize: "le-8k",
          clientRequestKind: "other",
          effectiveRequestKind: "other",
          turnMetadataContinuity: "first",
          previousResponseIdPresent: false,
          inputPresent: false,
          sessionKeySource: "header",
          responsesLite: true,
        }),
      ]),
    );
  });

  it("records when oversized frame metadata leaves the handshake projection effective", async () => {
    const state = connection(new AbortController(), ONE_RUN_ACCOUNT, {
      "x-codex-turn-metadata": '{"request_kind":"turn"}',
      session_id: "session-1",
    });
    const traces: RouterProtocolTraceEvent[] = [];
    const bridge = createWebSocketHttpBridge({
      responses: vi.fn().mockResolvedValue({
        status: 400,
        body: JSON.stringify({ detail: "Request could not be completed" }),
      }),
      protocolTrace: (event) => traces.push(event),
      createRequestId: () => "oversized-metadata-request",
    });

    const oversized = JSON.stringify({ request_kind: "compaction", pad: "x".repeat(9_000) });
    await bridge(
      state.value,
      JSON.stringify({
        type: "response.create",
        model: "gpt-test",
        prompt_cache_key: "session-1",
        client_metadata: { "x-codex-turn-metadata": oversized },
      }),
    );

    expect(traces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: "oversized-metadata-request",
          phase: "accepted",
          clientMetadataPresent: true,
          turnMetadataProjection: "rejected-frame",
          turnMetadataSize: "gt-8k",
          clientRequestKind: "compaction",
          effectiveRequestKind: "turn",
          sessionKeySource: "header",
          sessionKeyMatchesPromptCacheKey: true,
        }),
      ]),
    );
    expect(JSON.stringify(traces)).not.toContain(oversized);
  });

  it("records turn metadata continuity without retaining or exposing its value", async () => {
    const state = connection(new AbortController(), ONE_RUN_ACCOUNT);
    const traces: RouterProtocolTraceEvent[] = [];
    const bridge = createWebSocketHttpBridge({
      responses: vi.fn().mockResolvedValue({
        status: 200,
        body: 'data: {"type":"response.completed"}\n\n',
      }),
      protocolTrace: (event) => traces.push(event),
    });

    await bridge(
      state.value,
      JSON.stringify({
        type: "response.create",
        model: "gpt-test",
        input: [{ role: "user", content: "first" }],
        previous_response_id: "resp-1",
        client_metadata: { "x-codex-turn-metadata": '{"turn_id":"turn-1"}' },
      }),
    );
    await bridge(
      state.value,
      JSON.stringify({
        type: "response.create",
        model: "gpt-test",
        input: [{ role: "user", content: "second" }],
        client_metadata: { "x-codex-turn-metadata": '{"turn_id":"turn-2"}' },
      }),
    );

    const accepted = traces.filter((event) => event.phase === "accepted");
    expect(accepted).toEqual([
      expect.objectContaining({
        turnMetadataContinuity: "first",
        previousResponseIdPresent: true,
        inputPresent: true,
      }),
      expect.objectContaining({
        turnMetadataContinuity: "changed",
        previousResponseIdPresent: false,
        inputPresent: true,
      }),
    ]);
    expect(JSON.stringify(accepted)).not.toContain("turn-1");
    expect(JSON.stringify(accepted)).not.toContain("turn-2");
  });

  it("forwards an incomplete terminal response without adding a transport failure", async () => {
    const state = connection();
    const incomplete = {
      type: "response.incomplete",
      response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
    };
    const bridge = createWebSocketHttpBridge({
      responses: () =>
        Promise.resolve({ status: 200, body: `data: ${JSON.stringify(incomplete)}\n\n` }),
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([incomplete]);
    expect(state.closed).toEqual([]);
  });

  it("returns a typed terminal error when SSE closes without a terminal event", async () => {
    const state = connection();
    const traces: RouterProtocolTraceEvent[] = [];
    const bridge = createWebSocketHttpBridge({
      protocolTrace: (event) => traces.push(event),
      responses: () =>
        Promise.resolve({
          status: 200,
          body: 'data: {"type":"response.created"}\n\n',
        }),
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([
      { type: "response.created" },
      {
        type: "error",
        status: 502,
        error: {
          type: "invalid_request_error",
          code: "stream_closed_before_terminal",
          message: "Request could not be completed",
        },
      },
    ]);
    expect(state.closed).toEqual([{ code: 1011, reason: "request failed" }]);
    expect(traces).toContainEqual(
      expect.objectContaining({
        eventType: "stream-closed-before-terminal",
        streamEnd: "eof",
        streamBytes: expect.any(Number) as unknown as number,
        streamEvents: 1,
        terminalObserved: false,
      }),
    );
  });

  it("records a completed stream boundary without exposing payloads", async () => {
    const state = connection();
    const traces: RouterProtocolTraceEvent[] = [];
    const bridge = createWebSocketHttpBridge({
      protocolTrace: (event) => traces.push(event),
      responses: () =>
        Promise.resolve({
          status: 200,
          body: 'data: {"type":"response.completed"}\n\n',
        }),
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(traces).toContainEqual(
      expect.objectContaining({
        eventType: "stream-terminal-eof",
        streamEnd: "eof",
        streamBytes: expect.any(Number) as unknown as number,
        streamEvents: 1,
        terminalObserved: true,
      }),
    );
    expect(traces.at(-1)).not.toHaveProperty("upstreamErrorCode");
  });

  it("records a transport read error separately from a clean EOF", async () => {
    const state = connection();
    const traces: RouterProtocolTraceEvent[] = [];
    const bridge = createWebSocketHttpBridge({
      protocolTrace: (event) => traces.push(event),
      responses: () =>
        Promise.resolve({
          status: 200,
          body: (async function* () {
            await Promise.resolve();
            yield 'data: {"type":"response.created"}\n\n';
            throw new Error("fixture transport failure");
          })(),
        }),
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(traces).toContainEqual(
      expect.objectContaining({
        eventType: "stream-read-error",
        streamEnd: "error",
        streamBytes: expect.any(Number) as unknown as number,
        streamEvents: 1,
        terminalObserved: false,
      }),
    );
    expect(JSON.stringify(traces)).not.toContain("fixture transport failure");
  });

  it("does not turn a read error after response.completed into a client error", async () => {
    const state = connection();
    const traces: RouterProtocolTraceEvent[] = [];
    const bridge = createWebSocketHttpBridge({
      protocolTrace: (event) => traces.push(event),
      responses: () =>
        Promise.resolve({
          status: 200,
          body: (async function* () {
            await Promise.resolve();
            yield 'data: {"type":"response.completed"}\n\n';
            throw new Error("fixture EPIPE");
          })(),
        }),
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([
      { type: "response.completed" },
    ]);
    expect(state.closed).toEqual([]);
    expect(traces).toContainEqual(
      expect.objectContaining({
        eventType: "stream-terminal-read-error-ignored",
        streamEnd: "error",
        terminalObserved: true,
      }),
    );
  });

  it("rejects named WebSocket lanes before converting to HTTP", async () => {
    const state = connection();
    const upstream = vi.fn();
    const bridge = createWebSocketHttpBridge({
      responses: upstream,
    });

    await bridge(
      state.value,
      JSON.stringify({
        type: "response.create",
        model: "gpt-test",
        stream_id: "lane-1",
      }),
    );

    expect(upstream).not.toHaveBeenCalled();
    expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([
      {
        type: "error",
        status: 400,
        error: {
          type: "invalid_request_error",
          code: "unsupported_stream_id",
          message: "Request could not be completed",
        },
      },
    ]);
    expect(state.closed).toEqual([{ code: 1011, reason: "request failed" }]);
  });

  it("records terminal token usage when generation arrives through the WebSocket bridge", async () => {
    const state = connection(new AbortController(), undefined);
    const record = vi.fn().mockResolvedValue(true);
    const responses = createAccountAwareResponsesHandler({
      selector: {
        select: () =>
          Promise.resolve({
            accountId: ONE_RUN_ACCOUNT,
            providerAccountId: "provider-1",
          }),
      },
      credentials: {
        get: () =>
          Promise.resolve({
            accessToken: "ephemeral-test-token",
            providerAccountId: "provider-1",
          }),
      },
      upstream: {
        send: () =>
          Promise.resolve({
            status: 200,
            body: `data: ${JSON.stringify({
              type: "response.completed",
              response: {
                id: "resp_ws_usage",
                output: [],
                usage: {
                  input_tokens: 90,
                  input_tokens_details: { cached_tokens: 30 },
                  output_tokens: 20,
                  output_tokens_details: { reasoning_tokens: 5 },
                  total_tokens: 110,
                },
              },
            })}\n\n`,
          }),
      },
      tokenUsage: { record },
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });
    const bridge = createWebSocketHttpBridge({
      responses,
      createRequestId: () => "11111111-1111-4111-8111-111111111119",
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(record).toHaveBeenCalledWith({
      requestId: "11111111-1111-4111-8111-111111111119",
      accountId: ONE_RUN_ACCOUNT,
      model: "gpt-test",
      capturedAt: "2026-07-26T00:00:00.000Z",
      inputTokens: 90,
      cachedInputTokens: 30,
      outputTokens: 20,
      reasoningOutputTokens: 5,
      totalTokens: 110,
    });
  });

  it("returns typed local errors for unsupported messages and upstream failures", async () => {
    const invalidState = connection();
    const upstreamState = connection();
    const bridge = createWebSocketHttpBridge({
      responses: () => Promise.resolve({ status: 503 }),
    });

    await bridge(invalidState.value, JSON.stringify({ type: "response.cancel" }));
    await bridge(
      upstreamState.value,
      JSON.stringify({ type: "response.create", model: "gpt-test" }),
    );

    expect(invalidState.sent).toHaveLength(1);
    expect(invalidState.sent[0]).toContain("invalid_request");
    expect(invalidState.closed).toEqual([{ code: 1011, reason: "request failed" }]);
    expect(upstreamState.sent).toHaveLength(1);
    expect(upstreamState.sent[0]).toContain("upstream_503");
    expect(upstreamState.closed).toEqual([{ code: 1011, reason: "request failed" }]);
  });

  it("delegates generate-false prewarm to the native WebSocket path", async () => {
    const state = connection();
    const responses = vi.fn();
    const nativePrewarm = vi.fn().mockResolvedValue(undefined);
    const bridge = createWebSocketHttpBridge({
      responses,
      nativePrewarm,
      createRequestId: () => "native-prewarm-request",
    });
    const payload = JSON.stringify({
      type: "response.create",
      generate: false,
      model: "gpt-5.6-sol",
    });

    await bridge(state.value, payload);

    expect(nativePrewarm).toHaveBeenCalledWith(state.value, payload, "native-prewarm-request");
    expect(responses).not.toHaveBeenCalled();
  });

  it("exposes a bounded upstream error code without leaking its message", async () => {
    const state = connection();
    const bridge = createWebSocketHttpBridge({
      responses: () =>
        Promise.resolve({
          status: 400,
          body: JSON.stringify({
            error: {
              code: "Invalid Request Error",
              message: "sensitive upstream detail",
            },
          }),
        }),
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(state.sent).toEqual([
      JSON.stringify({
        type: "error",
        status: 400,
        error: {
          type: "invalid_request_error",
          code: "upstream_400_invalid_request_error",
          message: "Request could not be completed",
        },
      }),
    ]);
    expect(state.sent[0]).not.toContain("sensitive upstream detail");
  });

  it("preserves the native retry signal for a stale response anchor", async () => {
    const state = connection();
    const bridge = createWebSocketHttpBridge({
      responses: () =>
        Promise.resolve({
          status: 400,
          body: JSON.stringify({
            error: {
              code: "previous_response_not_found",
              param: "previous_response_id",
              message: "private upstream message",
            },
          }),
        }),
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(state.sent).toEqual([
      JSON.stringify({
        type: "error",
        status: 400,
        error: {
          type: "invalid_request_error",
          code: "previous_response_not_found",
          param: "previous_response_id",
          message: "Previous response was not found. Retrying the full request.",
        },
      }),
    ]);
    expect(state.sent[0]).not.toContain("private upstream message");
  });

  it("records an unwritten terminal error without replacing the original failure", async () => {
    const state = connection();
    state.value.sendText = vi.fn().mockRejectedValue(new Error("fixture socket closed"));
    const traces: RouterProtocolTraceEvent[] = [];
    const bridge = createWebSocketHttpBridge({
      responses: () =>
        Promise.resolve({
          status: 400,
          body: JSON.stringify({ error: { code: "previous_response_not_found" } }),
        }),
      protocolTrace: (event) => traces.push(event),
    });

    await expect(
      bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" })),
    ).resolves.toBeUndefined();

    expect(state.closed).toEqual([{ code: 1011, reason: "request failed" }]);
    expect(traces).toContainEqual(
      expect.objectContaining({
        eventType: "router.downstream-error-unwritten",
        upstreamStatus: 400,
        upstreamErrorCode: "previous_response_not_found",
      }),
    );
    expect(JSON.stringify(traces)).not.toContain("fixture socket closed");
  });

  it("normalizes a detail-only stale-anchor failure through the complete bridge", async () => {
    const state = connection(new AbortController(), undefined);
    const upstream = vi.fn<AccountUpstreamPort["send"]>().mockResolvedValue({
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ detail: "Invalid `previous_response_id`." }),
    });
    const responses = createAccountAwareResponsesHandler({
      selector: {
        select: () =>
          Promise.resolve({ accountId: ONE_RUN_ACCOUNT, providerAccountId: "provider-1" }),
      },
      credentials: {
        get: () =>
          Promise.resolve({
            accessToken: "ephemeral-test-token",
            providerAccountId: "provider-1",
          }),
      },
      upstream: { send: upstream },
      responseAnchors: {
        resolveOwner: () => Promise.resolve(ONE_RUN_ACCOUNT),
        recordOwner: () => Promise.resolve(),
      },
    });
    const bridge = createWebSocketHttpBridge({ responses });

    await bridge(
      state.value,
      JSON.stringify({
        type: "response.create",
        model: "gpt-test",
        input: "continue",
        previous_response_id: "resp_stale_private",
      }),
    );

    expect(upstream).toHaveBeenCalledOnce();
    expect(state.sent).toEqual([
      JSON.stringify({
        type: "error",
        status: 400,
        error: {
          type: "invalid_request_error",
          code: "previous_response_not_found",
          param: "previous_response_id",
          message: "Previous response was not found. Retrying the full request.",
        },
      }),
    ]);
    expect(state.sent[0]).not.toContain("resp_stale_private");
  });

  it("converts an HTTP turn-state response header into native WebSocket metadata", async () => {
    const state = connection();
    const bridge = createWebSocketHttpBridge({
      responses: () =>
        Promise.resolve({
          status: 200,
          headers: { "x-codex-turn-state": "opaque-response-turn-state" },
          body: 'data: {"type":"response.completed"}\n\n',
        }),
    });

    await bridge(state.value, JSON.stringify({ type: "response.create", model: "gpt-test" }));

    expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([
      {
        type: "response.metadata",
        headers: { "x-codex-turn-state": "opaque-response-turn-state" },
      },
      { type: "response.completed" },
    ]);
  });

  it("forwards the original frame size alongside a materialized request", async () => {
    const state = connection(new AbortController(), ONE_RUN_ACCOUNT);
    const requests: Array<{ readonly bodyByteLength?: number }> = [];
    const payload = JSON.stringify({
      type: "response.create",
      model: "gpt-test",
      input: [{ role: "user", content: "size metadata" }],
    });
    const bridge = createWebSocketHttpBridge({
      responses: vi.fn((request: { readonly bodyByteLength?: number }) => {
        requests.push(request);
        return Promise.resolve({
          status: 200,
          body: 'data: {"type":"response.completed"}\n\n',
        });
      }),
    });

    await bridge(state.value, payload);

    expect(requests).toEqual([
      expect.objectContaining({ bodyByteLength: Buffer.byteLength(payload, "utf8") }),
    ]);
  });

  it("settles cancellation even when a hostile upstream read never resolves", async () => {
    const controller = new AbortController();
    const state = connection(controller);
    const bridge = createWebSocketHttpBridge({
      responses: () =>
        Promise.resolve({
          status: 200,
          body: (async function* () {
            await new Promise<never>(() => undefined);
          })(),
        }),
    });
    const pending = bridge(
      state.value,
      JSON.stringify({ type: "response.create", model: "gpt-test" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();

    await expect(
      Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("bridge cancellation timed out")), 250);
        }),
      ]),
    ).resolves.toBeUndefined();
    expect(state.sent).toEqual([]);
  });

  it("preserves full HTTP context for a WebSocket follow-up and quota failover", async () => {
    const owners = new Map<string, AccountId>();
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: (responseId) => Promise.resolve(owners.get(responseId) ?? null),
      recordOwner: ({ responseId, accountId: selectedAccountId }) => {
        owners.set(responseId, selectedAccountId);
        return Promise.resolve();
      },
    };
    const selector: AccountSelectionPort = {
      select: (input) =>
        Promise.resolve(
          input.excludeAccountIds?.includes(ONE_RUN_ACCOUNT) === true
            ? { accountId: ALTERNATE_ACCOUNT, providerAccountId: "provider-2" }
            : { accountId: ONE_RUN_ACCOUNT, providerAccountId: "provider-1" },
        ),
    };
    const initialInput = [{ role: "user", content: "first" }];
    const completedOutput = [{ role: "assistant", content: "answer" }];
    const upstream = vi.fn<AccountUpstreamPort["send"]>();
    upstream
      .mockResolvedValueOnce({
        status: 200,
        body: (async function* () {
          await Promise.resolve();
          yield `data: ${JSON.stringify({
            type: "response.completed",
            response: { id: "resp_cross_transport", output: completedOutput },
          })}\n\n`;
        })(),
      })
      .mockResolvedValueOnce({
        status: 429,
        headers: { "retry-after": "0" },
        body: "limited",
      })
      .mockResolvedValueOnce({
        status: 200,
        body: `data: ${JSON.stringify({ type: "response.completed" })}\n\n`,
      });
    const responses = createAccountAwareResponsesHandler({
      selector,
      credentials: {
        get: (selectedAccountId) =>
          Promise.resolve({
            accessToken: "ephemeral-test-token",
            providerAccountId: selectedAccountId === ONE_RUN_ACCOUNT ? "provider-1" : "provider-2",
          }),
      },
      upstream: { send: upstream },
      responseAnchors,
    });

    const first = await responses({
      requestId: "11111111-1111-4111-8111-111111111112",
      body: {
        model: "gpt-test",
        prompt_cache_key: "cross-transport-session",
        input: initialInput,
      },
      headers: {},
      sessionKey: "cross-transport-session",
      signal: new AbortController().signal,
    });
    for await (const chunk of first.body as AsyncIterable<Uint8Array | string>) void chunk;

    const state = connection(new AbortController(), undefined);
    const bridge = createWebSocketHttpBridge({
      responses,
      createRequestId: () => "11111111-1111-4111-8111-111111111113",
    });
    const fullInput = [...initialInput, ...completedOutput, { role: "user", content: "continue" }];
    await bridge(
      state.value,
      JSON.stringify({
        type: "response.create",
        model: "gpt-test",
        prompt_cache_key: "cross-transport-session",
        input: fullInput,
      }),
    );

    expect(upstream.mock.calls[1]?.[0]).toMatchObject({
      accountId: ONE_RUN_ACCOUNT,
      body: {
        input: fullInput,
      },
    });
    expect(upstream.mock.calls[1]?.[0].body).not.toHaveProperty("previous_response_id");
    expect(upstream.mock.calls[2]?.[0]).toMatchObject({
      accountId: ALTERNATE_ACCOUNT,
      body: { input: fullInput },
    });
    expect(upstream.mock.calls[2]?.[0].body).not.toHaveProperty("previous_response_id");
    expect(state.sent).toEqual([JSON.stringify({ type: "response.completed" })]);
  });
});
