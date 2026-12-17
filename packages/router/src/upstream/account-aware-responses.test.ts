import { describe, expect, it, vi } from "vitest";

import { accountId, type AccountId, type RoutingEvent } from "@codex-switcher/core";

import {
  createAccountAwareResponsesHandler,
  type AccountCredentialPort,
  type AccountSelectionPort,
  type AccountUpstreamPort,
  type ResponseAnchorOwnershipPort,
  type ResponsesProxyRequest,
  type RouterProtocolTraceEvent,
  type ReplayableJsonBody,
} from "../index.js";
import { requestAbortReason } from "../transport/request-cancellation.js";
import { WorkAdmissionController } from "../admission/admission-controller.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000093");
const ACCOUNT_ID_B = accountId("00000000-0000-4000-8000-000000000095");
const ACCESS_TOKEN = "access-token-must-stay-main";
const PROVIDER_ACCOUNT_ID = "provider-account-1";
const REQUEST_ID = "00000000-0000-4000-8000-000000000094";

function request(overrides: Partial<ResponsesProxyRequest> = {}): ResponsesProxyRequest {
  return {
    requestId: REQUEST_ID,
    body: { model: "gpt-5.6-sol", input: "hello" },
    headers: { accept: "text/event-stream", "content-type": "application/json" },
    signal: new AbortController().signal,
    ...overrides,
  };
}

function ports(): {
  selector: AccountSelectionPort;
  credentials: AccountCredentialPort;
  upstream: AccountUpstreamPort;
  selectorMock: ReturnType<typeof vi.fn<AccountSelectionPort["select"]>>;
  credentialsMock: ReturnType<typeof vi.fn<AccountCredentialPort["get"]>>;
  upstreamMock: ReturnType<typeof vi.fn<AccountUpstreamPort["send"]>>;
} {
  const selectorMock = vi.fn<AccountSelectionPort["select"]>().mockResolvedValue({
    accountId: ACCOUNT_ID,
    providerAccountId: PROVIDER_ACCOUNT_ID,
  });
  const credentialsMock = vi.fn<AccountCredentialPort["get"]>().mockResolvedValue({
    accessToken: ACCESS_TOKEN,
    providerAccountId: PROVIDER_ACCOUNT_ID,
  });
  const upstreamMock = vi.fn<AccountUpstreamPort["send"]>().mockResolvedValue({
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: "data: ok\n\n",
  });
  return {
    selector: { select: selectorMock },
    credentials: { get: credentialsMock },
    upstream: { send: upstreamMock },
    selectorMock,
    credentialsMock,
    upstreamMock,
  };
}

function stalledFailureBody() {
  let signalReadStarted: () => void = () => undefined;
  const readStarted = new Promise<void>((resolve) => {
    signalReadStarted = resolve;
  });
  const returned = vi.fn(() => new Promise<IteratorResult<Uint8Array | string>>(() => undefined));
  const body: AsyncIterable<Uint8Array | string> = {
    [Symbol.asyncIterator]() {
      return {
        next: () => {
          signalReadStarted();
          return new Promise<IteratorResult<Uint8Array | string>>(() => undefined);
        },
        return: returned,
      };
    },
  };
  const cancel = vi.fn(() => new Promise<void>(() => undefined));
  return { body, cancel, readStarted, returned };
}

