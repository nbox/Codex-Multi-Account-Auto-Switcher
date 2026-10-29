import { accountId, requestId, type RoutingEvent } from "@codex-switcher/core";
import { ipcChannels } from "@codex-switcher/shared-ipc";
import { describe, expect, it, vi } from "vitest";

import { BoundedLogStore } from "./bounded-log-store.js";
import { DevelopmentRoutingEventSink, DevelopmentTrace } from "./development-trace.js";
import { RedactedLogger } from "./redacted-logger.js";

function trace(enabled = true) {
  const store = new BoundedLogStore();
  const logger = new RedactedLogger(store, () => "2026-07-23T12:00:00.000Z");
  return {
    store,
    subject: new DevelopmentTrace({
      enabled,
      logger,
      appVersion: "0.1.0",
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
