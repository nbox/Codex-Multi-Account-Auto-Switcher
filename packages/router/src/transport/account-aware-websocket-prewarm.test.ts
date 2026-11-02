import { accountId, type AccountId, type RoutingEvent } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import type { LoopbackWebSocketConnection } from "../server/loopback-websocket-server.js";
import type { RouterProtocolTraceEvent } from "../diagnostics/protocol-trace.js";
import type {
  AccountSelectionPort,
  ResponseAnchorOwnershipPort,
} from "../upstream/account-aware-responses.js";
import {
  createAccountAwareWebSocketPrewarmHandler,
  type AccountWebSocketUpstreamConnection,
  type AccountWebSocketUpstreamMessage,
  type AccountWebSocketUpstreamPort,
} from "./account-aware-websocket-prewarm.js";

const FIRST_ACCOUNT = accountId("11111111-1111-4111-8111-111111111111");
const SECOND_ACCOUNT = accountId("22222222-2222-4222-8222-222222222222");

function downstream(): {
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
      id: "downstream-1",
      remoteAddress: "127.0.0.1",
      signal: new AbortController().signal,
      oneRunAccountId: undefined,
      upstreamHeaders: {
        authorization: "must-not-cross",
        originator: "codex_app",
        "x-openai-client-os": "macos",
      },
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

function queuedConnection(
  messages: readonly AccountWebSocketUpstreamMessage[],
): AccountWebSocketUpstreamConnection & {
  readonly sent: string[];
  readonly close: ReturnType<typeof vi.fn>;
} {
  const queue = [...messages];
  const sent: string[] = [];
  return {
    sent,
    sendText(payload) {
      sent.push(payload);
      return Promise.resolve();
    },
    receive() {
      return Promise.resolve(queue.shift() ?? { kind: "close", code: 1000 });
    },
    close: vi.fn(() => Promise.resolve()),
  };
}

function selector(): {
  readonly value: AccountSelectionPort;
  readonly select: ReturnType<typeof vi.fn>;
  readonly accepted: ReturnType<typeof vi.fn>;
  readonly failed: ReturnType<typeof vi.fn>;
} {
  const select = vi.fn((input: { readonly excludeAccountIds?: readonly AccountId[] }) =>
    Promise.resolve(
      input.excludeAccountIds?.includes(FIRST_ACCOUNT) === true
        ? { accountId: SECOND_ACCOUNT, providerAccountId: "provider-2" }
        : { accountId: FIRST_ACCOUNT, providerAccountId: "provider-1" },
    ),
  );
  const accepted = vi.fn();
  const failed = vi.fn();
  return {
    value: { select, recordAccepted: accepted, recordFailure: failed },
    select,
    accepted,
    failed,
  };
}

function requestPayload(): string {
  return JSON.stringify({
    type: "response.create",
    generate: false,
    model: "gpt-5.6-sol",
    prompt_cache_key: "session-1",
    client_metadata: {
      "x-codex-turn-metadata": JSON.stringify({
        installation_id: "native-installation",
        request_kind: "prewarm",
        turn_id: "turn-1",
      }),
      "x-codex-turn-state": "opaque-prewarm-turn-state",
      authorization: "must-not-cross",
      unknown_secret: "must-not-cross",
      ws_request_header_x_openai_internal_codex_responses_lite: true,
    },
  });
}

describe("createAccountAwareWebSocketPrewarmHandler", () => {
  it("preserves the upstream stale-anchor status, code and parameter without wrapping it", async () => {
    const state = downstream();
    const payload = JSON.stringify({
      type: "error",
      status: 400,
      error: {
        type: "invalid_request_error",
        code: "previous_response_not_found",
        param: "previous_response_id",
        message: "Previous response not found.",
      },
    });
    const upstream = queuedConnection([{ kind: "text", text: payload }]);
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selector().value,
      credentials: {
        get: () => Promise.resolve({ accessToken: "token", providerAccountId: "provider-1" }),
      },
      upstream: { connect: () => Promise.resolve(upstream) },
      responseAnchors: {
        resolveOwner: () => Promise.resolve(FIRST_ACCOUNT),
        recordOwner: () => Promise.resolve(),
      },
    });
    const request = JSON.parse(requestPayload()) as Record<string, unknown>;
    request["previous_response_id"] = "resp_anchor";

    await handler(state.value, JSON.stringify(request), "stale-prewarm");

    expect(state.sent).toEqual([payload]);
    expect(upstream.sent).toHaveLength(1);
  });

  it("forwards a selected-account native prewarm and records its response owner", async () => {
    const state = downstream();
    const traces: RouterProtocolTraceEvent[] = [];
    const selected = selector();
    const upstreamConnection = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_prewarm" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.in_progress",
          sequence_number: 1,
          response: { id: "resp_prewarm" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.completed",
          sequence_number: 2,
          response: { id: "resp_prewarm", output: [] },
        }),
      },
    ]);
    const connect = vi.fn<AccountWebSocketUpstreamPort["connect"]>(() =>
      Promise.resolve(upstreamConnection),
    );
    const recordOwner = vi.fn<ResponseAnchorOwnershipPort["recordOwner"]>(() => Promise.resolve());
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect },
      responseAnchors: {
        resolveOwner: () => Promise.resolve(null),
        recordOwner,
      },
      events: {
        append: (event) => {
          events.push(event);
        },
      },
      protocolTrace: (event) => traces.push(event),
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111113");

    const connectionRequest = connect.mock.calls[0]?.[0];
    expect(connectionRequest?.accountId).toBe(FIRST_ACCOUNT);
    expect(connectionRequest?.accessToken).toBe("ephemeral-token");
    expect(connectionRequest?.headers["originator"]).toBe("codex_app");
    expect(connectionRequest?.headers["x-openai-client-os"]).toBe("macos");
    expect(connectionRequest?.headers["x-openai-internal-codex-responses-lite"]).toBe("true");
    expect(connectionRequest?.headers["x-codex-turn-state"]).toBe("opaque-prewarm-turn-state");
    const sentPayload = JSON.parse(upstreamConnection.sent[0] ?? "{}") as {
      readonly generate?: unknown;
      readonly client_metadata?: Readonly<Record<string, string>>;
    };
    expect(sentPayload.generate).toBe(false);
    expect(sentPayload.client_metadata?.["x-codex-turn-metadata"]).toContain(String(FIRST_ACCOUNT));
    expect(sentPayload.client_metadata?.["x-codex-turn-state"]).toBe("opaque-prewarm-turn-state");
    expect(recordOwner).toHaveBeenCalledWith({
      responseId: "resp_prewarm",
      accountId: FIRST_ACCOUNT,
      sessionKey: "session-1",
    });
    expect(selected.accepted).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: FIRST_ACCOUNT, responseStatus: 200 }),
    );
    expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toHaveLength(3);
    expect(state.closed).toEqual([]);
    expect(events.find(({ kind }) => kind === "request-accepted")?.operationKind).toBe(
      "service-prewarm",
    );
    expect(events.at(-1)?.reasonCode).toBe("websocket-prewarm-completed");
    expect(traces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transport: "native-prewarm",
          requestKind: "prewarm",
          phase: "account-selection",
          attempt: 1,
        }),
        expect.objectContaining({
          phase: "upstream-event",
          eventType: "response.created",
          sequenceNumber: 0,
        }),
        expect.objectContaining({
          phase: "upstream-event",
          eventType: "response.in_progress",
          sequenceNumber: 1,
        }),
        expect.objectContaining({
          phase: "upstream-event",
          eventType: "response.completed",
          sequenceNumber: 2,
        }),
      ]),
    );
  });

  it("accepts a monotonic in-progress prewarm ending in response.failed", async () => {
    const state = downstream();
    const selected = selector();
    const connection = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_failed" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.in_progress",
          sequence_number: 1,
          response: { id: "resp_failed" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.failed",
          sequence_number: 2,
          response: { id: "resp_failed" },
        }),
      },
    ]);
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect: () => Promise.resolve(connection) },
      events: { append: (event) => void events.push(event) },
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111117");

    expect(state.sent).toHaveLength(3);
    expect(state.closed).toEqual([]);
    expect(selected.accepted).not.toHaveBeenCalled();
    expect(selected.failed).toHaveBeenCalledWith({
      requestId: "11111111-1111-4111-8111-111111111117",
      accountId: FIRST_ACCOUNT,
      reason: "upstream",
    });
    expect(events.at(-1)?.reasonCode).toBe("websocket-prewarm-failed");
  });

  it("treats websocket timing telemetry after progress as metadata", async () => {
    const state = downstream();
    const selected = selector();
    const connection = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_timing" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.in_progress",
          sequence_number: 1,
          response: { id: "resp_timing" },
        }),
      },
      { kind: "text", text: JSON.stringify({ type: "responsesapi.websocket_timing" }) },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.completed",
          sequence_number: 2,
          response: { id: "resp_timing" },
        }),
      },
    ]);
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect: () => Promise.resolve(connection) },
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111121");

    expect(state.closed).toEqual([]);
    expect(state.sent).toHaveLength(4);
    expect(selected.accepted).toHaveBeenCalledOnce();
  });

  it.each([
    ["duplicate progress", "response.in_progress", 1],
    ["inverted sequence", "response.completed", 1],
    ["output progress", "response.output_item.added", 2],
  ])("fails closed for %s after monotonic progress", async (_label, type, sequenceNumber) => {
    const state = downstream();
    const selected = selector();
    const connection = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_invalid_progress" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.in_progress",
          sequence_number: 1,
          response: { id: "resp_invalid_progress" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type,
          sequence_number: sequenceNumber,
          response: { id: "resp_invalid_progress" },
        }),
      },
    ]);
    const connect = vi.fn<AccountWebSocketUpstreamPort["connect"]>(() =>
      Promise.resolve(connection),
    );
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect },
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111118");

    expect(connect).toHaveBeenCalledOnce();
    expect(state.closed).toEqual([{ code: 1011, reason: "upstream failure" }]);
  });

  it("never replays after response.in_progress when the upstream disconnects", async () => {
    const state = downstream();
    const selected = selector();
    const connection = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_progressed" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.in_progress",
          sequence_number: 1,
          response: { id: "resp_progressed" },
        }),
      },
      { kind: "error", code: "upstream_websocket_error" },
    ]);
    const connect = vi.fn<AccountWebSocketUpstreamPort["connect"]>(() =>
      Promise.resolve(connection),
    );
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect },
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111119");

    expect(connect).toHaveBeenCalledOnce();
    expect(state.closed).toEqual([{ code: 1011, reason: "upstream failure" }]);
  });

  it("uses one alternate account only before any upstream event is visible", async () => {
    const state = downstream();
    const selected = selector();
    const successful = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_second" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.completed",
          sequence_number: 1,
          response: { id: "resp_second", output: [] },
        }),
      },
    ]);
    const connect = vi
      .fn<AccountWebSocketUpstreamPort["connect"]>()
      .mockRejectedValueOnce(new Error("first unavailable"))
      .mockResolvedValueOnce(successful);
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: (selectedAccount) =>
          Promise.resolve({
            accessToken: `token-${String(selectedAccount)}`,
            providerAccountId: selectedAccount === FIRST_ACCOUNT ? "provider-1" : "provider-2",
          }),
      },
      upstream: { connect },
      // Keep this focused test on cross-account failover. Production uses
      // the larger bounded per-account budget (default 3).
      retryPolicy: () => Promise.resolve({ maxAttempts: 2, maxAttemptsPerAccount: 1 }),
      retryDelay: () => Promise.resolve(),
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111114");

    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.calls[1]?.[0].accountId).toBe(SECOND_ACCOUNT);
    expect(
      (JSON.parse(successful.sent[0] ?? "{}") as Record<string, unknown>)["client_metadata"],
    ).not.toHaveProperty("x-codex-turn-state");
    expect(state.sent).toHaveLength(2);
    expect(state.closed).toEqual([]);
  });

  it("never restores the original turn state on a repeated alternate-account attempt", async () => {
    const state = downstream();
    const connection = {
      ...state.value,
      upstreamHeaders: {
        ...state.value.upstreamHeaders,
        "x-codex-turn-state": "opaque-prewarm-turn-state",
      },
    };
    const successful = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_second_retry" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.completed",
          sequence_number: 1,
          response: { id: "resp_second_retry", output: [] },
        }),
      },
    ]);
    const attempts = [queuedConnection([]), queuedConnection([]), queuedConnection([]), successful];
    const connect = vi.fn<AccountWebSocketUpstreamPort["connect"]>(() =>
      Promise.resolve(attempts.shift()!),
    );
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selector().value,
      credentials: {
        get: (selectedAccount) =>
          Promise.resolve({
            accessToken: `token-${String(selectedAccount)}`,
            providerAccountId: selectedAccount === FIRST_ACCOUNT ? "provider-1" : "provider-2",
          }),
      },
      upstream: { connect },
      retryPolicy: () => Promise.resolve({ maxAttempts: 4, maxAttemptsPerAccount: 2 }),
      retryDelay: () => Promise.resolve(),
    });
    const sentAttempts = [...attempts];

    await handler(connection, requestPayload(), "prewarm-owner-retry");

    expect(connect.mock.calls.map(([request]) => request.accountId)).toEqual([
      FIRST_ACCOUNT,
      FIRST_ACCOUNT,
      SECOND_ACCOUNT,
      SECOND_ACCOUNT,
    ]);
    for (let index = 0; index < sentAttempts.length; index += 1) {
      const payload = JSON.parse(sentAttempts[index]?.sent[0] ?? "{}") as {
        readonly client_metadata?: Readonly<Record<string, string>>;
      };
      const headers = connect.mock.calls[index]?.[0].headers;
      if (index < 2) {
        expect(payload.client_metadata?.["x-codex-turn-state"]).toBe("opaque-prewarm-turn-state");
        expect(headers?.["x-codex-turn-state"]).toBe("opaque-prewarm-turn-state");
      } else {
        expect(payload.client_metadata).not.toHaveProperty("x-codex-turn-state");
        expect(headers).not.toHaveProperty("x-codex-turn-state");
      }
    }
    expect(state.sent).toHaveLength(2);
    expect(state.closed).toEqual([]);
  });

  it("stops pre-visible recovery when the shared deadline expires", async () => {
    const state = downstream();
    const selected = selector();
    let time = Date.parse("2026-09-10T00:00:00.000Z");
    const connect = vi
      .fn<AccountWebSocketUpstreamPort["connect"]>()
      .mockRejectedValue(new Error("temporarily unavailable"));
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect },
      retryPolicy: () =>
        Promise.resolve({ maxAttempts: 20, maxAttemptsPerAccount: 3, recoveryTimeoutMs: 90_000 }),
      retryDelay: () => {
        time += 90_000;
        return Promise.resolve();
      },
      retryJitter: () => 0.5,
      now: () => new Date(time),
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111120");

    expect(connect).toHaveBeenCalledOnce();
    expect(state.sent).toContain(
      JSON.stringify({
        type: "error",
        status: 504,
        error: {
          type: "invalid_request_error",
          code: "retry_timeout",
          message: "Request could not be completed",
        },
      }),
    );
    expect(state.closed).toEqual([{ code: 1011, reason: "upstream failure" }]);
  });

  it("does not retry prewarm transport failures when transient recovery is disabled", async () => {
    const state = downstream();
    const selected = selector();
    const connect = vi
      .fn<AccountWebSocketUpstreamPort["connect"]>()
      .mockRejectedValue(new Error("temporarily unavailable"));
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect },
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: false,
          maxAttempts: 20,
          maxAttemptsPerAccount: 3,
        }),
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111121");

    expect(connect).toHaveBeenCalledOnce();
    expect(state.closed).toEqual([{ code: 1011, reason: "upstream failure" }]);
  });

  it("replays one verified created-only prewarm on the same account without duplicating created", async () => {
    const state = downstream();
    const selected = selector();
    const first = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_visible" },
        }),
      },
      { kind: "error", code: "upstream_websocket_error" },
    ]);
    const replay = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.created",
          sequence_number: 0,
          response: { id: "resp_hidden" },
        }),
      },
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.completed",
          sequence_number: 1,
          response: { id: "resp_hidden", output: [] },
        }),
      },
    ]);
    const connect = vi
      .fn<AccountWebSocketUpstreamPort["connect"]>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(replay);
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect },
      events: {
        append: (event) => {
          events.push(event);
        },
      },
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111116");

    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.calls[0]?.[0].accountId).toBe(FIRST_ACCOUNT);
    expect(connect.mock.calls[1]?.[0].accountId).toBe(FIRST_ACCOUNT);
    expect(state.sent.map((payload) => JSON.parse(payload) as unknown)).toEqual([
      {
        type: "response.created",
        sequence_number: 0,
        response: { id: "resp_visible" },
      },
      {
        type: "response.completed",
        sequence_number: 1,
        response: { id: "resp_visible", output: [] },
      },
    ]);
    expect(state.closed).toEqual([]);
    expect(selected.accepted).toHaveBeenCalledOnce();
    expect(events.at(-1)?.reasonCode).toBe("websocket-prewarm-recovered");
  });

  it("does not accept a created-only replay that ends in response.failed", async () => {
    const state = downstream();
    const selected = selector();
    const connect = vi
      .fn<AccountWebSocketUpstreamPort["connect"]>()
      .mockResolvedValueOnce(
        queuedConnection([
          {
            kind: "text",
            text: JSON.stringify({
              type: "response.created",
              sequence_number: 0,
              response: { id: "resp_visible" },
            }),
          },
          { kind: "error", code: "upstream_websocket_error" },
        ]),
      )
      .mockResolvedValueOnce(
        queuedConnection([
          {
            kind: "text",
            text: JSON.stringify({
              type: "response.created",
              sequence_number: 0,
              response: { id: "resp_hidden" },
            }),
          },
          {
            kind: "text",
            text: JSON.stringify({
              type: "response.failed",
              sequence_number: 1,
              response: { id: "resp_hidden" },
            }),
          },
        ]),
      );
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect },
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111117");

    expect(selected.accepted).not.toHaveBeenCalled();
    expect(selected.failed).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: FIRST_ACCOUNT, reason: "upstream" }),
    );
  });

  it("sends one bounded terminal error and closes after an upstream protocol failure", async () => {
    const state = downstream();
    const selected = selector();
    const connection = queuedConnection([
      {
        kind: "text",
        text: JSON.stringify({
          type: "response.completed",
          sequence_number: 1,
          response: { id: "resp_invalid" },
        }),
      },
    ]);
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect: () => Promise.resolve(connection) },
    });

    await handler(state.value, requestPayload(), "11111111-1111-4111-8111-111111111115");

    expect(state.sent).toEqual([
      JSON.stringify({
        type: "error",
        status: 502,
        error: {
          type: "invalid_request_error",
          code: "missing_response_created",
          message: "Request could not be completed",
        },
      }),
    ]);
    expect(state.closed).toEqual([{ code: 1011, reason: "upstream failure" }]);
    expect(selected.failed).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: FIRST_ACCOUNT, reason: "upstream" }),
    );
  });

  it("rejects malformed client metadata before opening an upstream circuit", async () => {
    const state = downstream();
    const selected = selector();
    const connect = vi.fn<AccountWebSocketUpstreamPort["connect"]>();
    const handler = createAccountAwareWebSocketPrewarmHandler({
      selector: selected.value,
      credentials: {
        get: () =>
          Promise.resolve({ accessToken: "ephemeral-token", providerAccountId: "provider-1" }),
      },
      upstream: { connect },
    });

    await handler(
      state.value,
      JSON.stringify({
        type: "response.create",
        generate: false,
        model: "gpt-5.6-sol",
        client_metadata: "invalid",
      }),
      "11111111-1111-4111-8111-111111111118",
    );

    expect(connect).not.toHaveBeenCalled();
    expect(selected.failed).not.toHaveBeenCalled();
    expect(state.sent[0]).toContain("invalid_client_metadata");
  });
});