describe("account-aware response handler", () => {
  it.each(["buffered", "streamed"] as const)(
    "records typed HTTP 200 SSE failures before retry (%s)",
    async (kind) => {
      const state = ports();
      const traces: RouterProtocolTraceEvent[] = [];
      const raw = vi.fn();
      const payload = `data: ${JSON.stringify({ type: "error", error: { code: "server_error", message: "temporary", unexpected: { nested: [1, { future: true }] } } })}\n\n`;
      state.upstreamMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body:
          kind === "buffered"
            ? payload
            : (async function* () {
                await Promise.resolve();
                yield payload;
              })(),
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        protocolTrace: (event) => traces.push(event),
        onSensitiveSseFailure: raw,
        retryDelay: () => Promise.resolve(),
        retryJitter: () => 0,
      });
      await expect(handler(request())).resolves.toMatchObject({ status: 200 });
      expect(state.upstreamMock).toHaveBeenCalledTimes(2);
      expect(traces).toContainEqual(
        expect.objectContaining({
          phase: "upstream-response",
          upstreamStatus: 200,
          upstreamErrorCode: "server_error",
          eventType: "failure:sse-error",
        }),
      );
      const retry = traces.find((event) => event.phase === "replay");
      expect(retry).toMatchObject({ attempt: 1, upstreamErrorCode: "server_error" });
      expect(retry?.attemptDurationMs).toBeGreaterThanOrEqual(0);
      expect(retry?.recoveryRemainingMs).toBeGreaterThan(0);
      expect(retry?.retryDelayMs).toBeGreaterThan(0);
      expect(raw).toHaveBeenCalledWith({
        requestId: REQUEST_ID,
        attempt: 1,
        upstreamStatus: 200,
        eventData: payload.slice(6).trim(),
      });
    },
  );

  it("moves immediately to the next eligible account when overload has retry-after", async () => {
    const state = ports();
    const sends: AccountId[] = [];
    const delays: number[] = [];
    const overload =
      'data: {"type":"error","error":{"code":"server_is_overloaded","headers":{"retry-after":"371","retry-after-ms":"371000"}}}\n\n';
    state.selectorMock
      .mockReset()
      .mockResolvedValueOnce({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID })
      .mockResolvedValueOnce({ accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" });
    state.upstreamMock.mockImplementation(({ accountId }) => {
      sends.push(accountId);
      if (sends.length < 2) {
        return Promise.resolve({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: overload,
        });
      }
      return Promise.resolve({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: ok\n\n",
      });
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 4,
          maxAttemptsPerAccount: 10,
          retryIntervalMs: 1_000,
        }),
      retryDelay: (milliseconds) => {
        delays.push(milliseconds);
        return Promise.resolve();
      },
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 200, body: "data: ok\n\n" });
    expect(sends).toEqual([ACCOUNT_ID, ACCOUNT_ID_B]);
    expect(delays).toEqual([]);
  });

  it.each(["buffered", "streamed"] as const)(
    "reads retry-after from response.failed error headers (%s)",
    async (kind) => {
      const state = ports();
      const sends: AccountId[] = [];
      const delays: number[] = [];
      const failed = `data: ${JSON.stringify({
        type: "response.failed",
        response: {
          status: "failed",
          error: {
            code: "server_is_overloaded",
            headers: { "retry-after": "371", "retry-after-ms": "371000" },
          },
        },
      })}\n\n`;
      state.selectorMock
        .mockReset()
        .mockResolvedValueOnce({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID })
        .mockResolvedValueOnce({
          accountId: ACCOUNT_ID_B,
          providerAccountId: "provider-account-2",
        });
      state.upstreamMock.mockImplementation(({ accountId }) => {
        sends.push(accountId);
        return Promise.resolve(
          sends.length === 1
            ? {
                status: 200,
                headers: { "content-type": "text/event-stream" },
                body:
                  kind === "buffered"
                    ? failed
                    : (async function* () {
                        await Promise.resolve();
                        yield failed;
                      })(),
              }
            : {
                status: 200,
                headers: { "content-type": "text/event-stream" },
                body: "data: ok\n\n",
              },
        );
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 3,
            maxAttemptsPerAccount: 10,
            retryIntervalMs: 1_000,
          }),
        retryDelay: (milliseconds) => {
          delays.push(milliseconds);
          return Promise.resolve();
        },
        retryJitter: () => 0,
      });

      await expect(handler(request())).resolves.toMatchObject({
        status: 200,
        body: "data: ok\n\n",
      });
      expect(sends).toEqual([ACCOUNT_ID, ACCOUNT_ID_B]);
      expect(delays).toEqual([]);
    },
  );

  it("uses the configured pool delay when overload has no eligible alternate", async () => {
    const state = ports();
    const delays: number[] = [];
    const traces: RouterProtocolTraceEvent[] = [];
    const overload =
      'data: {"type":"error","error":{"code":"server_is_overloaded","headers":{"retry-after":"371","retry-after-ms":"371000"}}}\n\n';
    state.selectorMock.mockReset().mockResolvedValue({
      accountId: ACCOUNT_ID,
      providerAccountId: PROVIDER_ACCOUNT_ID,
    });
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: overload,
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: ok\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      protocolTrace: (event) => traces.push(event),
      retryJitter: () => 0.5,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
          maxAttemptsPerAccount: 10,
          retryIntervalMs: 1_000,
          poolRetryIntervalMs: 20_000,
        }),
      retryDelay: (milliseconds) => {
        delays.push(milliseconds);
        return Promise.resolve();
      },
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 200, body: "data: ok\n\n" });
    expect(delays).toEqual([20_000]);
    expect(traces).toContainEqual(
      expect.objectContaining({
        phase: "replay",
        providerRetryAfterMs: 371_000,
        retryDelayMs: 20_000,
      }),
    );
  });

  it.each(["buffered", "streamed"] as const)(
    "does not record incomplete output as success (%s)",
    async (kind) => {
      const state = ports();
      const events: RoutingEvent[] = [];
      const payload =
        'data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n';
      state.upstreamMock.mockResolvedValue({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body:
          kind === "buffered"
            ? payload
            : (async function* () {
                await Promise.resolve();
                yield payload;
              })(),
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        events: {
          append: (event) => {
            events.push(event);
          },
        },
      });
      const response = await handler(request());
      let forwarded = "";
      if (typeof response.body === "string") forwarded = response.body;
      else for await (const chunk of response.body as AsyncIterable<string>) forwarded += chunk;
      expect(forwarded).toBe(payload);
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(events.filter(({ kind: eventKind }) => eventKind === "request-completed")).toEqual([]);
      expect(events.at(-1)).toMatchObject({ kind: "request-failed", reasonCode: "stream-failed" });
    },
  );

  it("diagnoses an unknown HTTP 400 without replay or inferring a compact route", async () => {
    const state = ports();
    const traces: RouterProtocolTraceEvent[] = [];
    state.upstreamMock.mockResolvedValue({
      status: 400,
      headers: {},
      body: JSON.stringify({ detail: "private-content-must-not-appear" }),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      protocolTrace: (event) => traces.push(event),
    });
    await expect(handler(request())).resolves.toMatchObject({ status: 400 });
    expect(state.upstreamMock).toHaveBeenCalledOnce();
    expect(traces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          route: "responses",
          phase: "upstream-response",
          upstreamStatus: 400,
          failureCategory: "unknown",
          upstreamFailureShape: "root-detail-string",
          upstreamDetailKind: "unknown",
        }),
      ]),
    );
    expect(JSON.stringify(traces)).not.toContain("private-content-must-not-appear");
  });

  it.each([
    ["Unsupported parameter: 'background'.", "unsupported-parameter", "background"],
    ["Unsupported parameter: background", "unsupported-parameter", "background"],
    ['Unknown parameter: "generate"', "unsupported-parameter", "generate"],
    ["Missing required parameter: `input`.", "missing-required-parameter", "input"],
    [
      "Your input exceeds the context window of this model. Please adjust your input and try again.",
      "context-too-large",
      undefined,
    ],
    ["Context length exceeded.", "context-too-large", undefined],
    ["Input is too long.", "context-too-large", undefined],
    ["Invalid encrypted content.", "invalid-encrypted-content", undefined],
    ["The encrypted content could not be verified.", "invalid-encrypted-content", undefined],
    [
      "The encrypted content private-encrypted-token-not-for-traces== could not be verified.",
      "invalid-encrypted-content",
      undefined,
    ],
    ["Unsupported parameter: 'private_account_identifier'.", "unsupported-parameter", undefined],
    ["prefix Unsupported parameter: 'input'.", "unknown", undefined],
    ["Missing required parameter: 'input'. private-suffix", "unknown", undefined],
    ["Unsupported parameter: 'input\".", "unknown", undefined],
    ["Unsupported parameter: 'input'.\nprivate-suffix", "unknown", undefined],
    ["private-detail-".repeat(400), "unknown", undefined],
  ] as const)(
    "summarizes HTTP 400 detail without changing routing: %s",
    async (detail, kind, field) => {
      const state = ports();
      const traces: RouterProtocolTraceEvent[] = [];
      const events: RoutingEvent[] = [];
      const body = JSON.stringify({ detail });
      state.upstreamMock.mockResolvedValue({ status: 400, headers: {}, body });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        protocolTrace: (event) => traces.push(event),
        events: { append: (event) => void events.push(event) },
      });

      await expect(handler(request())).resolves.toMatchObject({ status: 400, body });
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(state.selectorMock).toHaveBeenCalledOnce();
      const inspected = traces.find((event) => event.phase === "upstream-response");
      expect(inspected).toMatchObject({
        upstreamStatus: 400,
        failureCategory: "unknown",
        upstreamFailureShape: "root-detail-string",
        upstreamDetailKind: kind,
      });
      expect(inspected?.upstreamDetailField).toBe(field);
      expect(inspected).not.toHaveProperty("upstreamErrorCode");
      expect(inspected).not.toHaveProperty("upstreamErrorParam");
      expect(events.at(-1)).toMatchObject({ kind: "request-failed", reasonCode: "upstream-400" });
      expect(traces.some((event) => event.phase === "fallback" || event.phase === "replay")).toBe(
        false,
      );
      expect(JSON.stringify(traces)).not.toContain(detail);
      expect(JSON.stringify(traces)).not.toContain("private-encrypted-token-not-for-traces");
      expect(JSON.stringify(traces)).not.toContain("private_account_identifier");
    },
  );

  it.each(["bytes", "stream"])(
    "summarizes bounded materialized HTTP 400 %s bodies",
    async (kind) => {
      const state = ports();
      const traces: RouterProtocolTraceEvent[] = [];
      const bytes = new TextEncoder().encode(
        JSON.stringify({ detail: "Missing required parameter: 'model'." }),
      );
      state.upstreamMock.mockResolvedValue({
        status: 400,
        headers: {},
        body:
          kind === "bytes"
            ? bytes
            : (async function* () {
                await Promise.resolve();
                yield bytes;
              })(),
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        protocolTrace: (event) => traces.push(event),
      });
      await expect(handler(request())).resolves.toMatchObject({ status: 400 });
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(traces.find((event) => event.phase === "upstream-response")).toMatchObject({
        upstreamDetailKind: "missing-required-parameter",
        upstreamDetailField: "model",
        failureCategory: "unknown",
      });
    },
  );

  it.each([
    { status: 400, payload: { detail: { message: "Invalid encrypted content." } } },
    { status: 400, payload: { error: { message: "Invalid encrypted content." } } },
    { status: 400, payload: { response: { detail: "Invalid encrypted content." } } },
    { status: 400, payload: [{ detail: "Invalid encrypted content." }] },
    { status: 422, payload: { detail: "Invalid encrypted content." } },
  ])(
    "does not widen detail diagnostics beyond HTTP 400 root.detail (%j)",
    async ({ status, payload }) => {
      const state = ports();
      const traces: RouterProtocolTraceEvent[] = [];
      state.upstreamMock.mockResolvedValue({ status, headers: {}, body: JSON.stringify(payload) });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        protocolTrace: (event) => traces.push(event),
      });
      await expect(handler(request())).resolves.toMatchObject({ status });
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      for (const trace of traces) {
        expect(trace).not.toHaveProperty("upstreamDetailKind");
        expect(trace).not.toHaveProperty("upstreamDetailField");
      }
    },
  );

  it("keeps typed retry policy independent of conflicting detail diagnostics", async () => {
    const state = ports();
    const traces: RouterProtocolTraceEvent[] = [];
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 400,
        headers: {},
        body: JSON.stringify({
          error: { code: "server_is_overloaded" },
          detail: "Missing required parameter: 'input'.",
        }),
      })
      .mockResolvedValueOnce({ status: 200, headers: {}, body: "recovered" });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      protocolTrace: (event) => traces.push(event),
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 2,
          maxAttemptsPerAccount: 2,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 200, body: "recovered" });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(traces.find((event) => event.phase === "upstream-response")).toMatchObject({
      upstreamErrorCode: "server_is_overloaded",
      upstreamDetailKind: "missing-required-parameter",
      upstreamDetailField: "input",
    });
    expect(traces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: "replay", failureCode: "transient-retry" }),
      ]),
    );
  });

  it.each([false, true])(
    "does not mark an oversized incomplete event as success (created=%s)",
    async (created) => {
      const state = ports();
      const events: RoutingEvent[] = [];
      const payload =
        (created ? 'data: {"type":"response.created"}\n\n' : "") +
        `data: ${JSON.stringify({ type: "response.incomplete", response: { status: "incomplete", output: [{ text: "x".repeat(4 * 1024 * 1024 + 1) }] } })}\n\n`;
      state.upstreamMock.mockResolvedValue({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: payload,
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        events: {
          append: (event) => {
            events.push(event);
          },
        },
      });
      await expect(handler(request())).resolves.toMatchObject({ status: 200, body: payload });
      expect(events.at(-1)).toMatchObject({ kind: "request-failed", reasonCode: "stream-failed" });
      expect(events.some((event) => event.kind === "request-completed")).toBe(false);
      expect(state.upstreamMock).toHaveBeenCalledOnce();
    },
  );

  it.each(
    (["selection", "credentials-get", "credentials-refresh", "admission-resume"] as const).flatMap(
      (phase) => (["deadline", "cancellation"] as const).map((stop) => ({ phase, stop })),
    ),
  )("stops a non-cooperative $phase wait on $stop", async ({ phase, stop }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T00:00:00.000Z"));
    try {
      const state = ports();
      const controller = new AbortController();
      const waitSignals: AbortSignal[] = [];
      let markStarted: () => void = () => undefined;
      const started = new Promise<void>((resolve) => (markStarted = resolve));
      let completeLate: () => void = () => undefined;
      if (phase === "selection") {
        state.selectorMock.mockImplementation(({ signal }) => {
          waitSignals.push(signal);
          markStarted();
          return new Promise((resolve) => {
            completeLate = () =>
              resolve({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID });
          });
        });
      } else if (phase === "credentials-get" || phase === "credentials-refresh") {
        state.credentialsMock.mockImplementation((_id, options) => {
          if (phase === "credentials-refresh" && !options?.forceRefresh) {
            return Promise.resolve({
              accessToken: ACCESS_TOKEN,
              providerAccountId: PROVIDER_ACCOUNT_ID,
            });
          }
          if (options?.signal !== undefined) waitSignals.push(options.signal);
          markStarted();
          return new Promise((resolve) => {
            completeLate = () =>
              resolve({
                accessToken: "late-refreshed-fixture",
                providerAccountId: PROVIDER_ACCOUNT_ID,
              });
          });
        });
        if (phase === "credentials-refresh") {
          state.upstreamMock.mockResolvedValue({
            status: 401,
            body: '{"error":{"code":"invalid_token"}}',
          });
        }
      } else {
        state.selectorMock.mockResolvedValue(null);
        state.selector = {
          select: state.selectorMock,
          takeUnavailableState: () => ({ reasonCode: "all-circuits-open", temporary: true }),
        };
      }
      const events: RoutingEvent[] = [];
      const traces: RouterProtocolTraceEvent[] = [];
      const handler = createAccountAwareResponsesHandler({
        ...state,
        protocolTrace: (event) => traces.push(event),
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 2,
            recoveryTimeoutMs: 30_000,
          }),
        retryDelay: () => Promise.resolve(),
        events: { append: (event) => void events.push(event) },
      });
      const pending = handler(
        request({
          signal: controller.signal,
          ...(phase !== "admission-resume"
            ? {}
            : {
                recoveryAdmission: {
                  pause: () => true,
                  resume: (signal?: AbortSignal) => {
                    if (signal !== undefined) waitSignals.push(signal);
                    markStarted();
                    return new Promise<void>((resolve) => (completeLate = resolve));
                  },
                },
              }),
        }),
      );
      let settled = false;
      void pending.then(() => (settled = true));
      await started;
      if (stop === "deadline") {
        await vi.advanceTimersByTimeAsync(29_999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
      } else {
        controller.abort(requestAbortReason("downstream-websocket-close"));
      }
      await expect(pending).resolves.toMatchObject({ status: stop === "deadline" ? 504 : 499 });
      expect(waitSignals).toHaveLength(1);
      expect(waitSignals[0]?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      const expectedSends = phase === "credentials-refresh" ? 1 : 0;
      expect(state.upstreamMock).toHaveBeenCalledTimes(expectedSends);
      expect(events.at(-1)).toMatchObject({
        kind: stop === "deadline" ? "request-failed" : "request-cancelled",
        reasonCode: stop === "deadline" ? "recovery-timeout" : "downstream-websocket-close",
      });
      expect(traces.at(-1)).toMatchObject({
        phase: "terminal",
        route: "responses",
        failureCategory: stop === "deadline" ? "deadline" : "cancelled",
      });
      const eventCount = events.length;
      completeLate();
      await vi.advanceTimersByTimeAsync(0);
      expect(state.upstreamMock).toHaveBeenCalledTimes(expectedSends);
      expect(events).toHaveLength(eventCount);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a real queued admission resume at the existing recovery deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T00:00:00.000Z"));
    try {
      const state = ports();
      const admission = new WorkAdmissionController({ maxActive: 1 });
      const lease = await admission.acquire({ requestId: "deadline-fixture" });
      let blocker: ReturnType<WorkAdmissionController["acquire"]> | undefined;
      let markQueued: () => void = () => undefined;
      const queued = new Promise<void>((resolve) => (markQueued = resolve));
      state.selectorMock.mockResolvedValue(null);
      state.selector = {
        select: state.selectorMock,
        takeUnavailableState: () => ({ reasonCode: "all-circuits-open", temporary: true }),
      };
      const handler = createAccountAwareResponsesHandler({
        ...state,
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 1,
            recoveryTimeoutMs: 30_000,
          }),
        retryDelay: () => Promise.resolve(),
      });
      const pending = handler(
        request({
          recoveryAdmission: {
            pause: () => {
              expect(admission.park()).toBe(true);
              lease.release();
              blocker = admission.acquire({ requestId: "deadline-blocker" });
              return true;
            },
            resume: async (signal) => {
              try {
                const acquired = admission.acquire({
                  requestId: "deadline-resume",
                  ...(signal === undefined ? {} : { signal }),
                  timeoutMs: 60_000,
                });
                markQueued();
                (await acquired).release();
              } finally {
                admission.unpark();
              }
            },
          },
        }),
      );
      await queued;
      expect(admission.metrics).toMatchObject({ active: 1, queued: 1, parked: 1 });
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(pending).resolves.toMatchObject({ status: 504 });
      expect(admission.metrics).toMatchObject({ active: 1, queued: 0, parked: 0 });
      (await blocker)?.release();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(admission.metrics).toMatchObject({
        active: 0,
        queued: 0,
        parked: 0,
        admittedTotal: 2,
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not resume admission when the retry delay reaches the recovery deadline", async () => {
    const state = ports();
    let time = Date.parse("2026-11-02T00:00:00.000Z");
    state.selectorMock.mockImplementation(() => {
      time += 29_990;
      return Promise.resolve(null);
    });
    state.selector = {
      select: state.selectorMock,
      takeUnavailableState: () => ({ reasonCode: "all-circuits-open", temporary: true }),
    };
    const resume = vi.fn(() => Promise.resolve());
    const handler = createAccountAwareResponsesHandler({
      ...state,
      now: () => new Date(time),
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 1,
          recoveryTimeoutMs: 30_000,
        }),
      retryDelay: (milliseconds) => {
        time += milliseconds;
        return Promise.resolve();
      },
      retryJitter: () => 0.5,
    });
    await expect(
      handler(request({ recoveryAdmission: { pause: () => true, resume } })),
    ).resolves.toMatchObject({ status: 504 });
    expect(resume).not.toHaveBeenCalled();
    expect(state.selectorMock).toHaveBeenCalledOnce();
    expect(state.upstreamMock).not.toHaveBeenCalled();
  });

  it("keeps healthy visible streaming alive after the pre-visible recovery deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T00:00:00.000Z"));
    try {
      const state = ports();
      let finish: () => void = () => undefined;
      const completion = new Promise<void>((resolve) => (finish = resolve));
      state.upstreamMock.mockResolvedValue({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: (async function* () {
          yield 'data: {"type":"response.output_text.delta","delta":"visible"}\n\n';
          await completion;
          yield 'data: {"type":"response.completed"}\n\n';
        })(),
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 2,
            recoveryTimeoutMs: 30_000,
          }),
      });
      const response = await handler(request());
      expect(response.status).toBe(200);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state.upstreamMock.mock.calls[0]?.[0].signal.aborted).toBe(false);
      expect(state.selectorMock.mock.calls[0]?.[0].signal.aborted).toBe(false);
      expect(state.credentialsMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      finish();
      const chunks: string[] = [];
      for await (const chunk of response.body as AsyncIterable<string>) chunks.push(chunk);
      expect(chunks.join("")).toContain("response.completed");
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes GPT-6.1 Sol without rewriting its model or reasoning effort", async () => {
    const state = ports();
    const handler = createAccountAwareResponsesHandler(state);
    const body = {
      model: "gpt-6.1-sol",
      input: "hello",
      reasoning: { effort: "ultra" },
    };

    await expect(handler(request({ body }))).resolves.toMatchObject({ status: 200 });
    expect(state.selectorMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-6.1-sol" }),
    );
    expect(state.upstreamMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-6.1-sol", body }),
    );
  });

  it("injects the selected account credential only into the upstream port", async () => {
    const state = ports();
    const handler = createAccountAwareResponsesHandler(state);
    const selectedInputs: Array<Parameters<AccountSelectionPort["select"]>[0]> = [];
    state.selector = {
      select: (input) => {
        selectedInputs.push(input);
        return Promise.resolve({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID });
      },
    };
    const result = await handler(request());

    expect(result).toMatchObject({ status: 200, body: "data: ok\n\n" });
    expect(selectedInputs).toHaveLength(1);
    expect(selectedInputs[0]).toMatchObject({ requestId: REQUEST_ID, model: "gpt-5.6-sol" });
    expect(selectedInputs[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(state.upstreamMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: ACCOUNT_ID,
        providerAccountId: PROVIDER_ACCOUNT_ID,
        accessToken: ACCESS_TOKEN,
        model: "gpt-5.6-sol",
      }),
    );
    expect(JSON.stringify(result)).not.toContain(ACCESS_TOKEN);
  });

  it("observes only safe response metadata and never lets observation replace a response", async () => {
    const state = ports();
    state.upstreamMock.mockResolvedValue({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "x-codex-primary-used-percent": "25",
        authorization: "Bearer upstream-secret",
        "set-cookie": "private-cookie",
      },
      body: "data: ok\n\n",
    });
    const observe = vi.fn().mockRejectedValue(new Error("metadata unavailable"));
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseMetadata: { observe },
      now: () => new Date("2026-07-28T00:00:00.000Z"),
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 200 });
    expect(observe).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      model: "gpt-5.6-sol",
      status: 200,
      observedAt: "2026-07-28T00:00:00.000Z",
      headers: {
        "content-type": "text/event-stream",
        "x-codex-primary-used-percent": "25",
      },
    });
    expect(JSON.stringify(observe.mock.calls)).not.toContain("upstream-secret");
    expect(JSON.stringify(observe.mock.calls)).not.toContain("private-cookie");
  });

  it("records exact completed token usage without retaining response content", async () => {
    const state = ports();
    const record = vi.fn().mockResolvedValue(true);
    state.upstreamMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `data: ${JSON.stringify({
        type: "response.completed",
        response: {
          id: "resp_usage",
          output: [],
          usage: {
            input_tokens: 120,
            input_tokens_details: { cached_tokens: 20 },
            output_tokens: 40,
            output_tokens_details: { reasoning_tokens: 10 },
            total_tokens: 160,
          },
        },
      })}\n\n`,
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      tokenUsage: { record },
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });

    await handler(request());

    expect(record).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      accountId: ACCOUNT_ID,
      model: "gpt-5.6-sol",
      capturedAt: "2026-07-26T00:00:00.000Z",
      inputTokens: 120,
      cachedInputTokens: 20,
      outputTokens: 40,
      reasoningOutputTokens: 10,
      totalTokens: 160,
    });
    expect(JSON.stringify(record.mock.calls)).not.toContain("access-token-must-stay-main");
  });

  it("treats a completed event without a nested response id as terminal success", async () => {
    const state = ports();
    const recordFailure = vi.fn();
    const events: RoutingEvent[] = [];
    state.selector = { select: state.selectorMock, recordFailure };
    state.upstreamMock.mockResolvedValue({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: (async function* () {
        await Promise.resolve();
        yield 'data: {"type":"response.created","response":{"id":"resp_lite"}}\n\n';
        yield 'data: {"type":"response.completed"}\n\n';
      })(),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
    });

    const response = await handler(request());
    for await (const chunk of response.body as AsyncIterable<Uint8Array | string>) void chunk;

    expect(recordFailure).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ kind: "request-completed", reasonCode: "success" });
  });

  it("does not misclassify a large completed SSE event as a truncated stream", async () => {
    const state = ports();
    const recordFailure = vi.fn();
    const events: RoutingEvent[] = [];
    state.selector = { select: state.selectorMock, recordFailure };
    state.upstreamMock.mockResolvedValue({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: (async function* () {
        await Promise.resolve();
        yield 'data: {"type":"response.created","response":{"id":"resp_large"}}\n\n';
        yield `data: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_large",
            output: [{ type: "message", content: "x".repeat(128 * 1024) }],
          },
        })}\n\n`;
      })(),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
    });

    const response = await handler(request());
    for await (const chunk of response.body as AsyncIterable<Uint8Array | string>) void chunk;

    expect(recordFailure).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ kind: "request-completed", reasonCode: "success" });
  });

  it("passes a one-run stable account ID only to selection, never upstream headers", async () => {
    const state = ports();
    const recordAccepted = vi.fn();
    state.selector = { select: state.selectorMock, recordAccepted };
    const handler = createAccountAwareResponsesHandler(state);
    await handler(request({ oneRunAccountId: ACCOUNT_ID }));

    expect(state.selectorMock).toHaveBeenCalledWith(
      expect.objectContaining({ oneRunAccountId: ACCOUNT_ID }),
    );
    expect(state.upstreamMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ oneRunAccountId: ACCOUNT_ID }),
    );
    expect(recordAccepted).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: ACCOUNT_ID,
        oneRunAccountId: ACCOUNT_ID,
        responseStatus: 200,
      }),
    );
  });

  it("returns stable typed outcomes without exposing account auth failures as global logout", async () => {
    const state = ports();
    const handler = createAccountAwareResponsesHandler(state);
    const invalidModel = await handler(request({ body: {} }));
    expect(invalidModel.status).toBe(400);
    expect(invalidModel.body).toContain("invalid_model");
    state.selectorMock.mockResolvedValueOnce(null);
    const noAccount = await handler(request());
    expect(noAccount.status).toBe(503);
    expect(noAccount.body).toContain("no_account_available");
    expect(noAccount.headers?.["retry-after"]).toBe("1");
    state.credentialsMock.mockResolvedValueOnce(null);
    const reauth = await handler(request());
    expect(reauth.status).toBe(503);
    expect(reauth.body).toContain("account_auth_unavailable");
    expect(reauth.headers?.["retry-after"]).toBe("5");
    state.upstreamMock.mockRejectedValueOnce(new Error(ACCESS_TOKEN));
    const upstreamFailure = await handler(request());
    expect(upstreamFailure.status).toBe(502);
    expect(JSON.stringify(upstreamFailure)).not.toContain(ACCESS_TOKEN);
  });

  it("refreshes once and retries the same account after an upstream 401", async () => {
    const state = ports();
    state.credentialsMock.mockImplementation((_accountId, options) =>
      Promise.resolve({
        accessToken: options?.forceRefresh === true ? "rotated-access" : ACCESS_TOKEN,
        providerAccountId: PROVIDER_ACCOUNT_ID,
      }),
    );
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 401,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "invalid_token" } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const traces: RouterProtocolTraceEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      protocolTrace: (event) => traces.push(event),
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.selectorMock).toHaveBeenCalledOnce();
    expect(state.credentialsMock.mock.calls[1]?.[0]).toBe(ACCOUNT_ID);
    expect(state.credentialsMock.mock.calls[1]?.[1]).toMatchObject({
      forceRefresh: true,
      trigger: "upstream-unauthorized",
    });
    expect(state.credentialsMock.mock.calls[1]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(state.upstreamMock.mock.calls.map(([input]) => input.accessToken)).toEqual([
      ACCESS_TOKEN,
      "rotated-access",
    ]);
    expect(state.upstreamMock.mock.calls.map(([input]) => input.attempt)).toEqual([1, 1]);
    expect(state.upstreamMock.mock.calls.map(([input]) => input.sendOrdinal)).toEqual([1, 2]);
    expect(state.upstreamMock.mock.calls[0]?.[0].remainingRecoveryMs).toBeTypeOf("number");
    expect(state.upstreamMock.mock.calls[1]?.[0].remainingRecoveryMs).toBeTypeOf("number");
    expect(state.upstreamMock.mock.calls[1]?.[0].remainingRecoveryMs).toBeLessThanOrEqual(
      state.upstreamMock.mock.calls[0]?.[0].remainingRecoveryMs ?? Number.MAX_SAFE_INTEGER,
    );
    expect(traces).toContainEqual(
      expect.objectContaining({
        phase: "replay",
        failureCode: "upstream-401-token-refreshed",
      }),
    );
  });

  it("does not loop or replay a 401 when forced refresh cannot rotate the token", async () => {
    const state = ports();
    state.credentialsMock
      .mockResolvedValueOnce({
        accessToken: ACCESS_TOKEN,
        providerAccountId: PROVIDER_ACCOUNT_ID,
      })
      .mockResolvedValueOnce(null);
    state.upstreamMock.mockResolvedValueOnce({
      status: 401,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: { code: "invalid_token" } }),
    });
    const handler = createAccountAwareResponsesHandler(state);

    const response = await handler(request());
    expect(response.status).toBe(503);
    expect(response.body).toEqual(expect.stringContaining("account_auth_unavailable"));
    expect(state.upstreamMock).toHaveBeenCalledOnce();
    expect(state.credentialsMock).toHaveBeenCalledTimes(2);
  });

  it("records a bounded upstream error code without logging the response message", async () => {
    const state = ports();
    const secretMessage = "private upstream diagnostic must not enter routing events";
    state.upstreamMock.mockResolvedValueOnce({
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: {
          code: "previous_response_not_found",
          param: "previous_response_id",
          message: secretMessage,
        },
      }),
    });
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 400 });
    expect(events.at(-1)).toMatchObject({
      kind: "request-failed",
      reasonCode: "upstream-400-previous_response_not_found",
    });
    expect(JSON.stringify(events)).not.toContain(secretMessage);
    expect(JSON.stringify(events)).not.toContain("previous_response_id");
  });

  it("does not select or read credentials after cancellation", async () => {
    const state = ports();
    const controller = new AbortController();
    controller.abort();
    const handler = createAccountAwareResponsesHandler(state);
    const cancelled = await handler(request({ signal: controller.signal }));
    expect(cancelled.status).toBe(499);
    expect(cancelled.body).toContain("request_cancelled");
    expect(state.selectorMock).not.toHaveBeenCalled();
    expect(state.credentialsMock).not.toHaveBeenCalled();
  });

  it("records affinity only after a successful upstream acceptance", async () => {
    const state = ports();
    const recordAccepted = vi.fn();
    state.selector = { select: state.selectorMock, recordAccepted };
    const handler = createAccountAwareResponsesHandler(state);
    await handler(request({ sessionKey: "session-a" }));
    expect(recordAccepted).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      accountId: ACCOUNT_ID,
      sessionKey: "session-a",
      responseStatus: 200,
    });

    state.upstreamMock.mockResolvedValueOnce({
      status: 429,
      headers: {},
      body: JSON.stringify({ error: { code: "usage_limit_reached" } }),
    });
    await handler(request({ sessionKey: "session-b" }));
    expect(recordAccepted).toHaveBeenCalledTimes(1);
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
  });

  it("retries one pre-visible rate limit on a different automatic account", async () => {
    const state = ports();
    const recordFailure = vi.fn();
    const recordQuotaFailure = vi.fn();
    state.selector = { select: state.selectorMock, recordFailure, recordQuotaFailure };
    state.selectorMock.mockImplementation((input) =>
      Promise.resolve(
        input.excludeAccountIds?.includes(ACCOUNT_ID) === true
          ? { accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" }
          : { accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID },
      ),
    );
    state.credentialsMock.mockImplementation((selectedAccountId) =>
      Promise.resolve({
        accessToken: ACCESS_TOKEN,
        providerAccountId:
          selectedAccountId === ACCOUNT_ID ? PROVIDER_ACCOUNT_ID : "provider-account-2",
      }),
    );
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 429,
        headers: { "retry-after": "1" },
        body: "limited",
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: {
        append: (event) => {
          events.push(event);
        },
      },
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock.mock.calls.map(([input]) => input.accountId)).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID_B,
    ]);
    expect(recordFailure).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      accountId: ACCOUNT_ID,
      reason: "rate-limit",
      cooldownMs: 1_000,
    });
    expect(recordQuotaFailure).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      accountId: ACCOUNT_ID,
      model: "gpt-5.6-sol",
      kind: "rate-limit",
      cooldownMs: 1_000,
    });
    expect(state.selectorMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ excludeAccountIds: [ACCOUNT_ID] }),
    );
    expect(
      events.filter(({ kind }) => kind === "account-selected").map(({ accountId }) => accountId),
    ).toEqual([ACCOUNT_ID, ACCOUNT_ID_B]);
    expect(events.at(-1)?.kind).toBe("request-completed");
  });

  it("waits for a temporarily unavailable pool and reselects after a soft 429", async () => {
    const state = ports();
    let time = Date.parse("2026-09-23T00:00:00.000Z");
    let selections = 0;
    state.selectorMock.mockImplementation((input) => {
      selections += 1;
      if (selections === 1) {
        return Promise.resolve({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID });
      }
      if (input.excludeAccountIds?.includes(ACCOUNT_ID) || selections === 3) {
        return Promise.resolve(null);
      }
      return Promise.resolve({ accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" });
    });
    state.selector = {
      select: state.selectorMock,
      takeUnavailableState: () => ({ reasonCode: "all-circuits-open", temporary: true }),
    };
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 429,
        headers: { "retry-after": "2" },
        body: JSON.stringify({ error: { code: "rate_limit_exceeded" } }),
      })
      .mockResolvedValueOnce({ status: 200, headers: {}, body: "data: recovered\n\n" });
    const retryDelay = vi.fn((milliseconds: number) => {
      time += milliseconds;
      return Promise.resolve();
    });
    const traces: RouterProtocolTraceEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      now: () => new Date(time),
      protocolTrace: (event) => traces.push(event),
      retryDelay,
      retryJitter: () => 0.5,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 5,
          maxAttemptsPerAccount: 1,
          recoveryTimeoutMs: 10_000,
          retryIntervalMs: 1_000,
          poolRetryIntervalMs: 20_000,
        }),
    });

    const response = await handler(request());
    expect({ response, traces }).toMatchObject({ response: { status: 200 } });
    expect(traces.some((event) => event.phase === "recovery-heartbeat")).toBe(true);
    expect(state.upstreamMock.mock.calls.map(([input]) => input.accountId)).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID_B,
    ]);
    expect(retryDelay.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([20_000, 1_000]);
    expect(state.selectorMock.mock.calls[1]?.[0].excludeAccountIds).toEqual([ACCOUNT_ID]);
    expect(state.selectorMock.mock.calls[2]?.[0].excludeAccountIds).toBeUndefined();
  });

  it.each([false, true])(
    "waits before the first upstream attempt (exhausted=%s)",
    async (exhausted) => {
      const state = ports();
      let time = Date.parse("2026-09-23T00:00:00.000Z");
      state.selectorMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID });
      state.selector = {
        select: state.selectorMock,
        takeUnavailableState: () => ({
          reasonCode: "all-circuits-open",
          temporary: !exhausted,
          ...(exhausted ? { quotaExhausted: true } : {}),
        }),
      };
      const handler = createAccountAwareResponsesHandler({
        ...state,
        waitForQuotaReset: true,
        now: () => new Date(time),
        retryDelay: (milliseconds) => {
          expect(state.upstreamMock).not.toHaveBeenCalled();
          time += milliseconds;
          return Promise.resolve();
        },
        retryJitter: () => 0.5,
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 1,
            maxAttemptsPerAccount: 1,
            recoveryTimeoutMs: 10_000,
            retryIntervalMs: 1_000,
          }),
      });

      await expect(handler(request())).resolves.toMatchObject({ status: 200 });
      expect(state.selectorMock).toHaveBeenCalledTimes(3);
      expect(state.upstreamMock).toHaveBeenCalledOnce();
    },
  );

  it.each([false, true])(
    "stops waiting at the recovery deadline (exhausted=%s)",
    async (exhausted) => {
      const state = ports();
      let time = Date.parse("2026-09-23T00:00:00.000Z");
      state.selectorMock.mockResolvedValue(null);
      state.selector = {
        select: state.selectorMock,
        takeUnavailableState: () => ({
          reasonCode: "all-circuits-open",
          temporary: !exhausted,
          ...(exhausted ? { quotaExhausted: true } : {}),
        }),
      };
      const handler = createAccountAwareResponsesHandler({
        ...state,
        waitForQuotaReset: true,
        now: () => new Date(time),
        retryDelay: (milliseconds) => {
          time += milliseconds;
          return Promise.resolve();
        },
        retryJitter: () => 0.5,
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 5,
            maxAttemptsPerAccount: 1,
            recoveryTimeoutMs: 2_000,
            retryIntervalMs: 1_000,
          }),
      });

      await expect(handler(request())).resolves.toMatchObject({ status: 504 });
      expect(state.upstreamMock).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "stops waiting when the client cancels (exhausted=%s)",
    async (exhausted) => {
      const state = ports();
      const controller = new AbortController();
      state.selectorMock.mockResolvedValue(null);
      state.selector = {
        select: state.selectorMock,
        takeUnavailableState: () => ({
          reasonCode: "all-circuits-open",
          temporary: !exhausted,
          ...(exhausted ? { quotaExhausted: true } : {}),
        }),
      };
      const handler = createAccountAwareResponsesHandler({
        ...state,
        waitForQuotaReset: true,
        retryDelay: () => {
          controller.abort(requestAbortReason("downstream-websocket-close"));
          return Promise.resolve();
        },
      });

      await expect(handler(request({ signal: controller.signal }))).resolves.toMatchObject({
        status: 499,
      });
      expect(state.upstreamMock).not.toHaveBeenCalled();
    },
  );

  it.each([429, 200] as const)("resumes after the last quota failure (HTTP %s)", async (status) => {
    const state = ports();
    let confirmed = false;
    const rejected = new Set<AccountId>();
    const traces: RouterProtocolTraceEvent[] = [];
    const accounts = [ACCOUNT_ID, ACCOUNT_ID_B];
    state.selectorMock.mockImplementation(({ excludeAccountIds, quotaRecovery }) => {
      const account = accounts.find((id) => !rejected.has(id) && !excludeAccountIds?.includes(id));
      if (confirmed) expect(quotaRecovery).toBe(true);
      return Promise.resolve(
        account === undefined
          ? null
          : { accountId: account, providerAccountId: `provider-${account}` },
      );
    });
    state.selector = {
      select: state.selectorMock,
      recordQuotaFailure: async ({ accountId }) => {
        await Promise.resolve();
        rejected.add(accountId);
      },
      takeUnavailableState: () => ({
        reasonCode: "pool-exhausted.quota-exhausted-2",
        temporary: false,
        quotaExhausted: true,
      }),
    };
    const quotaError = { error: { code: "usage_limit_reached" } };
    const quotaResponse = {
      status,
      headers: { "content-type": status === 429 ? "application/json" : "text/event-stream" },
      body:
        status === 429
          ? JSON.stringify(quotaError)
          : `data: ${JSON.stringify({ type: "error", ...quotaError })}\n\n`,
    };
    state.upstreamMock.mockResolvedValueOnce(quotaResponse).mockResolvedValueOnce(quotaResponse);
    const recoveryAdmission = {
      pause: vi.fn(() => true),
      resume: vi.fn().mockResolvedValue(undefined),
    };
    const retryDelay = vi.fn(() => {
      expect(state.upstreamMock).toHaveBeenCalledTimes(2);
      expect([...rejected]).toEqual(accounts);
      if (retryDelay.mock.calls.length === 2) {
        confirmed = true;
        rejected.delete(ACCOUNT_ID);
      }
      return Promise.resolve();
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      waitForQuotaReset: true,
      retryDelay,
      protocolTrace: (event) => traces.push(event),
    });
    await expect(
      handler(request({ recoveryAdmission, bodyByteLength: 4 * 1024 * 1024 })),
    ).resolves.toMatchObject({ status: 200, body: "data: ok\n\n" });
    expect(state.upstreamMock.mock.calls.map(([input]) => input.accountId)).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID_B,
      ACCOUNT_ID,
    ]);
    expect(recoveryAdmission.pause).toHaveBeenCalledTimes(2);
    expect(recoveryAdmission.resume).toHaveBeenCalledTimes(2);
    expect(traces).toContainEqual(
      expect.objectContaining({
        phase: "recovery-heartbeat",
        failureCode: "pool-quota-exhausted",
        failureCategory: "rate-limit",
      }),
    );
  });

  it.each(["disabled", "one-run", "anchor"] as const)(
    "does not wait for quota when %s",
    async (mode) => {
      const state = ports();
      state.selectorMock.mockResolvedValue(null);
      state.selector = {
        select: state.selectorMock,
        takeUnavailableState: () => ({
          reasonCode: "quota-exhausted",
          temporary: false,
          quotaExhausted: true,
        }),
      };
      const retryDelay = vi.fn().mockResolvedValue(undefined);
      const handler = createAccountAwareResponsesHandler({
        ...state,
        waitForQuotaReset: mode !== "disabled",
        retryDelay,
        responseAnchors: {
          resolveOwner: () => Promise.resolve(ACCOUNT_ID),
          recordOwner: () => Promise.resolve(),
        },
      });
      await expect(
        handler(
          request({
            ...(mode === "one-run" ? { oneRunAccountId: ACCOUNT_ID } : {}),
            ...(mode === "anchor"
              ? { body: { model: "gpt-5.6-sol", previous_response_id: "resp_owner" } }
              : {}),
          }),
        ),
      ).resolves.toMatchObject({ status: 503 });
      expect(retryDelay).not.toHaveBeenCalled();
      expect(state.upstreamMock).not.toHaveBeenCalled();
    },
  );

  it("retries a typed model-capacity failure on the same account before output", async () => {
    const state = ports();
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream", "retry-after": "3600" },
        body: `data: ${JSON.stringify({
          type: "response.failed",
          response: {
            id: "resp_capacity",
            status: "failed",
            error: {
              code: "server_error",
              type: "server_error",
              message: "Selected model is at capacity. Please try a different model.",
            },
          },
        })}\n\n`,
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const retryDelay = vi
      .fn<(milliseconds: number, signal: AbortSignal) => Promise<void>>()
      .mockResolvedValue(undefined);
    const recoveryAdmission = {
      pause: vi.fn(() => true),
      resume: vi.fn().mockResolvedValue(undefined),
    };
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryJitter: () => 0.5,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 4,
          recoveryTimeoutMs: 2 * 60 * 60_000,
        }),
      retryDelay,
    });

    await expect(handler({ ...request(), recoveryAdmission })).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(state.selectorMock).toHaveBeenCalledOnce();
    expect(retryDelay).toHaveBeenCalledWith(5_000, expect.any(AbortSignal));
    expect(recoveryAdmission.pause).toHaveBeenCalledOnce();
    expect(recoveryAdmission.resume).toHaveBeenCalledOnce();
  });

  it("uses the base delay instead of a provider capacity wait", async () => {
    const state = ports();
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream", "retry-after": "3600" },
        body: `data: ${JSON.stringify({
          type: "response.failed",
          response: {
            id: "resp_capacity_default",
            status: "failed",
            error: {
              code: "server_error",
              type: "server_error",
              message: "Selected model is at capacity. Please try a different model.",
            },
          },
        })}\n\n`,
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const retryDelay = vi.fn().mockResolvedValue(undefined);
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryJitter: () => 0.5,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 2,
          recoveryTimeoutMs: 600_000,
        }),
      retryDelay,
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 200 });
    expect(retryDelay).toHaveBeenCalledWith(5_000, expect.any(AbortSignal));
  });

  it("allows a late pre-visible success inside the opt-in eight-hour deadline", async () => {
    const state = ports();
    let time = Date.parse("2026-09-23T00:00:00.000Z");
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream", "retry-after": "28799" },
        body: `data: ${JSON.stringify({
          type: "response.failed",
          response: {
            id: "resp_late_success",
            status: "failed",
            error: {
              code: "server_error",
              type: "server_error",
              message: "Selected model is at capacity. Please try a different model.",
            },
          },
        })}\n\n`,
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered-near-deadline\n\n",
      });
    const retryDelay = vi.fn((milliseconds: number) => {
      time += milliseconds;
      return Promise.resolve();
    });
    const recoveryAdmission = {
      pause: vi.fn(() => true),
      resume: vi.fn().mockResolvedValue(undefined),
    };
    const handler = createAccountAwareResponsesHandler({
      ...state,
      now: () => new Date(time),
      retryJitter: () => 0.5,
      retryDelay,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 2,
          recoveryTimeoutMs: 8 * 60 * 60_000,
          retryIntervalMs: 10_000,
          poolRetryIntervalMs: 20_000,
        }),
    });

    await expect(handler({ ...request(), recoveryAdmission })).resolves.toMatchObject({
      status: 200,
      body: "data: recovered-near-deadline\n\n",
    });
    expect(retryDelay).toHaveBeenCalledWith(10_000, expect.any(AbortSignal));
    expect(recoveryAdmission.pause).toHaveBeenCalledOnce();
    expect(recoveryAdmission.resume).toHaveBeenCalledOnce();
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
  });

  it("survives a modeled eight-hour outage with bounded attempts and ten-second waits", async () => {
    const state = ports();
    const startedAt = Date.parse("2026-09-23T00:00:00.000Z");
    let time = startedAt;
    let attempts = 0;
    state.upstreamMock.mockImplementation(() => {
      attempts += 1;
      if (attempts < 288) return Promise.reject(new TypeError("temporary network failure"));
      return Promise.resolve({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered-once\n\n",
      });
    });
    const retryDelay = vi.fn((milliseconds: number) => {
      expect([10_000, 20_000]).toContain(milliseconds);
      time += milliseconds;
      return Promise.resolve();
    });
    const recoveryAdmission = {
      pause: vi.fn(() => true),
      resume: vi.fn().mockResolvedValue(undefined),
    };
    const handler = createAccountAwareResponsesHandler({
      ...state,
      now: () => new Date(time),
      retryJitter: () => 0.5,
      retryDelay,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3_000,
          maxAttemptsPerAccount: 10,
          recoveryTimeoutMs: 8 * 60 * 60_000,
          retryIntervalMs: 10_000,
          poolRetryIntervalMs: 20_000,
        }),
    });

    await expect(handler({ ...request(), recoveryAdmission })).resolves.toMatchObject({
      status: 200,
      body: "data: recovered-once\n\n",
    });
    expect(attempts).toBe(288);
    expect(time - startedAt).toBeGreaterThan(2_870_000);
    expect(time - startedAt).toBeLessThan(8 * 60 * 60_000);
    expect(retryDelay).toHaveBeenCalledTimes(287);
    expect(recoveryAdmission.pause).toHaveBeenCalledTimes(287);
    expect(recoveryAdmission.resume).toHaveBeenCalledTimes(287);
  });

  it("does not turn a long provider capacity hint into an eight-hour wait", async () => {
    const state = ports();
    let time = Date.parse("2026-09-23T00:00:00.000Z");
    state.upstreamMock.mockResolvedValue({
      status: 200,
      headers: { "content-type": "text/event-stream", "retry-after": "86400" },
      body: `data: ${JSON.stringify({
        type: "response.failed",
        response: {
          id: "resp_deadline",
          status: "failed",
          error: {
            code: "server_error",
            type: "server_error",
            message: "Selected model is at capacity. Please try a different model.",
          },
        },
      })}\n\n`,
    });
    const retryDelay = vi.fn((milliseconds: number) => {
      time += milliseconds;
      return Promise.resolve();
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      now: () => new Date(time),
      retryJitter: () => 0.5,
      retryDelay,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 2,
          maxAttemptsPerAccount: 2,
          recoveryTimeoutMs: 8 * 60 * 60_000,
          retryIntervalMs: 10_000,
          poolRetryIntervalMs: 20_000,
        }),
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 200 });
    expect(retryDelay).toHaveBeenCalledWith(10_000, expect.any(AbortSignal));
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
  });

  it("retries a structured server error delivered by an HTTP-200 failed event", async () => {
    const state = ports();
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `data: ${JSON.stringify({
          type: "response.failed",
          response: {
            id: "resp_server_error",
            status: "failed",
            error: { code: "server_error", type: "server_error" },
          },
        })}\n\n`,
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const retryDelay = vi.fn().mockResolvedValue(undefined);
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 4,
          maxAttemptsPerAccount: 4,
          retryIntervalMs: 5_000,
        }),
      retryDelay,
      retryJitter: () => 0.5,
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(retryDelay).toHaveBeenCalledWith(5_000, expect.any(AbortSignal));
  });

  it("retries capacity reported in nested response status details", async () => {
    const state = ports();
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `data: ${JSON.stringify({
          type: "response.failed",
          response: {
            id: "resp_nested_capacity",
            status: "failed",
            message: "Temporary request failure",
            status_details: {
              reason: "Selected model is at capacity. Please try a different model.",
            },
          },
        })}\n\n`,
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
          maxAttemptsPerAccount: 3,
          retryIntervalMs: 5_000,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
  });

  it("starts a fresh retry cycle when every account is temporarily at capacity", async () => {
    const state = ports();
    const capacity = {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `data: ${JSON.stringify({
        type: "response.failed",
        response: {
          status: "failed",
          error: { code: "model_at_capacity" },
        },
      })}\n\n`,
    };
    state.upstreamMock
      .mockResolvedValueOnce(capacity)
      .mockResolvedValueOnce(capacity)
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
          maxAttemptsPerAccount: 1,
          retryIntervalMs: 5_000,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock).toHaveBeenCalledTimes(3);
  });

  it.each(["small", "large-materialized", "large-file"] as const)(
    "revisits six accounts after a full capacity cycle (%s)",
    async (bodyKind) => {
      const state = ports();
      const accounts = Array.from({ length: 6 }, (_, index) =>
        accountId(`00000000-0000-4000-8000-00000000000${index + 1}`),
      );
      const sends: AccountId[] = [];
      const retryWindow = 12 * 60 * 60_000;
      const traces: RouterProtocolTraceEvent[] = [];
      const model = "gpt-5.6-sol";
      const input = { model, input: "synthetic full context" };
      const bytes = 4 * 1024 * 1024;
      const file: ReplayableJsonBody = {
        kind: "replayable-json",
        storage: "file",
        byteLength: bytes,
        metadata: { model },
        async *open() {
          await Promise.resolve();
          yield new TextEncoder().encode(JSON.stringify(input));
        },
        readText: () => Promise.resolve(JSON.stringify(input)),
        dispose: () => Promise.resolve(),
      };
      state.selectorMock.mockImplementation(({ excludeAccountIds }) => {
        const account = accounts.find((id) => !excludeAccountIds?.includes(id));
        return Promise.resolve(
          account === undefined ? null : { accountId: account, providerAccountId: account },
        );
      });
      state.upstreamMock.mockImplementation(({ accountId: id }) => {
        sends.push(id);
        return Promise.resolve(
          sends.length > 60 && id === accounts[0]
            ? { status: 200, body: "data: recovered\n\n" }
            : {
                status: 503,
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ error: { code: "model_at_capacity" } }),
              },
        );
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 10_000,
            maxAttemptsPerAccount: 10,
            recoveryTimeoutMs: retryWindow,
          }),
        retryDelay: () => Promise.resolve(),
        now: () => new Date("2026-12-11T00:00:00.000Z"),
        protocolTrace: (event) => traces.push(event),
      });

      await expect(
        handler(
          request({
            body: bodyKind === "large-file" ? file : input,
            ...(bodyKind === "large-materialized" ? { bodyByteLength: bytes } : {}),
          }),
        ),
      ).resolves.toMatchObject({ status: 200, body: "data: recovered\n\n" });
      expect(sends).toEqual([
        ...accounts.flatMap((id) => Array<AccountId>(10).fill(id)),
        accounts[0],
      ]);
      expect(
        traces
          .filter(({ phase }) => phase === "upstream-send")
          .map(({ accountSlot, accountChanged }) => [accountSlot, accountChanged]),
      ).toEqual(
        sends.map((id, index) => [accounts.indexOf(id) + 1, index > 0 && id !== sends[index - 1]]),
      );
      expect(JSON.stringify(traces)).not.toContain(accounts[0]);
      expect(traces.filter((event) => event.failureCode === "pool-exhausted-retry")).toEqual([
        expect.objectContaining({
          attempt: 60,
          maxAttempts: 10_000,
          recoveryRemainingMs: retryWindow,
        }),
      ]);
    },
  );

  it("keeps quota and unsupported-model exclusions when retrying the large-request pool", async () => {
    const state = ports();
    const third = accountId("00000000-0000-4000-8000-000000000096");
    const order = [ACCOUNT_ID, ACCOUNT_ID_B, third];
    const sends: AccountId[] = [];
    state.selectorMock.mockImplementation(({ excludeAccountIds }) => {
      const account = order.find((id) => !excludeAccountIds?.includes(id));
      return Promise.resolve(
        account === undefined ? null : { accountId: account, providerAccountId: account },
      );
    });
    state.upstreamMock.mockImplementation(({ accountId: id }) => {
      sends.push(id);
      const result =
        id === ACCOUNT_ID
          ? ([429, "usage_limit_reached"] as const)
          : id === ACCOUNT_ID_B
            ? ([403, "model_not_available"] as const)
            : ([503, "model_at_capacity"] as const);
      return Promise.resolve(
        sends.length === 4 && id === third
          ? { status: 200, body: "data: recovered\n\n" }
          : {
              status: result[0],
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ error: { code: result[1] } }),
            },
      );
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 6,
          maxAttemptsPerAccount: 1,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request({ bodyByteLength: 4 * 1024 * 1024 }))).resolves.toMatchObject({
      status: 200,
    });
    expect(sends).toEqual([ACCOUNT_ID, ACCOUNT_ID_B, third, third]);
    expect(state.selectorMock.mock.lastCall?.[0].excludeAccountIds).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID_B,
    ]);
  });

  it("detects capacity inside a live SSE prefix and retries before forwarding it", async () => {
    const state = ports();
    async function* capacityStream() {
      await Promise.resolve();
      yield `data: ${JSON.stringify({
        type: "response.metadata",
        metadata: { request_id: "must-not-be-used-for-routing" },
      })}\n\n`;
      yield `data: ${JSON.stringify({ type: "keepalive" })}\n\n`;
      yield `data: ${JSON.stringify({
        type: "response.created",
        response: { id: "resp_stream_capacity" },
      })}\n\n`;
      yield `data: ${JSON.stringify({
        type: "response.failed",
        response: {
          id: "resp_stream_capacity",
          status: "failed",
          error: { code: "model_at_capacity" },
        },
      })}\n\n`;
    }
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: capacityStream(),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a large response.created envelope pre-visible and retries its capacity failure", async () => {
    const state = ports();
    async function* largeCreatedThenCapacity() {
      await Promise.resolve();
      yield `data: ${JSON.stringify({
        type: "response.created",
        response: {
          id: "resp_large_capacity",
          // Real Codex responses can mirror a large tool catalog here. This
          // intentionally exceeds the 64 KiB diagnostic error-body limit.
          tools: [{ name: "large_tool_catalog", description: "x".repeat(128 * 1024) }],
        },
      })}\n\n`;
      yield `data: ${JSON.stringify({
        type: "response.in_progress",
        response: { id: "resp_large_capacity" },
      })}\n\n`;
      yield `data: ${JSON.stringify({
        type: "error",
        error: { message: "Temporary request failure" },
      })}\n\n`;
      yield `data: ${JSON.stringify({
        type: "response.failed",
        response: {
          id: "resp_large_capacity",
          status: "failed",
          error: { code: "server_overloaded" },
        },
      })}\n\n`;
    }
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: largeCreatedThenCapacity(),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
          maxAttemptsPerAccount: 3,
          retryIntervalMs: 5_000,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
  });

  it("retries server_is_overloaded when the provider wraps it in HTTP 400", async () => {
    const state = ports();
    const traces: RouterProtocolTraceEvent[] = [];
    state.selectorMock
      .mockReset()
      .mockResolvedValueOnce({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID })
      .mockResolvedValueOnce({ accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" });
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "server_is_overloaded" } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      protocolTrace: (event) => traces.push(event),
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: false,
          maxAttempts: 2,
          maxAttemptsPerAccount: 1,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(
      handler(
        request({
          headers: {
            accept: "text/event-stream",
            "content-type": "application/json",
            "x-codex-turn-state": "account-a-state",
          },
        }),
      ),
    ).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(state.upstreamMock.mock.calls[0]?.[0].headers).toHaveProperty(
      "x-codex-turn-state",
      "account-a-state",
    );
    expect(state.upstreamMock.mock.calls[1]?.[0].headers).not.toHaveProperty("x-codex-turn-state");
  });

  it("never restores A turn state when refreshing credentials after failover to B", async () => {
    const state = ports();
    state.credentialsMock.mockImplementation((_id, options) =>
      Promise.resolve({
        accessToken: options?.forceRefresh ? "refreshed-token-B" : ACCESS_TOKEN,
        providerAccountId: PROVIDER_ACCOUNT_ID,
      }),
    );
    state.selectorMock
      .mockReset()
      .mockResolvedValueOnce({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID })
      .mockResolvedValueOnce({ accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" });
    state.upstreamMock
      .mockResolvedValueOnce({ status: 503, headers: {}, body: "{}" })
      .mockResolvedValueOnce({ status: 401, headers: {}, body: "{}" })
      .mockResolvedValueOnce({ status: 200, headers: {}, body: "recovered" });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: false,
          maxAttempts: 2,
          maxAttemptsPerAccount: 1,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(
      handler(request({ headers: { "X-Codex-Turn-State": "state-owned-by-A" } })),
    ).resolves.toMatchObject({ status: 200 });

    expect(
      state.upstreamMock.mock.calls.map(([sent]) => ({
        account: sent.accountId,
        state: sent.headers["X-Codex-Turn-State"],
      })),
    ).toEqual([
      { account: ACCOUNT_ID, state: "state-owned-by-A" },
      { account: ACCOUNT_ID_B, state: undefined },
      { account: ACCOUNT_ID_B, state: undefined },
    ]);
  });

  it("uses the configured retry budget for a large replayable request", async () => {
    const state = ports();
    const largeBody: ReplayableJsonBody = {
      kind: "replayable-json",
      storage: "file",
      byteLength: 49 * 1024 * 1024,
      metadata: { model: "gpt-5.6-sol" },
      async *open() {
        await Promise.resolve();
        yield new Uint8Array([1]);
      },
      readText: () => Promise.resolve("{}"),
      dispose: () => Promise.resolve(),
    };
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "server_is_overloaded" } }),
      })
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "server_is_overloaded" } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
          maxAttemptsPerAccount: 3,
          recoveryTimeoutMs: 8 * 60 * 60_000,
          retryIntervalMs: 1_000,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request({ body: largeBody }))).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });

    expect(state.upstreamMock).toHaveBeenCalledTimes(3);
  });

  it("uses the configured retry budget when a large request was materialized before routing", async () => {
    const state = ports();
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "server_is_overloaded" } }),
      })
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "server_is_overloaded" } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
          maxAttemptsPerAccount: 3,
          recoveryTimeoutMs: 8 * 60 * 60_000,
          retryIntervalMs: 1_000,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(
      handler(
        request({
          body: { model: "gpt-5.6-sol", input: "materialized-large-request" },
          bodyByteLength: 49 * 1024 * 1024,
        }),
      ),
    ).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });

    expect(state.upstreamMock).toHaveBeenCalledTimes(3);
  });

  it("does not treat more than 256 transport chunks as a replay barrier", async () => {
    const state = ports();
    async function* fragmentedCapacityStream() {
      await Promise.resolve();
      const payload = [
        `data: ${JSON.stringify({
          type: "response.created",
          response: { id: "resp_fragmented_capacity", metadata: "x".repeat(2_048) },
        })}\n\n`,
        `data: ${JSON.stringify({
          type: "response.in_progress",
          response: { id: "resp_fragmented_capacity" },
        })}\n\n`,
        `data: ${JSON.stringify({
          type: "response.failed",
          response: {
            id: "resp_fragmented_capacity",
            status: "failed",
            error: { code: "model_at_capacity" },
          },
        })}\n\n`,
      ].join("");
      for (const character of payload) yield character;
    }
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: fragmentedCapacityStream(),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 3,
          maxAttemptsPerAccount: 3,
          retryIntervalMs: 5_000,
        }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
  });

  it("records a streamed response that closes before a terminal event as failed", async () => {
    const state = ports();
    const recordAccepted = vi.fn();
    state.selector = { select: state.selectorMock, recordAccepted };
    const events: RoutingEvent[] = [];
    state.upstreamMock.mockResolvedValue({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: (async function* () {
        await Promise.resolve();
        yield 'data: {"type":"response.created","response":{"id":"resp_eof"}}\n\n';
        yield 'data: {"type":"response.in_progress","response":{"id":"resp_eof"}}\n\n';
      })(),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
    });

    const response = await handler(request());
    for await (const chunk of response.body as AsyncIterable<Uint8Array | string>) void chunk;

    expect(events.at(-1)).toMatchObject({
      kind: "request-failed",
      reasonCode: "stream-closed-before-terminal",
    });
    expect(recordAccepted).not.toHaveBeenCalled();
  });

  it("fails over when pre-visible stream inspection stalls after headers", async () => {
    const state = ports();
    let cancelled = false;
    const stalledStream: AsyncIterable<Uint8Array | string> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<Uint8Array | string>>(() => undefined),
          return: () => {
            cancelled = true;
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: stalledStream,
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      previsibleInspectionTimeoutMs: 20,
      retryDelay: () => Promise.resolve(),
      retryJitter: () => 0.5,
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(cancelled).toBe(true);
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { label: "unknown-size object", byteLength: null, timeoutMs: 10_000 },
    { label: "below 4 MiB", byteLength: 4 * 1024 * 1024 - 1, timeoutMs: 10_000 },
    { label: "exactly 4 MiB", byteLength: 4 * 1024 * 1024, timeoutMs: 120_000 },
    { label: "above 4 MiB", byteLength: 8 * 1024 * 1024, timeoutMs: 120_000 },
    { label: "small explicit override", byteLength: 128, overrideMs: 25, timeoutMs: 25 },
    {
      label: "large explicit override",
      byteLength: 8 * 1024 * 1024,
      overrideMs: 25,
      timeoutMs: 25,
    },
    {
      label: "large request capped by recovery deadline",
      byteLength: 8 * 1024 * 1024,
      recoveryMs: 45_000,
      timeoutMs: 45_000,
    },
  ])("bounds pre-visible inactivity for $label", async (testCase) => {
    vi.useFakeTimers();
    try {
      const state = ports();
      const stalled = stalledFailureBody();
      const readText = vi.fn<ReplayableJsonBody["readText"]>();
      const open = vi.fn<ReplayableJsonBody["open"]>();
      const body: ResponsesProxyRequest["body"] =
        testCase.byteLength === null
          ? { model: "gpt-5.6-sol", input: "hello" }
          : {
              kind: "replayable-json",
              storage: "file",
              byteLength: testCase.byteLength,
              metadata: { model: "gpt-5.6-sol" },
              open,
              readText,
              dispose: () => Promise.resolve(),
            };
      state.upstreamMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: stalled.body,
        cancel: stalled.cancel,
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        ...(testCase.overrideMs === undefined
          ? {}
          : { previsibleInspectionTimeoutMs: testCase.overrideMs }),
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 1,
            recoveryTimeoutMs: testCase.recoveryMs ?? 300_000,
          }),
      });

      const pending = handler(request({ body }));
      await stalled.readStarted;
      await vi.advanceTimersByTimeAsync(testCase.timeoutMs - 1);
      expect(stalled.cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      await expect(pending).resolves.toMatchObject({ status: 504 });
      expect(stalled.cancel).toHaveBeenCalled();
      expect(stalled.returned).toHaveBeenCalled();
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(open).not.toHaveBeenCalled();
      expect(readText).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a healthy pre-visible stream alive while control events arrive", async () => {
    const state = ports();
    let time = Date.parse("2026-09-10T00:00:00.000Z");
    let reads = 0;
    async function* delayedVisibleStream() {
      while (reads < 14) {
        await Promise.resolve();
        reads += 1;
        time += 1_000;
        yield `data: ${JSON.stringify({ type: "keepalive" })}\n\n`;
      }
      reads += 1;
      time += 1_000;
      yield `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "ok" })}\n\n`;
    }
    state.upstreamMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: delayedVisibleStream(),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      previsibleInspectionTimeoutMs: 10_000,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 2,
          recoveryTimeoutMs: 90_000,
        }),
      now: () => new Date(time),
    });

    const response = await handler(request());
    expect(response.status).toBe(200);
    expect(reads).toBe(15);
    const chunks: string[] = [];
    for await (const chunk of response.body as AsyncIterable<Uint8Array | string>) {
      chunks.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
    }
    expect(chunks.join("")).toContain('"delta":"ok"');
    expect(state.upstreamMock).toHaveBeenCalledOnce();
  });

  it("bounds a stalled HTTP failure body by the remaining recovery deadline", async () => {
    vi.useFakeTimers();
    try {
      const state = ports();
      const stalled = stalledFailureBody();
      let time = Date.parse("2026-09-26T00:00:00.000Z");
      state.upstreamMock.mockImplementationOnce(() => {
        time += 29_975;
        return Promise.resolve({
          status: 400,
          headers: { "content-type": "application/json" },
          body: stalled.body,
          cancel: stalled.cancel,
        });
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        now: () => new Date(time),
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 1,
            recoveryTimeoutMs: 30_000,
          }),
      });

      const pending = handler(request());
      let settled = false;
      void pending.then(
        () => (settled = true),
        () => (settled = true),
      );
      await stalled.readStarted;
      await vi.advanceTimersByTimeAsync(25);

      expect(settled).toBe(true);
      const response = await pending;
      expect(response.status).toBe(400);
      expect(response.body).toContain("upstream_error");
      expect(stalled.cancel).toHaveBeenCalledOnce();
      expect(stalled.returned).toHaveBeenCalledOnce();
      expect(state.upstreamMock).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains status-based failover when a 503 failure body never completes", async () => {
    vi.useFakeTimers();
    try {
      const state = ports();
      const stalled = stalledFailureBody();
      state.upstreamMock
        .mockResolvedValueOnce({
          status: 503,
          headers: { "content-type": "application/json" },
          body: stalled.body,
          cancel: stalled.cancel,
        })
        .mockResolvedValueOnce({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: "data: recovered\n\n",
        });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 2,
            maxAttemptsPerAccount: 2,
            recoveryTimeoutMs: 90_000,
          }),
        retryDelay: () => Promise.resolve(),
      });

      const pending = handler(request());
      await stalled.readStarted;
      await vi.advanceTimersByTimeAsync(10_000);

      await expect(pending).resolves.toMatchObject({
        status: 200,
        body: "data: recovered\n\n",
      });
      expect(stalled.cancel).toHaveBeenCalledOnce();
      expect(stalled.returned).toHaveBeenCalledOnce();
      expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a stalled HTTP failure body when the downstream request aborts", async () => {
    const state = ports();
    const stalled = stalledFailureBody();
    const controller = new AbortController();
    state.upstreamMock.mockResolvedValueOnce({
      status: 400,
      headers: { "content-type": "application/json" },
      body: stalled.body,
      cancel: stalled.cancel,
    });
    const handler = createAccountAwareResponsesHandler(state);

    const pending = handler(request({ signal: controller.signal }));
    await stalled.readStarted;
    controller.abort();

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Failure-body cancellation did not settle")),
            250,
          );
        }),
      ]);
      expect(response.status).toBe(499);
      expect(stalled.cancel).toHaveBeenCalled();
      expect(stalled.returned).toHaveBeenCalled();
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  });

  it("uses the per-account budget for transient failures before selecting the next account", async () => {
    const state = ports();
    const selections: AccountId[] = [];
    state.selectorMock.mockImplementation((input) => {
      const account = input.excludeAccountIds?.includes(ACCOUNT_ID) ? ACCOUNT_ID_B : ACCOUNT_ID;
      selections.push(account);
      return Promise.resolve({ accountId: account, providerAccountId: PROVIDER_ACCOUNT_ID });
    });
    state.upstreamMock
      .mockRejectedValueOnce(new TypeError("temporary network failure"))
      .mockRejectedValueOnce(new TypeError("temporary network failure"))
      .mockRejectedValueOnce(new TypeError("temporary network failure"))
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const retryDelay = vi.fn().mockResolvedValue(undefined);
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 20,
          maxAttemptsPerAccount: 3,
          retryIntervalMs: 1_000,
        }),
      retryDelay,
      retryJitter: () => 0.5,
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: "data: recovered\n\n",
    });
    expect(selections).toEqual([ACCOUNT_ID, ACCOUNT_ID_B]);
    expect(state.upstreamMock.mock.calls.map(([input]) => input.accountId)).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID,
      ACCOUNT_ID,
      ACCOUNT_ID_B,
    ]);
    expect(state.upstreamMock).toHaveBeenCalledTimes(4);
    expect(retryDelay).toHaveBeenNthCalledWith(1, 1_000, expect.any(AbortSignal));
    expect(retryDelay).toHaveBeenNthCalledWith(2, 1_000, expect.any(AbortSignal));
    expect(retryDelay).toHaveBeenCalledTimes(2);
  });

  it("stops recovery when the shared 90 second deadline expires", async () => {
    const state = ports();
    let time = Date.parse("2026-09-10T00:00:00.000Z");
    state.upstreamMock.mockRejectedValue(new TypeError("temporary network failure"));
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 20,
          maxAttemptsPerAccount: 3,
          recoveryTimeoutMs: 90_000,
        }),
      retryDelay: () => {
        time += 90_000;
        return Promise.resolve();
      },
      retryJitter: () => 0.5,
      now: () => new Date(time),
    });

    const response = await handler(request());
    expect(response.status).toBe(504);
    expect(typeof response.body).toBe("string");
    if (typeof response.body !== "string") throw new TypeError("Expected a JSON error body");
    expect(response.body).toContain("retry_timeout");
    expect(state.upstreamMock).toHaveBeenCalledOnce();
  });

  it("does not let periodic pre-visible pings extend the shared recovery deadline", async () => {
    const state = ports();
    let time = Date.parse("2026-09-10T00:00:00.000Z");
    let reads = 0;
    async function* pingStream() {
      while (true) {
        await Promise.resolve();
        reads += 1;
        time += 1_000;
        yield `data: ${JSON.stringify({ type: "ping" })}\n\n`;
      }
    }
    state.upstreamMock.mockImplementation(() =>
      Promise.resolve({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        // Return a fresh stream for every attempt; reusing a cancelled
        // iterator would make the retry appear to succeed with an empty body.
        body: pingStream(),
      }),
    );
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 20,
          maxAttemptsPerAccount: 3,
          recoveryTimeoutMs: 90_000,
        }),
      // A valid keepalive is activity and should extend the inactivity budget,
      // while the shared recovery deadline still stops an endless stream.
      previsibleInspectionTimeoutMs: 20_000,
      retryDelay: () => Promise.resolve(),
      retryJitter: () => 0.5,
      now: () => new Date(time),
    });

    const response = await handler(request());

    expect(response.status).toBe(504);
    expect(response.body).toContain("retry_timeout");
    expect(reads).toBe(90);
    expect(state.upstreamMock).toHaveBeenCalledOnce();
  });

  it("treats SSE comment keepalives as pre-visible activity", async () => {
    const state = ports();
    let time = Date.parse("2026-09-10T00:00:00.000Z");
    let reads = 0;
    async function* keepaliveStream() {
      while (true) {
        await Promise.resolve();
        reads += 1;
        time += 1_000;
        yield ": keepalive\n\n";
      }
    }
    state.upstreamMock.mockResolvedValue({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: keepaliveStream(),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 20,
          maxAttemptsPerAccount: 3,
          recoveryTimeoutMs: 90_000,
        }),
      previsibleInspectionTimeoutMs: 20_000,
      retryDelay: () => Promise.resolve(),
      retryJitter: () => 0.5,
      now: () => new Date(time),
    });

    const response = await handler(request());

    expect(response.status).toBe(504);
    expect(response.body).toContain("retry_timeout");
    expect(reads).toBe(90);
    expect(state.upstreamMock).toHaveBeenCalledOnce();
  });

  it("stops and records cancellation during retry backoff", async () => {
    const state = ports();
    const controller = new AbortController();
    const events: RoutingEvent[] = [];
    state.upstreamMock.mockRejectedValueOnce(new TypeError("temporary network failure"));
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
      retryDelay: () => {
        controller.abort();
        return Promise.resolve();
      },
      retryJitter: () => 0.5,
    });

    await expect(handler(request({ signal: controller.signal }))).resolves.toMatchObject({
      status: 499,
    });
    expect(events.at(-1)).toMatchObject({
      kind: "request-cancelled",
      reasonCode: "request-cancelled",
    });
    expect(state.upstreamMock).toHaveBeenCalledOnce();
  });

  it("records a downstream disconnect without claiming that the user cancelled", async () => {
    const state = ports();
    const controller = new AbortController();
    const events: RoutingEvent[] = [];
    controller.abort(requestAbortReason("downstream-websocket-close"));
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
    });

    await expect(handler(request({ signal: controller.signal }))).resolves.toMatchObject({
      status: 499,
    });
    expect(events.at(-1)).toMatchObject({
      kind: "request-cancelled",
      reasonCode: "downstream-websocket-close",
    });
    expect(state.selectorMock).not.toHaveBeenCalled();
  });

  it("starts each successful request with a fresh retry budget", async () => {
    const state = ports();
    const recovered = {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: "data: recovered\n\n",
    } as const;
    state.upstreamMock
      .mockRejectedValueOnce(new TypeError("temporary network failure"))
      .mockResolvedValueOnce(recovered)
      .mockRejectedValueOnce(new TypeError("temporary network failure"))
      .mockResolvedValueOnce(recovered);
    const retryDelay = vi
      .fn<(milliseconds: number, signal: AbortSignal) => Promise<void>>()
      .mockResolvedValue(undefined);
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryDelay,
      retryJitter: () => 0.5,
    });

    await expect(
      handler(request({ requestId: "00000000-0000-4000-8000-000000000096" })),
    ).resolves.toMatchObject({
      status: 200,
    });
    await expect(
      handler(request({ requestId: "00000000-0000-4000-8000-000000000097" })),
    ).resolves.toMatchObject({
      status: 200,
    });
    expect(retryDelay.mock.calls.map(([delay]) => delay)).toEqual([5_000, 5_000]);
  });

  it("stops after the total request attempt budget", async () => {
    const state = ports();
    const traces: RouterProtocolTraceEvent[] = [];
    state.upstreamMock.mockRejectedValue(new TypeError("temporary network failure"));
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 2,
          maxAttemptsPerAccount: 3,
        }),
      retryDelay: () => Promise.resolve(),
      retryJitter: () => 0.5,
      protocolTrace: (event) => traces.push(event),
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 502 });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(traces.at(-1)).toMatchObject({
      phase: "terminal",
      attempt: 2,
      failureCode: "attempt-budget-exhausted",
    });
  });

  it("reports exhausted attempts for model capacity even with hours remaining", async () => {
    const state = ports();
    const traces: RouterProtocolTraceEvent[] = [];
    const now = new Date("2026-12-11T12:00:00Z");
    const windowMs = 8 * 60 * 60_000;
    state.upstreamMock.mockResolvedValue({
      status: 503,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: { code: "model_at_capacity" } }),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      now: () => now,
      retryPolicy: () =>
        Promise.resolve({
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxAttempts: 2,
          maxAttemptsPerAccount: 3,
          recoveryTimeoutMs: windowMs,
        }),
      retryDelay: () => Promise.resolve(),
      retryJitter: () => 0.5,
      protocolTrace: (event) => traces.push(event),
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 503 });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(traces.at(-1)).toMatchObject({
      phase: "terminal",
      attempt: 2,
      maxAttempts: 2,
      failureCode: "attempt-budget-exhausted",
      failureCategory: "capacity",
      recoveryRemainingMs: windowMs,
    });
  });

  it("finalizes the accepted request if no local recovery slot is available", async () => {
    const state = ports();
    const traces: RouterProtocolTraceEvent[] = [];
    const events: RoutingEvent[] = [];
    const resume = vi.fn(() => Promise.resolve());
    state.upstreamMock.mockResolvedValue({
      status: 503,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: { code: "model_at_capacity" } }),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
      protocolTrace: (event) => traces.push(event),
    });

    const response = await handler(request({ recoveryAdmission: { pause: () => false, resume } }));
    expect(response.status).toBe(429);
    expect(response.body).toContain("recovery_capacity");
    expect(traces.at(-1)).toMatchObject({
      phase: "terminal",
      failureCode: "recovery-capacity",
      attempt: 1,
    });
    expect(events.at(-1)).toMatchObject({
      kind: "request-failed",
      reasonCode: "recovery-capacity",
    });
    expect(state.upstreamMock).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
  });

  it.each(["model_at_capacity", "usage_limit_reached"])(
    "never replays %s after visible output",
    async (code) => {
      const state = ports();
      async function* visibleThenFailedStream() {
        await Promise.resolve();
        yield `data: ${JSON.stringify({
          type: "response.output_text.delta",
          delta: "Already visible",
        })}\n\n`;
        yield `data: ${JSON.stringify({
          type: "response.failed",
          response: {
            id: "resp_visible_capacity",
            status: "failed",
            error: { code },
          },
        })}\n\n`;
      }
      state.upstreamMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: visibleThenFailedStream(),
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        waitForQuotaReset: true,
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 6,
          }),
        retryDelay: () => Promise.resolve(),
      });

      const response = await handler(request());
      expect(response.status).toBe(200);
      const chunks: string[] = [];
      for await (const chunk of response.body as AsyncIterable<Uint8Array | string>) {
        chunks.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
      }
      expect(chunks.join("")).toContain("Already visible");
      expect(chunks.join("")).toContain(code);
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(state.selectorMock).toHaveBeenCalledOnce();
    },
  );

  it("records an unsupported account-model pair and selects a compatible alternate", async () => {
    const state = ports();
    const recordModelUnsupported = vi.fn().mockResolvedValue(undefined);
    state.selector = {
      select: state.selectorMock,
      recordModelUnsupported,
    };
    state.selectorMock.mockImplementation((input) =>
      Promise.resolve(
        input.excludeAccountIds?.includes(ACCOUNT_ID) === true
          ? { accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" }
          : { accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID },
      ),
    );
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 403,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "model_not_available" } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: alternate-ready\n\n",
      });
    const handler = createAccountAwareResponsesHandler(state);

    await expect(handler(request())).resolves.toMatchObject({ status: 200 });
    expect(recordModelUnsupported).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      model: "gpt-5.6-sol",
      providerCode: "model_not_available",
    });
    expect(state.selectorMock).toHaveBeenCalledTimes(2);
  });

  it("does not move an anchored continuation to another account", async () => {
    const state = ports();
    state.upstreamMock.mockResolvedValueOnce({ status: 429, headers: {}, body: "limited" });
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: () => Promise.resolve(ACCOUNT_ID),
      recordOwner: () => Promise.resolve(),
    };
    const handler = createAccountAwareResponsesHandler({ ...state, responseAnchors });

    await expect(
      handler(
        request({
          body: {
            model: "gpt-5.6-sol",
            input: "continue",
            previous_response_id: "resp_owned_by_primary",
          },
        }),
      ),
    ).resolves.toMatchObject({ status: 429 });
    expect(state.selectorMock).toHaveBeenCalledOnce();
    expect(state.upstreamMock).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "distinguishes quota fallback from an account-bound refusal (anchored: %s)",
    async (anchored) => {
      const state = ports();
      const traces: RouterProtocolTraceEvent[] = [];
      state.selectorMock.mockImplementation((input) =>
        Promise.resolve(
          input.excludeAccountIds?.includes(ACCOUNT_ID) === true
            ? { accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" }
            : { accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID },
        ),
      );
      state.upstreamMock
        .mockResolvedValueOnce({
          status: 429,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ error: { code: "usage_limit_reached" } }),
        })
        .mockResolvedValueOnce({ status: 200, headers: {}, body: "alternate-ready" });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        responseAnchors: {
          resolveOwner: () => Promise.resolve(ACCOUNT_ID),
          recordOwner: () => Promise.resolve(),
        },
        protocolTrace: (event) => traces.push(event),
      });

      await expect(
        handler(
          request({
            body: {
              model: "gpt-5.6-sol",
              input: "continue",
              ...(anchored ? { previous_response_id: "resp_owned_by_primary" } : {}),
            },
          }),
        ),
      ).resolves.toMatchObject({ status: anchored ? 429 : 200 });
      expect(state.upstreamMock).toHaveBeenCalledTimes(anchored ? 1 : 2);
      if (anchored) {
        expect(traces.at(-1)).toMatchObject({
          phase: "terminal",
          failureCode: "continuation-account-quota",
          upstreamStatus: 429,
        });
      } else {
        expect(traces).toContainEqual(
          expect.objectContaining({ phase: "fallback", failureCode: "quota-exhausted" }),
        );
        expect(traces.at(-1)).toMatchObject({ phase: "terminal", upstreamStatus: 200 });
        expect(traces.at(-1)?.failureCode).toBeUndefined();
      }
    },
  );

  it("excludes an unauthorized account after refresh and selects an alternate", async () => {
    const state = ports();
    state.selectorMock.mockImplementation((input) =>
      Promise.resolve(
        input.excludeAccountIds?.includes(ACCOUNT_ID) === true
          ? { accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" }
          : { accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID },
      ),
    );
    state.credentialsMock.mockImplementation((selectedAccountId) =>
      Promise.resolve({
        accessToken: selectedAccountId === ACCOUNT_ID ? ACCESS_TOKEN : "alternate-access",
        providerAccountId:
          selectedAccountId === ACCOUNT_ID ? PROVIDER_ACCOUNT_ID : "provider-account-2",
      }),
    );
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 401,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "invalid_token" } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const handler = createAccountAwareResponsesHandler(state);

    await expect(handler(request())).resolves.toMatchObject({ status: 200 });
    expect(state.selectorMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ excludeAccountIds: [ACCOUNT_ID] }),
    );
    expect(state.upstreamMock.mock.calls.map(([input]) => input.accountId)).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID_B,
    ]);
  });

  it.each([
    [400, "Unsupported parameter: input"],
    [400, "prefix Unsupported parameter: previous_response_id"],
    [400, "Unsupported parameter: previous_response_id; private suffix"],
    [500, "Unsupported parameter: previous_response_id"],
  ])(
    "does not authorize anchor recovery for an unrelated response (%s, %s)",
    async (status, detail) => {
      const state = ports();
      const body = JSON.stringify({ detail });
      state.upstreamMock.mockResolvedValue({ status, body });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        responseAnchors: {
          resolveOwner: () => Promise.resolve(ACCOUNT_ID),
          recordOwner: () => Promise.resolve(),
        },
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: false,
            retryCapacityErrors: false,
            maxAttempts: 1,
          }),
      });
      const result = await handler(
        request({
          transport: "websocket-http",
          body: { model: "gpt-test", input: "continue", previous_response_id: "resp_owned" },
        }),
      );
      expect(result.status).toBe(status);
      expect(result.body).not.toContain('"code":"previous_response_not_found"');
      expect(state.upstreamMock).toHaveBeenCalledOnce();
    },
  );

  it("does not reinterpret an unsupported-anchor message after visible SSE output", async () => {
    const state = ports();
    const events: RoutingEvent[] = [];
    const payload =
      'data: {"type":"response.output_text.delta","delta":"visible"}\n\ndata: {"type":"error","detail":"Unsupported parameter: previous_response_id"}\n\n';
    state.upstreamMock.mockResolvedValue({
      status: 200,
      body: (async function* () {
        await Promise.resolve();
        yield payload;
      })(),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
    });
    const result = await handler(request({ transport: "websocket-http" }));
    for await (const chunk of result.body as AsyncIterable<Uint8Array | string>) void chunk;
    expect(state.upstreamMock).toHaveBeenCalledOnce();
    expect(events.filter(({ kind }) => kind === "upstream-started")).toHaveLength(1);
    expect(events.at(-1)?.kind).toBe("request-failed");
  });

  it("recovers an unsupported router-injected anchor once with known full input on the same account", async () => {
    const state = ports();
    const full = [
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "next" },
    ];
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 400,
        body: '{"detail":"Unsupported parameter: previous_response_id"}',
      })
      .mockResolvedValueOnce({ status: 200, body: "recovered" });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseAnchors: {
        resolveOwner: () => Promise.resolve(ACCOUNT_ID),
        recordOwner: () => Promise.resolve(),
      },
      freshReplayContinuity: {
        prepare: () => ({
          responseId: "resp_cached",
          accountId: ACCOUNT_ID,
          anchoredBody: {
            model: "gpt-test",
            input: full.slice(2),
            previous_response_id: "resp_cached",
          },
          freshBody: { model: "gpt-test", input: full },
        }),
        record: () => true,
        forget: () => true,
      },
    });
    await expect(
      handler(request({ body: { model: "gpt-test", input: full } })),
    ).resolves.toMatchObject({ status: 200 });
    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(state.selectorMock).toHaveBeenCalledOnce();
    expect(state.upstreamMock.mock.calls[1]?.[0]).toMatchObject({
      accountId: ACCOUNT_ID,
      body: { input: full },
    });
    expect(state.upstreamMock.mock.calls[1]?.[0].body).not.toHaveProperty("previous_response_id");
  });

  it("replays a complete client transcript once on the same owner when its anchor is stale", async () => {
    const state = ports();
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          error: {
            code: "previous_response_not_found",
            param: "previous_response_id",
          },
        }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: () => Promise.resolve(ACCOUNT_ID),
      recordOwner: () => Promise.resolve(),
    };
    const handler = createAccountAwareResponsesHandler({ ...state, responseAnchors });
    const completeInput = [
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "continue" },
    ];

    await expect(
      handler(
        request({
          body: {
            model: "gpt-5.6-sol",
            input: completeInput,
            previous_response_id: "resp_stale",
          },
        }),
      ),
    ).resolves.toMatchObject({ status: 200 });

    expect(state.selectorMock).toHaveBeenCalledOnce();
    expect(state.upstreamMock.mock.calls.map(([input]) => input.accountId)).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID,
    ]);
    expect(state.upstreamMock.mock.calls[0]?.[0].body).toMatchObject({
      previous_response_id: "resp_stale",
    });
    expect(state.upstreamMock.mock.calls[1]?.[0].body).toEqual({
      model: "gpt-5.6-sol",
      input: completeInput,
    });
  });

  it("recognizes the current invalid-request stale-anchor envelope without retaining its message", async () => {
    const state = ports();
    const staleMessage = "Previous response with id 'resp_private_anchor' not found.";
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          error: {
            type: "invalid_request_error",
            code: "invalid_request_error",
            param: "previous_response_id",
            message: staleMessage,
          },
        }),
      })
      .mockResolvedValueOnce({ status: 200, headers: {}, body: "recovered" });
    const traces: RouterProtocolTraceEvent[] = [];
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseAnchors: {
        resolveOwner: () => Promise.resolve(ACCOUNT_ID),
        recordOwner: () => Promise.resolve(),
      },
      protocolTrace: (event) => traces.push(event),
      events: { append: (event) => void events.push(event) },
    });
    const body = {
      model: "gpt-5.6-sol",
      input: [
        { role: "user", content: "first" },
        { role: "assistant", content: "answer" },
        { role: "user", content: "continue" },
      ],
      previous_response_id: "resp_private_anchor",
    };

    await expect(handler(request({ body }))).resolves.toMatchObject({ status: 200 });

    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(state.upstreamMock.mock.calls[1]?.[0].body).not.toHaveProperty("previous_response_id");
    expect(traces[0]?.requestKind).toBe("compact-anchored-continuation");
    expect(events.find(({ kind }) => kind === "request-accepted")?.operationKind).toBe(
      "service-compact",
    );
    expect(JSON.stringify({ traces, events })).not.toContain(staleMessage);
    expect(JSON.stringify({ traces, events })).not.toContain("resp_private_anchor");
  });

  it.each([
    ["root detail", { detail: "Invalid `previous_response_id`." }],
    ["nested response detail", { response: { detail: "Invalid `previous_response_id`." } }],
  ])("fresh-replays a stale anchor reported as %s", async (_label, failureBody) => {
    const state = ports();
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(failureBody),
      })
      .mockResolvedValueOnce({ status: 200, headers: {}, body: "recovered" });
    const traces: RouterProtocolTraceEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseAnchors: {
        resolveOwner: () => Promise.resolve(ACCOUNT_ID),
        recordOwner: () => Promise.resolve(),
      },
      protocolTrace: (event) => traces.push(event),
    });
    const completeInput = [
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "continue" },
    ];

    await expect(
      handler(
        request({
          body: {
            model: "gpt-5.6-sol",
            input: completeInput,
            previous_response_id: "resp_detail_stale",
          },
        }),
      ),
    ).resolves.toMatchObject({ status: 200 });

    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(state.upstreamMock.mock.calls[1]?.[0].body).toEqual({
      model: "gpt-5.6-sol",
      input: completeInput,
    });
    expect(traces).toContainEqual(
      expect.objectContaining({
        phase: "replay",
        failureCode: "safe-fresh-replay",
      }),
    );
    expect(JSON.stringify(traces)).not.toContain("resp_detail_stale");
  });

  it("delegates a second stale-anchor failure to Codex after exactly one fresh replay", async () => {
    const state = ports();
    state.upstreamMock.mockResolvedValue({
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ detail: "Invalid `previous_response_id`." }),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseAnchors: {
        resolveOwner: () => Promise.resolve(ACCOUNT_ID),
        recordOwner: () => Promise.resolve(),
      },
    });

    const response = await handler(
      request({
        body: {
          model: "gpt-5.6-sol",
          input: [
            { role: "user", content: "first" },
            { role: "assistant", content: "answer" },
            { role: "user", content: "continue" },
          ],
          previous_response_id: "resp_repeated_stale",
        },
      }),
    );

    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(response).toMatchObject({ status: 400 });
    expect(typeof response.body).toBe("string");
    if (typeof response.body !== "string") throw new Error("Expected a JSON error response");
    expect(JSON.parse(response.body)).toEqual({
      error: {
        code: "previous_response_not_found",
        param: "previous_response_id",
        message: "Request could not be completed",
      },
    });
    expect(response.body).not.toContain("resp_repeated_stale");
  });

  it.each([
    ["wrong parameter", "model", "Previous response with id 'resp_stale' not found."],
    ["unrelated message", "previous_response_id", "Input was not found."],
    ["embedded phrase", "previous_response_id", "Error: previous response not found; retry."],
    ["oversized message", "previous_response_id", "Previous response not found.".repeat(300)],
  ])("does not replay invalid-request 400 with %s", async (_label, param, message) => {
    const state = ports();
    state.upstreamMock.mockResolvedValueOnce({
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: { type: "invalid_request_error", code: "invalid_request_error", param, message },
      }),
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseAnchors: {
        resolveOwner: () => Promise.resolve(ACCOUNT_ID),
        recordOwner: () => Promise.resolve(),
      },
    });

    await expect(
      handler(
        request({
          body: {
            model: "gpt-5.6-sol",
            input: [
              { role: "user", content: "first" },
              { role: "assistant", content: "answer" },
              { role: "user", content: "continue" },
            ],
            previous_response_id: "resp_stale",
          },
        }),
      ),
    ).resolves.toMatchObject({ status: 400 });
    expect(state.upstreamMock).toHaveBeenCalledOnce();
  });

  it("extracts only safe failure metadata from a bounded SSE error envelope", async () => {
    const state = ports();
    const secretMessage = "private compact payload details";
    state.upstreamMock.mockResolvedValueOnce({
      status: 400,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
      body: `event: error\ndata: ${JSON.stringify({
        type: "error",
        error: {
          code: "compact_request_invalid",
          message: secretMessage,
        },
      })}\n\n`,
    });
    const traces: RouterProtocolTraceEvent[] = [];
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
      protocolTrace: (event) => traces.push(event),
      responseAnchors: {
        resolveOwner: () => Promise.resolve(ACCOUNT_ID),
        recordOwner: () => Promise.resolve(),
      },
    });

    await expect(
      handler(
        request({
          body: {
            model: "gpt-5.6-sol",
            input: "continue",
            previous_response_id: "resp_owned",
          },
        }),
      ),
    ).resolves.toMatchObject({ status: 400 });

    expect(traces).toContainEqual(
      expect.objectContaining({
        eventType: "failure:sse-error",
        upstreamErrorCode: "compact_request_invalid",
        upstreamFailureShape: "root-error-object.type-string:error-code-string.message-string",
        upstreamStatus: 400,
      }),
    );
    expect(events.at(-1)?.reasonCode).toBe("upstream-400-compact_request_invalid");
    expect(JSON.stringify({ events, traces })).not.toContain(secretMessage);
    expect(JSON.stringify({ events, traces })).not.toContain("resp_owned");
  });

  it("preserves an anchored 402 without stale recovery, refresh or owner failover", async () => {
    const state = ports();
    state.selectorMock.mockResolvedValueOnce({
      accountId: ACCOUNT_ID,
      providerAccountId: PROVIDER_ACCOUNT_ID,
    });
    state.selectorMock.mockResolvedValue({
      accountId: ACCOUNT_ID_B,
      providerAccountId: "provider-account-2",
    });
    const recordAccepted = vi.fn();
    const recordFailure = vi.fn();
    const recordQuotaFailure = vi.fn();
    const recordModelUnsupported = vi.fn();
    const resolveOwner = vi.fn().mockResolvedValue(ACCOUNT_ID);
    const recordOwner = vi.fn().mockResolvedValue(undefined);
    const traces: RouterProtocolTraceEvent[] = [];
    const events: RoutingEvent[] = [];
    const privateMessage = "private deactivated workspace details";
    const body = JSON.stringify({
      error: { code: "deactivated_workspace", message: privateMessage },
    });
    const cancel = vi.fn();
    const failureBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
      cancel,
    });
    state.upstreamMock.mockResolvedValue({
      status: 402,
      headers: { "content-type": "application/json" },
      body: failureBody,
      cancel,
    });
    const retryDelay = vi.fn().mockResolvedValue(undefined);
    const handler = createAccountAwareResponsesHandler({
      ...state,
      selector: {
        select: state.selectorMock,
        recordAccepted,
        recordFailure,
        recordQuotaFailure,
        recordModelUnsupported,
      },
      responseAnchors: { resolveOwner, recordOwner },
      events: { append: (event) => void events.push(event) },
      protocolTrace: (event) => traces.push(event),
      retryPolicy: () =>
        Promise.resolve({
          maxAttempts: 10,
          retryTransientErrors: true,
          retryCapacityErrors: true,
        }),
      retryDelay,
    });
    const requestBody = {
      model: "gpt-5.6-sol",
      input: [
        { role: "user", content: "private compact input" },
        { role: "assistant", content: "prior answer" },
        { role: "user", content: "continue" },
      ],
      previous_response_id: "resp_private_owner",
    };

    const response = await handler(request({ body: requestBody }));

    expect(response).toMatchObject({ status: 402, body });
    expect(resolveOwner).toHaveBeenCalledExactlyOnceWith("resp_private_owner");
    expect(state.selectorMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ requiredAccountId: ACCOUNT_ID }),
    );
    expect(state.credentialsMock).toHaveBeenCalledOnce();
    expect(state.credentialsMock.mock.calls[0]?.[0]).toBe(ACCOUNT_ID);
    expect(state.credentialsMock.mock.calls[0]?.[1]?.forceRefresh).not.toBe(true);
    expect(state.upstreamMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ accountId: ACCOUNT_ID, body: requestBody }),
    );
    for (const callback of [
      recordAccepted,
      recordFailure,
      recordQuotaFailure,
      recordModelUnsupported,
      recordOwner,
      retryDelay,
      cancel,
    ]) {
      expect(callback).not.toHaveBeenCalled();
    }
    expect(failureBody.locked).toBe(false);
    expect(traces).toContainEqual(
      expect.objectContaining({
        phase: "upstream-response",
        requestKind: "compact-anchored-continuation",
        upstreamStatus: 402,
        upstreamErrorCode: "deactivated_workspace",
      }),
    );
    expect(events.at(-1)).toMatchObject({
      kind: "request-failed",
      accountId: ACCOUNT_ID,
      reasonCode: "upstream-402-deactivated_workspace",
    });
    const diagnostics = JSON.stringify({ events, traces });
    for (const secret of [
      privateMessage,
      "private compact input",
      "resp_private_owner",
      ACCESS_TOKEN,
      PROVIDER_ACCOUNT_ID,
    ]) {
      expect(diagnostics).not.toContain(secret);
    }
    expect(JSON.stringify(traces)).not.toContain(ACCOUNT_ID);
    expect(JSON.stringify(traces)).not.toContain(ACCOUNT_ID_B);
  });

  it("keeps pool diagnostics typed without exposing account identifiers", async () => {
    const state = ports();
    state.selector = {
      select: vi.fn().mockResolvedValue(null),
      takeUnavailableReason: () => "pool-exhausted.quota-exhausted-2",
    };
    const traces: RouterProtocolTraceEvent[] = [];
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
      protocolTrace: (event) => traces.push(event),
    });

    const response = await handler(request());

    expect(response.headers?.["retry-after"]).toBe("1");
    expect(traces.at(-1)?.failureCode).toBe(
      "no-account-available:pool-exhausted.quota-exhausted-2",
    );
    expect(events.at(-1)?.reasonCode).toBe("no-account-available:pool-exhausted.quota-exhausted-2");
    expect(JSON.stringify({ events, traces })).not.toContain(ACCOUNT_ID);
  });

  it("paces repeated empty-pool checks and clears the delay after recovery", async () => {
    const state = ports();
    state.selectorMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID });
    const retryDelay = vi.fn().mockResolvedValue(undefined);
    const handler = createAccountAwareResponsesHandler({
      ...state,
      now: () => new Date("2026-07-22T12:00:00.000Z"),
      retryDelay,
    });

    await handler(request());
    await handler(request());
    await handler(request());
    await handler(request());

    expect(retryDelay).toHaveBeenNthCalledWith(1, 500, expect.any(AbortSignal));
    expect(retryDelay).toHaveBeenNthCalledWith(2, 1_000, expect.any(AbortSignal));
    expect(retryDelay).toHaveBeenCalledTimes(2);
  });

  it("classifies an SSE error without inventing an upstream code", async () => {
    const state = ports();
    state.upstreamMock.mockResolvedValueOnce({
      status: 400,
      headers: { "content-type": "text/event-stream" },
      body: 'event: error\ndata: {"type":"error","error":{"message":"private"}}\n\n',
    });
    const traces: RouterProtocolTraceEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      protocolTrace: (event) => traces.push(event),
    });

    await handler(request());

    expect(traces).toContainEqual(
      expect.objectContaining({
        eventType: "failure:sse-error-no-code",
        upstreamStatus: 400,
      }),
    );
    expect(
      traces.find(
        ({ eventType, upstreamStatus }) =>
          eventType === "failure:sse-error-no-code" && upstreamStatus === 400,
      )?.upstreamErrorCode,
    ).toBeUndefined();
    expect(JSON.stringify(traces)).not.toContain("private");
  });

  it.each(["response.metadata", "keepalive", "ping"])(
    "does not treat %s control metadata as an error or suppress account acceptance",
    async (type) => {
      const state = ports();
      const recordAccepted = vi.fn();
      state.selector = { select: state.selectorMock, recordAccepted };
      const traces: RouterProtocolTraceEvent[] = [];
      const events: RoutingEvent[] = [];
      const body = [
        `data: ${JSON.stringify({ type, metadata: { code: "server_error" } })}\n\n`,
        'data: {"type":"response.completed","response":{"id":"resp_control"}}\n\n',
      ].join("");
      state.upstreamMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body,
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        protocolTrace: (event) => traces.push(event),
        events: { append: (event) => void events.push(event) },
        retryDelay: () => Promise.resolve(),
      });

      await expect(handler(request())).resolves.toMatchObject({ status: 200, body });

      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(recordAccepted).toHaveBeenCalledOnce();
      expect(events.at(-1)).toMatchObject({ kind: "request-completed", reasonCode: "success" });
      expect(traces.some((event) => event.eventType?.startsWith("failure:sse-error"))).toBe(false);
    },
  );

  it("reports the actual untyped error after control events without exposing its contents", async () => {
    const state = ports();
    const recordAccepted = vi.fn();
    state.selector = { select: state.selectorMock, recordAccepted };
    const traces: RouterProtocolTraceEvent[] = [];
    const body =
      'data: {"type":"response.metadata","metadata":{"private":"control secret"}}\n\n' +
      'data: {"type":"error","error":{"message":"failure secret"}}\n\n';
    state.upstreamMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body,
    });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      protocolTrace: (event) => traces.push(event),
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 200, body });

    expect(state.upstreamMock).toHaveBeenCalledOnce();
    expect(recordAccepted).not.toHaveBeenCalled();
    expect(traces).toContainEqual(
      expect.objectContaining({
        eventType: "failure:sse-error-no-code",
        upstreamFailureShape: "root-error-object.type-string:error-message-string",
      }),
    );
    const error = traces.find((event) => event.eventType === "failure:sse-error-no-code");
    expect(error?.upstreamErrorCode).toBeUndefined();
    expect(JSON.stringify(traces)).not.toContain("control secret");
    expect(JSON.stringify(traces)).not.toContain("failure secret");
  });

  it.each([200, 400])(
    "preserves the code and shape of a typed SSE failure after control and untyped errors (HTTP %s)",
    async (status) => {
      const state = ports();
      const traces: RouterProtocolTraceEvent[] = [];
      state.upstreamMock.mockResolvedValueOnce({
        status,
        headers: { "content-type": "text/event-stream" },
        body:
          'data: {"type":"response.metadata","metadata":{},"error":{"code":"server_error"}}\n\n' +
          'data: {"type":"error","error":{"message":"private generic error"}}\n\n' +
          'data: {"type":"response.failed","response":{"error":{"code":"invalid_request_error","message":"private precise error"}}}\n\n',
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        protocolTrace: (event) => traces.push(event),
      });

      await expect(handler(request())).resolves.toMatchObject({ status });

      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(traces).toContainEqual(
        expect.objectContaining({
          eventType: "failure:sse-error",
          upstreamErrorCode: "invalid_request_error",
          upstreamFailureShape:
            "root-response-object.type-string:response-error-object:response-error-code-string.message-string",
        }),
      );
      expect(JSON.stringify(traces)).not.toContain("private generic error");
      expect(JSON.stringify(traces)).not.toContain("private precise error");
    },
  );

  it("uses existing bounded recovery for a known transient error after control events", async () => {
    const state = ports();
    const recordAccepted = vi.fn();
    state.selector = { select: state.selectorMock, recordAccepted };
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body:
          'data: {"type":"response.metadata","metadata":{}}\n\n' +
          'data: {"type":"error","error":{"code":"server_error"}}\n\n',
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: 'data: {"type":"response.completed"}\n\n',
      });
    const handler = createAccountAwareResponsesHandler({
      ...state,
      retryPolicy: () =>
        Promise.resolve({ retryTransientErrors: true, retryCapacityErrors: true, maxAttempts: 2 }),
      retryDelay: () => Promise.resolve(),
    });

    await expect(handler(request())).resolves.toMatchObject({
      status: 200,
      body: 'data: {"type":"response.completed"}\n\n',
    });

    expect(state.upstreamMock).toHaveBeenCalledTimes(2);
    expect(recordAccepted).toHaveBeenCalledOnce();
  });

  it.each(["materialized", "async-iterable", "readable-stream"] as const)(
    "does not mark an account accepted when HTTP 200 contains an SSE error (%s)",
    async (bodyKind) => {
      const state = ports();
      const recordAccepted = vi.fn();
      const events: RoutingEvent[] = [];
      const traces: RouterProtocolTraceEvent[] = [];
      state.selector = { select: state.selectorMock, recordAccepted };
      const errorBody = 'event: error\ndata: {"type":"error","metadata":{}}\n\n';
      const body =
        bodyKind === "materialized"
          ? errorBody
          : bodyKind === "async-iterable"
            ? (async function* () {
                await Promise.resolve();
                yield errorBody;
              })()
            : new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode(errorBody));
                  controller.close();
                },
              });
      state.upstreamMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body,
      });
      const handler = createAccountAwareResponsesHandler({
        ...state,
        events: { append: (event) => void events.push(event) },
        protocolTrace: (event) => traces.push(event),
      });

      const response = await handler(request());

      expect(response).toMatchObject({ status: 200, body: errorBody });
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(recordAccepted).not.toHaveBeenCalled();
      expect(events.at(-1)).toMatchObject({
        kind: "request-failed",
        reasonCode: "stream-failed",
      });
      expect(traces).toContainEqual(
        expect.objectContaining({
          phase: "upstream-response",
          upstreamStatus: 200,
          eventType: "failure:sse-error-no-code",
        }),
      );
    },
  );

  it("preserves acceptance timing and ownership while a healthy response is streaming", async () => {
    const state = ports();
    const recordAccepted = vi.fn();
    const recordOwner = vi.fn().mockResolvedValue(undefined);
    state.selector = { select: state.selectorMock, recordAccepted };
    const chunks = [
      'data: {"type":"response.created","response":{"id":"resp_stream"}}\n\n',
      'data: {"type":"response.output_text.delta","delta":"hello"}\n\n',
      'data: {"type":"response.completed","response":{"id":"resp_stream"}}\n\n',
    ];
    state.upstreamMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: (async function* () {
        await Promise.resolve();
        yield* chunks;
      })(),
    });
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: { append: (event) => void events.push(event) },
      responseAnchors: { resolveOwner: () => Promise.resolve(null), recordOwner },
    });

    const response = await handler(request({ sessionKey: "session-stream" }));

    expect(recordAccepted).toHaveBeenCalledExactlyOnceWith({
      requestId: REQUEST_ID,
      accountId: ACCOUNT_ID,
      sessionKey: "session-stream",
      responseStatus: 200,
    });
    expect(events.at(-1)?.kind).not.toBe("request-completed");
    const output: (Uint8Array | string)[] = [];
    for await (const chunk of response.body as AsyncIterable<Uint8Array | string>) {
      output.push(chunk);
    }
    expect(output.join("")).toBe(chunks.join(""));
    expect(recordAccepted).toHaveBeenCalledOnce();
    expect(recordOwner).toHaveBeenCalledWith({
      responseId: "resp_stream",
      accountId: ACCOUNT_ID,
      sessionKey: "session-stream",
    });
    expect(events.at(-1)).toMatchObject({ kind: "request-completed", reasonCode: "success" });
  });

  it.each([
    [
      "streamed text",
      'data: {"type":"response.output_text.delta","delta":"private output"}\n\n',
      false,
    ],
    [
      "materialized text",
      'data: {"type":"response.output_text.delta","delta":"private output"}\n\n',
      true,
    ],
    [
      "streamed tool",
      'data: {"type":"response.output_item.added","item":{"type":"function_call","name":"private_tool"}}\n\n',
      false,
    ],
    [
      "materialized tool",
      'data: {"type":"response.output_item.added","item":{"type":"function_call","name":"private_tool"}}\n\n',
      true,
    ],
  ])(
    "records a safe late SSE error without replaying %s",
    async (_label, barrier, materialized) => {
      const state = ports();
      const chunks = [
        'data: {"type":"response.metadata","metadata":{}}\n\n',
        'data: {"type":"response.created","response":{"id":"resp_private"}}\n\n',
        barrier,
        'data: {"type":"error","error":{"code":"server_error","message":"private failure"}}\n\n',
      ];
      state.upstreamMock.mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: materialized
          ? chunks.join("")
          : (async function* () {
              await Promise.resolve();
              yield* chunks;
            })(),
      });
      const traces: RouterProtocolTraceEvent[] = [];
      const events: RoutingEvent[] = [];
      const handler = createAccountAwareResponsesHandler({
        ...state,
        protocolTrace: (event) => traces.push(event),
        events: { append: (event) => void events.push(event) },
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 2,
          }),
        retryDelay: () => Promise.resolve(),
      });

      const response = await handler(request());
      const output: (Uint8Array | string)[] = [];
      if (typeof response.body === "string") output.push(response.body);
      else
        for await (const chunk of response.body as AsyncIterable<Uint8Array | string>) {
          output.push(chunk);
        }

      expect(output.join("")).toBe(chunks.join(""));
      expect(state.upstreamMock).toHaveBeenCalledOnce();
      expect(events.at(-1)).toMatchObject({ kind: "request-failed", reasonCode: "stream-failed" });
      expect(traces).toContainEqual(
        expect.objectContaining({
          phase: "upstream-event",
          attempt: 1,
          upstreamStatus: 200,
          eventType: "failure:sse-error",
          upstreamErrorCode: "server_error",
        }),
      );
      expect(
        traces.filter((event) => event.eventType?.startsWith("failure:sse-error")),
      ).toHaveLength(1);
      for (const secret of [
        "private output",
        "private_tool",
        "private failure",
        "resp_private",
        ACCESS_TOKEN,
      ]) {
        expect(JSON.stringify(traces)).not.toContain(secret);
      }
    },
  );

  it.each([
    [{ model: "gpt-5.6-sol", input: "hello" }, "ordinary-generation"],
    [{ model: "gpt-5.6-sol", input: "hello", background: true }, "background-generation"],
    [
      {
        model: "gpt-5.6-sol",
        input: "continue",
        background: true,
        previous_response_id: "resp_owned",
      },
      "anchored-background-continuation",
    ],
  ])("classifies a content-free request shape as %s", async (body, expectedKind) => {
    const state = ports();
    const traces: RouterProtocolTraceEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseAnchors: {
        resolveOwner: () => Promise.resolve(ACCOUNT_ID),
        recordOwner: () => Promise.resolve(),
      },
      protocolTrace: (event) => traces.push(event),
    });

    await handler(request({ body }));

    expect(traces[0]?.requestKind).toBe(expectedKind);
  });

  it("fails closed for a stale client anchor when only an orphan tool output is available", async () => {
    const state = ports();
    state.upstreamMock.mockResolvedValueOnce({
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: {
          code: "codex_previous_response_stale",
          parameter: "previous_response_id",
        },
      }),
    });
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: () => Promise.resolve(ACCOUNT_ID),
      recordOwner: () => Promise.resolve(),
    };
    const handler = createAccountAwareResponsesHandler({ ...state, responseAnchors });

    await expect(
      handler(
        request({
          body: {
            model: "gpt-5.6-sol",
            input: [{ type: "function_call_output", call_id: "call_1", output: "done" }],
            previous_response_id: "resp_stale",
          },
        }),
      ),
    ).resolves.toMatchObject({ status: 400 });
    expect(state.selectorMock).toHaveBeenCalledOnce();
    expect(state.upstreamMock).toHaveBeenCalledOnce();
  });

  it("injects verified continuity and fresh-replays it on an alternate account", async () => {
    const state = ports();
    const owners = new Map<string, AccountId>();
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: (responseId) => Promise.resolve(owners.get(responseId) ?? null),
      recordOwner: ({ responseId, accountId: selectedAccountId }) => {
        owners.set(responseId, selectedAccountId);
        return Promise.resolve();
      },
    };
    state.selectorMock.mockImplementation((input) =>
      Promise.resolve(
        input.excludeAccountIds?.includes(ACCOUNT_ID) === true
          ? { accountId: ACCOUNT_ID_B, providerAccountId: "provider-account-2" }
          : { accountId: ACCOUNT_ID, providerAccountId: PROVIDER_ACCOUNT_ID },
      ),
    );
    state.credentialsMock.mockImplementation((selectedAccountId) =>
      Promise.resolve({
        accessToken: ACCESS_TOKEN,
        providerAccountId:
          selectedAccountId === ACCOUNT_ID ? PROVIDER_ACCOUNT_ID : "provider-account-2",
      }),
    );
    const initialInput = [{ role: "user", content: "first" }];
    const completedOutput = [{ role: "assistant", content: "answer" }];
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: (async function* () {
          await Promise.resolve();
          yield 'data: {"type":"response.created","response":{"id":"resp_continuity"}}\n\n';
          yield `data: ${JSON.stringify({
            type: "response.completed",
            response: { id: "resp_continuity", output: completedOutput },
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
        headers: { "content-type": "text/event-stream" },
        body: "data: recovered\n\n",
      });
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseAnchors,
      events: { append: (event) => void events.push(event) },
    });

    const first = await handler(
      request({
        sessionKey: "session-continuity",
        body: { model: "gpt-5.6-sol", input: initialInput },
      }),
    );
    for await (const chunk of first.body as AsyncIterable<Uint8Array | string>) void chunk;

    const fullFollowUp = [...initialInput, ...completedOutput, { role: "user", content: "next" }];
    await expect(
      handler(
        request({
          sessionKey: "session-continuity",
          body: { model: "gpt-5.6-sol", input: fullFollowUp },
        }),
      ),
    ).resolves.toMatchObject({ status: 200 });

    expect(state.upstreamMock.mock.calls[1]?.[0]).toMatchObject({
      accountId: ACCOUNT_ID,
      body: {
        model: "gpt-5.6-sol",
        input: [{ role: "user", content: "next" }],
        previous_response_id: "resp_continuity",
      },
    });
    expect(state.upstreamMock.mock.calls[2]?.[0]).toMatchObject({
      accountId: ACCOUNT_ID_B,
      body: { model: "gpt-5.6-sol", input: fullFollowUp },
    });
    expect(state.upstreamMock.mock.calls[2]?.[0].body).not.toHaveProperty("previous_response_id");
    expect(
      events
        .filter(({ kind }) => kind === "account-selected")
        .slice(-2)
        .map(({ reasonCode }) => reasonCode),
    ).toEqual(["continuity-anchor-injected", "pre-visible-failover"]);
  });

  it("records ownership and continuity from a non-streamed response object", async () => {
    const state = ports();
    const owners = new Map<string, AccountId>();
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: (responseId) => Promise.resolve(owners.get(responseId) ?? null),
      recordOwner: ({ responseId, accountId: selectedAccountId }) => {
        owners.set(responseId, selectedAccountId);
        return Promise.resolve();
      },
    };
    const initialInput = [{ role: "user", content: "first" }];
    const completedOutput = [{ role: "assistant", content: "answer" }];
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          object: "response",
          id: "resp_json",
          status: "completed",
          output: completedOutput,
        }),
      })
      .mockResolvedValueOnce({ status: 200, headers: {}, body: "continued" });
    const handler = createAccountAwareResponsesHandler({ ...state, responseAnchors });

    await handler(
      request({
        sessionKey: "session-json",
        body: { model: "gpt-5.6-sol", input: initialInput },
      }),
    );
    await handler(
      request({
        sessionKey: "session-json",
        body: {
          model: "gpt-5.6-sol",
          input: [...initialInput, ...completedOutput, { role: "user", content: "continue" }],
        },
      }),
    );

    expect(owners.get("resp_json")).toBe(ACCOUNT_ID);
    expect(state.upstreamMock.mock.calls[1]?.[0].body).toEqual({
      model: "gpt-5.6-sol",
      input: [{ role: "user", content: "continue" }],
      previous_response_id: "resp_json",
    });
  });

  it("does not establish fresh-replay continuity for account-scoped files", async () => {
    const state = ports();
    const owners = new Map<string, AccountId>();
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: (responseId) => Promise.resolve(owners.get(responseId) ?? null),
      recordOwner: ({ responseId, accountId: selectedAccountId }) => {
        owners.set(responseId, selectedAccountId);
        return Promise.resolve();
      },
    };
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: (async function* () {
          await Promise.resolve();
          yield 'data: {"type":"response.completed","response":{"id":"resp_file","output":[{"role":"assistant","content":"done"}]}}\n\n';
        })(),
      })
      .mockResolvedValueOnce({ status: 200, headers: {}, body: "next" });
    const handler = createAccountAwareResponsesHandler({ ...state, responseAnchors });
    const initialInput = [
      { role: "user", content: [{ type: "input_file", file_id: "file_account_scoped" }] },
    ];
    const first = await handler(
      request({
        sessionKey: "session-file",
        body: { model: "gpt-5.6-sol", input: initialInput },
      }),
    );
    for await (const chunk of first.body as AsyncIterable<Uint8Array | string>) void chunk;

    await handler(
      request({
        sessionKey: "session-file",
        body: {
          model: "gpt-5.6-sol",
          input: [
            ...initialInput,
            { role: "assistant", content: "done" },
            { role: "user", content: "next" },
          ],
        },
      }),
    );

    expect(state.upstreamMock.mock.calls[1]?.[0].body).not.toHaveProperty("previous_response_id");
    expect(state.selectorMock.mock.calls[1]?.[0]).not.toHaveProperty("requiredAccountId");
  });

  it("fails closed before selection when an explicit response owner is unknown", async () => {
    const state = ports();
    const handler = createAccountAwareResponsesHandler({
      ...state,
      responseAnchors: {
        resolveOwner: () => Promise.resolve(null),
        recordOwner: () => Promise.resolve(),
      },
    });

    await expect(
      handler(
        request({
          body: { model: "gpt-5.6-sol", previous_response_id: "resp_unknown" },
        }),
      ),
    ).resolves.toMatchObject({ status: 409 });
    expect(state.selectorMock).not.toHaveBeenCalled();
    expect(state.upstreamMock).not.toHaveBeenCalled();
  });

  it("records a secret-free terminal lifecycle for a completed request", async () => {
    const state = ports();
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: {
        append: (event) => {
          events.push(event);
        },
      },
      now: () => new Date("2026-07-23T10:00:00.000Z"),
    });

    const result = await handler(request({ requestId: REQUEST_ID }));

    expect(result.status).toBe(200);
    expect(events.map(({ kind }) => kind)).toEqual([
      "request-accepted",
      "account-selected",
      "upstream-started",
      "request-completed",
    ]);
    expect(events[0]?.operationKind).toBe("user-generation");
    expect(events.at(-1)).toMatchObject({
      requestId: REQUEST_ID,
      accountId: ACCOUNT_ID,
      reasonCode: "success",
      occurredAt: "2026-07-23T10:00:00.000Z",
    });
    expect(JSON.stringify(events)).not.toContain(ACCESS_TOKEN);
  });

  it("records an HTTP-200 response.failed event as an upstream failure", async () => {
    const state = ports();
    const recordFailure = vi.fn();
    state.selector = { select: state.selectorMock, recordFailure };
    state.upstreamMock.mockResolvedValueOnce({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `data: ${JSON.stringify({
        type: "response.failed",
        response: { id: "resp_failed", status: "failed" },
      })}\n\n`,
    });
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: {
        append: (event) => {
          events.push(event);
        },
      },
    });

    await expect(handler(request())).resolves.toMatchObject({ status: 200 });

    expect(events.at(-1)?.kind).toBe("request-failed");
    expect(events.some(({ kind }) => kind === "request-completed")).toBe(false);
    expect(recordFailure).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      accountId: ACCOUNT_ID,
      reason: "upstream",
    });
  });

  it("records streamed completion only after the response body is consumed", async () => {
    const state = ports();
    state.upstreamMock.mockResolvedValueOnce({
      status: 200,
      body: (async function* () {
        await Promise.resolve();
        yield "data: ok\n\n";
      })(),
    });
    const events: RoutingEvent[] = [];
    const handler = createAccountAwareResponsesHandler({
      ...state,
      events: {
        append: (event) => {
          events.push(event);
        },
      },
    });

    const result = await handler(request({ requestId: REQUEST_ID }));
    expect(events.map(({ kind }) => kind)).not.toContain("request-completed");
    const chunks: string[] = [];
    for await (const chunk of result.body as AsyncIterable<Uint8Array | string>) {
      chunks.push(String(chunk));
    }

    expect(chunks).toEqual(["data: ok\n\n"]);
    expect(events.map(({ kind }) => kind)).toContain("request-completed");
  });

  it("persists a streamed response owner before an anchored follow-up can select", async () => {
    const state = ports();
    const owners = new Map<string, AccountId>();
    const recordOwner = vi.fn<ResponseAnchorOwnershipPort["recordOwner"]>(
      ({ responseId, accountId: selectedAccountId }) => {
        owners.set(responseId, selectedAccountId);
        return Promise.resolve();
      },
    );
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: (responseId) => Promise.resolve(owners.get(responseId) ?? null),
      recordOwner,
    };
    state.upstreamMock
      .mockResolvedValueOnce({
        status: 200,
        body: (async function* () {
          await Promise.resolve();
          yield 'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_saved"}}\n\n';
          yield 'data: {"type":"response.completed","response":{"id":"resp_saved"}}\n\n';
        })(),
      })
      .mockResolvedValueOnce({ status: 200, headers: {}, body: "continued" });
    const handler = createAccountAwareResponsesHandler({ ...state, responseAnchors });

    const first = await handler(request({ sessionKey: "session-a" }));
    for await (const chunk of first.body as AsyncIterable<Uint8Array | string>) {
      // Consume the response so ownership is durable before the follow-up.
      void chunk;
    }
    expect(recordOwner).toHaveBeenCalledOnce();
    await expect(
      handler(
        request({
          sessionKey: "session-a",
          body: {
            model: "gpt-5.6-sol",
            previous_response_id: "resp_saved",
          },
        }),
      ),
    ).resolves.toMatchObject({ status: 200 });
    expect(state.selectorMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ requiredAccountId: ACCOUNT_ID }),
    );
  });
});
