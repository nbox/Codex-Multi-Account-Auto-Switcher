import { accountId, requestId, type RoutingEvent } from "@codex-switcher/core";
import type { RouterProtocolTraceEvent } from "@codex-switcher/router";
import { ipcChannels } from "@codex-switcher/shared-ipc";
import { describe, expect, it, vi } from "vitest";

import { BoundedLogStore } from "./bounded-log-store.js";
import {
  DevelopmentRoutingEventSink,
  DevelopmentTrace,
  safeRouterProtocolTraceDetails,
} from "./development-trace.js";
import { RedactedLogger } from "./redacted-logger.js";

function trace(enabled = true, buildId = "b4ca12abcdef") {
  const store = new BoundedLogStore();
  const logger = new RedactedLogger(store, () => "2026-07-23T12:00:00.000Z");
  return {
    store,
    subject: new DevelopmentTrace({
      enabled,
      logger,
      appVersion: "0.1.0",
      buildId,
      platform: "darwin",
      architecture: "arm64",
      locale: "en",
      compatibilityMode: "standard",
      now: () => new Date("2026-07-23T12:00:00.000Z"),
      flushIntervalMs: 60_000,
    }),
  };
}

describe("DevelopmentTrace", () => {
  it("counts a retryable SSE failure once even when the retry repeats its metadata", () => {
    const { store, subject } = trace();
    subject.start();
    const id = requestId("00000000-0000-4000-8000-000000000911");
    const base = { requestId: id, occurredAt: "2026-07-23T12:00:00.000Z" };
    subject.recordRoutingEvent({ ...base, kind: "request-accepted" });
    const failure = {
      requestId: id,
      transport: "http",
      requestKind: "ordinary-generation",
      attempt: 1,
      upstreamStatus: 200,
      upstreamErrorCode: "server_error",
      failureCategory: "upstream-server",
    } as const;
    subject.recordRouterProtocolEvent({
      ...failure,
      phase: "upstream-response",
      eventType: "failure:sse-error",
    });
    subject.recordRouterProtocolEvent({
      ...failure,
      phase: "replay",
      attemptDurationMs: 40_000,
      retryDelayMs: 5_000,
    });
    subject.recordRoutingEvent({ ...base, kind: "request-completed" });
    subject.finish();
    expect(store.search({ query: "DEV_ROUTER_REQUEST", limit: 1 })[0]?.details).toMatchObject({
      replayCount: 1,
      upstream: [{ status: 200, errorCode: "server_error", count: 1 }],
    });
  });

  it.each([true, false])(
    "records late downstream errors outside request aggregates (enabled=%s)",
    (enabled) => {
      const { store, subject } = trace(enabled);
      subject.start();
      const id = requestId("00000000-0000-4000-8000-000000000910");
      const base = { requestId: id, occurredAt: "2026-07-23T12:00:00.000Z" };
      subject.recordRoutingEvent({ ...base, kind: "request-accepted" });
      subject.recordRoutingEvent({ ...base, kind: "request-failed" });
      for (const delivery of ["written", "unwritten"]) {
        subject.recordRouterProtocolEvent({
          requestId: id,
          transport: "websocket-http",
          requestKind: "generation",
          phase: "terminal",
          eventType: `router.downstream-error-${delivery}`,
          upstreamStatus: 400,
          upstreamErrorCode: "previous_response_not_found",
          upstreamErrorParam: "previous_response_id",
        });
      }
      const errors = store.search({ query: "ROUTER_DOWNSTREAM_ERROR", limit: 10 });
      expect(errors).toHaveLength(2);
      expect(errors[0]?.details).toMatchObject({
        requestId: id,
        buildId: "b4ca12abcdef",
        source: "upstream",
        status: 400,
        errorCode: "previous_response_not_found",
        parameter: "previous_response_id",
        delivery: "unwritten",
      });
      expect(errors[1]?.details).toMatchObject({ delivery: "written" });
      // Reusing the test ID exposes any orphan protocol aggregate left by the
      // late witness; the new lifecycle must contain no inherited response/error.
      subject.recordRoutingEvent({ ...base, kind: "request-accepted" });
      subject.recordRoutingEvent({ ...base, kind: "request-completed" });
      const completed = store.search({ query: "DEV_ROUTER_REQUEST", limit: 10 })[0];
      if (enabled) {
        expect(completed?.details).toMatchObject({ outcome: "request-completed" });
        expect(completed?.details).not.toHaveProperty("protocolEvents");
        expect(completed?.details).not.toHaveProperty("upstream");
      } else expect(completed).toBeUndefined();
      subject.finish();
    },
  );

  it("records a local rejection even with development tracing disabled", () => {
    const { store, subject } = trace(false);
    const id = "00000000-0000-4000-8000-000000000911";
    subject.recordRouterProtocolEvent({
      requestId: id,
      transport: "websocket-http",
      route: "responses",
      requestKind: "unknown",
      phase: "terminal",
      eventType: "router.downstream-error-written",
      localRequestRejection: {
        stage: "prepare-body",
        reason: "duplicate-response-anchor",
        ingressBytes: 15_000,
        storage: "file",
      },
    });

    const errors = store.search({ query: "ROUTER_DOWNSTREAM_ERROR", limit: 10 });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.details).toMatchObject({
      requestId: id,
      source: "local",
      status: 400,
      errorCode: "invalid_request",
      route: "responses",
      stage: "prepare-body",
      reason: "duplicate-response-anchor",
      ingressBytes: 15_000,
      storage: "file",
      delivery: "written",
    });
  });

  it("keeps arbitrary downstream error fields out of operational diagnostics", () => {
    const { store, subject } = trace(false);
    subject.recordRouterProtocolEvent({
      requestId: "00000000-0000-4000-8000-000000000910",
      transport: "websocket-http",
      requestKind: "generation",
      phase: "terminal",
      eventType: "router.downstream-error-written",
      upstreamStatus: 999,
      upstreamErrorCode: "private-provider-detail",
      upstreamErrorParam: "private-parameter-value",
    });
    const entry = store.search({ query: "ROUTER_DOWNSTREAM_ERROR", limit: 10 })[0];
    expect(entry?.details).toMatchObject({ errorCode: "unrecognized", parameter: "unrecognized" });
    expect(entry?.details).not.toHaveProperty("status");
    expect(JSON.stringify(entry)).not.toContain("private-");
  });

  it("records actions individually and aggregates read, renderer, and router lifecycle data", () => {
    const { store, subject } = trace();
    subject.start();
    subject.completed({
      channel: ipcChannels.listAccounts,
      durationMs: 4.25,
      outcome: "success",
    });
    subject.completed({
      channel: ipcChannels.listAccounts,
      durationMs: 6.5,
      outcome: "error",
    });
    subject.completed({
      channel: ipcChannels.setGlobalPin,
      durationMs: 2.5,
      outcome: "error",
      resultCode: "history-processes-running",
      error: Object.assign(new Error("mutation failed"), {
        code: "EROUTING",
        cause: new Error("filesystem unavailable"),
      }),
    });
    subject.recordUserAction("tray-open-window");
    expect(
      subject.recordRendererTrace([
        {
          id: "app",
          phase: "update",
          commits: 2,
          mounts: 0,
          updates: 2,
          totalActualDurationMs: 8,
          maxActualDurationMs: 5,
          totalBaseDurationMs: 10,
        },
      ]),
    ).toBe(true);

    const base = {
      requestId: requestId("00000000-0000-4000-8000-000000000901"),
      occurredAt: "2026-07-23T12:00:00.000Z",
    };
    subject.recordRoutingEvent({
      ...base,
      kind: "request-accepted",
      reasonCode: "accepted",
    });
    subject.recordRoutingEvent({
      ...base,
      kind: "account-selected",
      accountId: accountId("00000000-0000-4000-8000-000000000902"),
      occurredAt: "2026-07-23T12:00:00.100Z",
      reasonCode: "selected",
    });
    subject.recordRouterProtocolEvent({
      requestId: String(base.requestId),
      transport: "websocket-http",
      requestKind: "generation",
      phase: "account-selection",
      attempt: 1,
    });
    subject.recordRouterProtocolEvent({
      requestId: String(base.requestId),
      transport: "websocket-http",
      requestKind: "generation",
      phase: "upstream-event",
      attempt: 1,
      eventType: "response.created",
      sequenceNumber: 0,
    });
    subject.recordRouterProtocolEvent({
      requestId: String(base.requestId),
      transport: "websocket-http",
      requestKind: "generation",
      phase: "upstream-event",
      attempt: 1,
      eventType: "response.in_progress",
      sequenceNumber: 1,
    });
    subject.recordRouterProtocolEvent({
      requestId: String(base.requestId),
      transport: "websocket-http",
      requestKind: "generation",
      phase: "replay",
      attempt: 2,
      replay: true,
    });
    subject.recordRouterProtocolEvent({
      requestId: String(base.requestId),
      transport: "websocket-http",
      requestKind: "generation",
      phase: "upstream-response",
      attempt: 2,
      upstreamStatus: 200,
      upstreamFailureShape: "root-error-object:error-code-string",
    });
    subject.recordRoutingEvent({
      ...base,
      kind: "request-completed",
      occurredAt: "2026-07-23T12:00:00.250Z",
      reasonCode: "success",
    });
    subject.finish();

    const entries = store.search({ query: "dev_", limit: 100 });
    const codes = entries.map((entry) => entry.eventCode);
    expect(codes).toEqual(
      expect.arrayContaining([
        "DEV_SESSION_STARTED",
        "DEV_IPC_ACTION",
        "DEV_USER_ACTION",
        "DEV_RENDER_SUMMARY",
        "DEV_ROUTER_REQUEST",
        "DEV_IPC_READ_SUMMARY",
        "DEV_SESSION_ENDED",
      ]),
    );
    const serialized = JSON.stringify(entries);
    expect(serialized).toContain('"count":2');
    expect(serialized).toContain('"errorCount":1');
    expect(serialized).toContain('"durationMs":250');
    expect(serialized).toContain('"resultCode":"history-processes-running"');
    expect(serialized).toContain('"message":"mutation failed"');
    expect(serialized).toContain('"code":"EROUTING"');
    expect(serialized).toContain('"message":"filesystem unavailable"');
    expect(serialized).toContain('"transport":"websocket-http"');
    expect(serialized).toContain('"requestKind":"generation"');
    expect(serialized).toContain('"attempts":2');
    expect(serialized).toContain('"replayCount":1');
    expect(serialized).toContain('"type":"response.in_progress"');
    expect(serialized).toContain('"firstSequence":1');
    expect(serialized).toContain('"status":200');
    expect(serialized).toContain('"failureShape":"root-error-object:error-code-string"');
    expect(serialized).not.toContain("00000000-0000-4000-8000-000000000902");
    expect(entries.find((entry) => entry.eventCode === "DEV_IPC_ACTION")).toMatchObject({
      level: "error",
      message: "Renderer action failed",
    });
  });

  it("is a no-op when disabled", () => {
    const { store, subject } = trace(false);
    subject.start();
    subject.completed({
      channel: ipcChannels.setGlobalPin,
      durationMs: 1,
      outcome: "error",
    });
    expect(subject.recordRendererTrace([])).toBe(false);
    subject.finish();
    expect(store.search({ query: "", limit: 10 })).toEqual([]);
  });

  it("records bounded conversion witnesses without accepting arbitrary diagnostic labels", () => {
    const { store, subject } = trace();
    const id = "00000000-0000-4000-8000-000000000907";
    subject.start();
    subject.recordRoutingEvent({
      requestId: requestId(id),
      kind: "request-accepted",
      occurredAt: "2026-07-23T12:00:00.000Z",
      reasonCode: "accepted",
    });
    subject.recordRouterProtocolEvent({
      requestId: id,
      transport: "websocket-http",
      requestKind: "compact-anchored-continuation",
      phase: "upstream-response",
      upstreamStatus: 400,
      upstreamDetailKind: "context-too-large",
      upstreamDetailField: "input",
      clientMetadataPresent: true,
      turnMetadataProjection: "rejected-frame",
      turnMetadataSize: "gt-8k",
      turnMetadataContinuity: "changed",
      previousResponseIdPresent: true,
      inputPresent: true,
      clientRequestKind: "compaction",
      effectiveRequestKind: "turn",
      sessionKeySource: "header",
      sessionKeyMatchesPromptCacheKey: false,
      responsesLite: true,
      streamBeforeInput: false,
    });
    subject.recordRoutingEvent({
      requestId: requestId(id),
      kind: "request-failed",
      occurredAt: "2026-07-23T12:00:00.100Z",
      reasonCode: "upstream-400",
    });
    subject.finish();

    const serialized = JSON.stringify(store.search({ query: "DEV_ROUTER_REQUEST", limit: 10 }));
    expect(serialized).toContain('"upstreamDetailKind":"context-too-large"');
    expect(serialized).toContain('"upstreamDetailField":"input"');
    expect(serialized).toContain('"turnMetadataProjection":"rejected-frame"');
    expect(serialized).toContain('"turnMetadataContinuity":"changed"');
    expect(serialized).toContain('"previousResponseIdPresent":true');
    expect(serialized).toContain('"inputPresent":true');
    expect(serialized).toContain('"sessionKeyMatchesPromptCacheKey":false');
    expect(
      safeRouterProtocolTraceDetails({
        requestId: id,
        transport: "websocket-http",
        requestKind: "generation",
        phase: "accepted",
        upstreamDetailKind: "private-detail" as NonNullable<
          RouterProtocolTraceEvent["upstreamDetailKind"]
        >,
        upstreamDetailField: "private-field" as NonNullable<
          RouterProtocolTraceEvent["upstreamDetailField"]
        >,
      }),
    ).toMatchObject({ upstreamDetailKind: "unknown", upstreamDetailField: "unrecognized" });
  });

  it("keeps actual route, safe failure metadata, and state changes beside the final outcome", () => {
    const { store, subject } = trace();
    const id = requestId("00000000-0000-4000-8000-000000000905");
    subject.start();
    subject.recordRoutingEvent({
      requestId: id,
      kind: "request-accepted",
      occurredAt: "2026-07-23T12:00:00.000Z",
    });
    subject.recordRouterProtocolEvent({
      requestId: String(id),
      transport: "http",
      route: "responses",
      requestKind: "compact-anchored-continuation",
      phase: "upstream-send",
      attempt: 2,
      accountChanged: true,
      turnStateDropped: true,
    });
    subject.recordRouterProtocolEvent({
      requestId: String(id),
      transport: "http",
      route: "responses",
      requestKind: "compact-anchored-continuation",
      phase: "upstream-response",
      upstreamStatus: 400,
      upstreamErrorCode: "previous_response_not_found",
      upstreamErrorParam: "previous_response_id",
      failureCategory: "stale-anchor",
      accountChanged: false,
      turnStateDropped: false,
    });
    subject.recordRouterProtocolEvent({
      requestId: String(id),
      transport: "http",
      route: "responses",
      requestKind: "compact-anchored-continuation",
      phase: "terminal",
      failureCode: "stale-anchor-retry-delegated",
    });
    subject.recordRoutingEvent({
      requestId: id,
      kind: "request-failed",
      occurredAt: "2026-07-23T12:00:00.100Z",
      reasonCode: "stale-anchor-retry-delegated",
    });
    subject.finish();

    expect(store.search({ query: "DEV_SESSION_STARTED", limit: 1 })[0]?.details).toMatchObject({
      buildId: "b4ca12abcdef",
    });
    expect(store.search({ query: "DEV_ROUTER_REQUEST", limit: 1 })[0]?.details).toMatchObject({
      buildId: "b4ca12abcdef",
      route: "responses",
      requestKind: "compact-anchored-continuation",
      outcome: "request-failed",
      lastPhase: "terminal",
      lastFailurePhase: "terminal",
      lastFailureCategory: "stale-anchor",
      accountChanged: true,
      turnStateDropped: true,
      upstream: [
        {
          status: 400,
          errorCode: "previous_response_not_found",
          errorParam: "previous_response_id",
          failureCategory: "stale-anchor",
          count: 1,
        },
      ],
    });
    expect(JSON.stringify(store.search({ query: "dev_", limit: 20 }))).not.toContain(
      "responses-compact",
    );
  });

  it("does not persist arbitrary error parameters, build labels, or extra upstream data", () => {
    const { store, subject } = trace(true, "private_build_secret");
    const id = requestId("00000000-0000-4000-8000-000000000906");
    subject.start();
    subject.recordRoutingEvent({
      requestId: id,
      kind: "request-accepted",
      occurredAt: "2026-07-23T12:00:00.000Z",
      reasonCode: "upstream-400-private_server_code",
    });
    const event = {
      requestId: String(id),
      transport: "http" as const,
      route: "responses" as const,
      requestKind: "ordinary-generation" as const,
      phase: "upstream-response" as const,
      upstreamStatus: 400,
      upstreamErrorCode: "private_server_code",
      upstreamErrorParam: "resp_private_response_id",
      failureCode: "upstream-400-private_server_code",
      failureCategory: "invalid-request" as const,
      body: "private_chat_text",
      headers: { authorization: "private_bearer_value" },
      upstreamMessage: "private_server_message",
      turnState: "private_turn_state_value",
    };
    subject.recordRouterProtocolEvent(event);
    subject.finish();

    const entries = store.search({ query: "dev_", limit: 20 });
    const incomplete = entries.find((entry) => entry.eventCode === "DEV_ROUTER_REQUEST_INCOMPLETE");
    expect(incomplete?.details).toMatchObject({
      buildId: "unversioned",
      outcome: "trace-incomplete",
      lastPhase: "upstream-response",
      reasonCode: "upstream-400-unrecognized",
      lastFailureCode: "upstream-400-unrecognized",
      lastFailureCategory: "invalid-request",
      upstream: [{ status: 400, errorCode: "unrecognized", errorParam: "unrecognized" }],
    });
    const serialized = JSON.stringify(entries);
    for (const secret of [
      "private_build_secret",
      "private_server_code",
      "resp_private_response_id",
      "private_chat_text",
      "private_bearer_value",
      "private_server_message",
      "private_turn_state_value",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(
      safeRouterProtocolTraceDetails({
        ...event,
        failureCategory: "private_category" as NonNullable<
          RouterProtocolTraceEvent["failureCategory"]
        >,
      }),
    ).toMatchObject({
      upstreamErrorCode: "unrecognized",
      upstreamErrorParam: "unrecognized",
      reasonCode: "upstream-400-unrecognized",
      failureCategory: "unknown",
    });
  });

  it("keeps the upstream attempt reason beside the routing outcome", () => {
    const { store, subject } = trace();
    const base = {
      requestId: requestId("00000000-0000-4000-8000-000000000903"),
      occurredAt: "2026-07-23T12:00:00.000Z",
    };
    subject.start();
    subject.recordRoutingEvent({ ...base, kind: "request-accepted", reasonCode: "accepted" });
    subject.recordHttpAttemptFailure({
      requestId: String(base.requestId),
      timeoutReason: "upload-inactivity",
      errorCode: "other",
      causeCode: "other",
    });
    subject.recordRoutingEvent({
      ...base,
      kind: "request-cancelled",
      occurredAt: "2026-07-23T12:00:00.250Z",
      reasonCode: "request-cancelled",
    });
    subject.finish();

    const serialized = JSON.stringify(store.search({ query: "DEV_ROUTER_REQUEST", limit: 10 }));
    expect(serialized).toContain('"reasonCode":"request-cancelled"');
    expect(serialized).toContain('"lastAttemptFailureReason":"upload-inactivity"');
  });

  it("records routing, mode, quota-reset and authorization-link mutations as actions", () => {
    const { store, subject } = trace();
    subject.start();
    for (const channel of [
      ipcChannels.copyAuthorizationUrl,
      ipcChannels.consumeQuotaReset,
      ipcChannels.setAutomaticRoutingStrategy,
      ipcChannels.importNativeAccount,
      ipcChannels.activateNativeAccount,
      ipcChannels.activateAutomaticIntegration,
      ipcChannels.recoverNativeIntegration,
    ]) {
      subject.completed({
        channel,
        durationMs: 1,
        outcome: "success",
        resultCode: "ok",
      });
    }
    subject.completed({
      channel: ipcChannels.getAuthorizationStatus,
      durationMs: 1,
      outcome: "success",
    });
    subject.finish();

    const actions = store.search({ query: "DEV_IPC_ACTION", limit: 10 });
    expect(actions).toHaveLength(7);
    expect(actions.map((entry) => (entry.details as { channel?: string }).channel)).toEqual(
      expect.arrayContaining([
        "codex-switcher:accounts:auth-flow:copy-url",
        ipcChannels.consumeQuotaReset,
        ipcChannels.setAutomaticRoutingStrategy,
        ipcChannels.importNativeAccount,
        ipcChannels.activateNativeAccount,
        ipcChannels.activateAutomaticIntegration,
        ipcChannels.recoverNativeIntegration,
      ]),
    );
    expect(JSON.stringify(store.search({ query: "DEV_IPC_READ_SUMMARY", limit: 10 }))).toContain(
      "codex-switcher:accounts:auth-flow:status",
    );
  });

  it("preserves the routing persistence result while tracing the event", async () => {
    const { subject } = trace();
    subject.start();
    const append = vi.fn<(event: RoutingEvent) => Promise<void>>(() => Promise.resolve());
    const sink = new DevelopmentRoutingEventSink({ append }, subject);
    const event: RoutingEvent = {
      requestId: requestId("00000000-0000-4000-8000-000000000903"),
      kind: "request-failed",
      occurredAt: "2026-07-23T12:00:00.000Z",
      reasonCode: "no-account-available",
    };
    await sink.append(event);
    expect(append).toHaveBeenCalledWith(event);
    subject.finish();
  });

  it("retains secret-free protocol progress when an in-flight request never terminates", () => {
    const { store, subject } = trace();
    const id = requestId("00000000-0000-4000-8000-000000000904");
    subject.start();
    subject.recordRoutingEvent({
      requestId: id,
      kind: "request-accepted",
      occurredAt: "2026-07-23T12:00:00.000Z",
      reasonCode: "websocket-prewarm-accepted",
    });
    subject.recordRouterProtocolEvent({
      requestId: String(id),
      transport: "native-prewarm",
      requestKind: "prewarm",
      phase: "upstream-event",
      attempt: 1,
      eventType: "response.in_progress",
      sequenceNumber: 1,
    });
    subject.finish();

    const serialized = JSON.stringify(
      store.search({ query: "DEV_ROUTER_REQUEST_INCOMPLETE", limit: 10 }),
    );
    expect(serialized).toContain('"transport":"native-prewarm"');
    expect(serialized).toContain('"requestKind":"prewarm"');
    expect(serialized).toContain('"type":"response.in_progress"');
    expect(serialized).toContain('"lastSequence":1');
    expect(serialized).not.toContain("accessToken");
    expect(serialized).not.toContain("authorization");
  });
});
