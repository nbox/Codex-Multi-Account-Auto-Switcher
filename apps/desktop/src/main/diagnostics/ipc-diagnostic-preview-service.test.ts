import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import { BoundedLogStore } from "./bounded-log-store.js";
import {
  DesktopDiagnosticPreviewActions,
  IpcDiagnosticPreviewService,
} from "./ipc-diagnostic-preview-service.js";
import { RedactedLogger } from "./redacted-logger.js";
import { ROUTING_TIMELINE_CODE, routingTimelineDetails } from "./routing-timeline.js";
import { diagnosticPreviewResponseSchema, ipcChannels } from "@codex-switcher/shared-ipc";

class Endpoint implements IpcEndpoint {
  readonly handlers = new Map<string, (request: unknown) => unknown>();
  register(channel: string, handler: (request: unknown) => unknown): void {
    this.handlers.set(channel, handler);
  }
  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcDiagnosticPreviewService", () => {
  it("reads live integration state for every preview instead of reusing startup state", async () => {
    let code: "not-connected" | "connected-and-healthy" = "not-connected";
    const logs = new BoundedLogStore();
    const routingLogs = new BoundedLogStore();
    const testLogger = new RedactedLogger(routingLogs);
    const event = {
      requestId: "646f5d01-1955-48ae-a107-ffeff408d7a1",
      requestKind: "generation",
      route: "responses",
      transport: "http",
    } as const;
    for (const phase of ["ingress", "upstream-send"] as const) {
      testLogger.debug(
        ROUTING_TIMELINE_CODE,
        "Milestone",
        routingTimelineDetails({
          ...event,
          phase,
          eventType: "private-unknown-value",
          upstreamErrorCode: "private-provider-data",
        }),
      );
    }
    expect(routingTimelineDetails({ ...event, phase: "recovery-heartbeat" })).toBeNull();
    for (let index = 0; index < 201; index++) {
      new RedactedLogger(logs).info("QUOTA_REFRESH_COMPLETED", "Routine background work", {
        index,
      });
    }
    const actions = new DesktopDiagnosticPreviewActions({
      appVersion: "0.1.0",
      platform: "darwin",
      homeDirectory: "/Users/private-user",
      router: {
        status: {
          state: "running",
          address: { host: "127.0.0.1", port: 1456 },
          errorCode: null,
        },
      },
      integrationStatus: () =>
        Promise.resolve({
          apiVersion: 1,
          code,
          managed: code === "connected-and-healthy",
          configExists: true,
          bound: code === "connected-and-healthy",
          router: code === "connected-and-healthy" ? "healthy" : "not-checked",
          cli: "found",
          restartRequired: false,
        }),
      storage: { databaseSchemaVersion: 4, vaultSchemaVersion: 1 },
      logs,
      routingLogs,
      selectExportTarget: () => Promise.resolve(null),
    });

    expect((await actions.preview()).json).toContain('"state": "not-connected"');
    code = "connected-and-healthy";
    const connected = (await actions.preview()).json;
    expect(connected).toContain('"state": "connected-and-healthy"');
    expect(connected).toContain('"providerIds": [\n      "codex-switcher"');
    expect(connected.indexOf('"phase": "ingress"')).toBeLessThan(
      connected.indexOf('"phase": "upstream-send"'),
    );
    expect(connected).toContain(event.requestId);
    expect(connected).not.toMatch(/private-unknown-value|private-provider-data/);
  });

  it("returns a bounded secret-free preview and unregisters its handler", async () => {
    const logs = new BoundedLogStore();
    const sensitiveBody = "private-http-response-only-for-local-file";
    new RedactedLogger(logs).sensitiveUpstreamErrorBody(
      {
        requestId: "sensitive-fixture",
        transport: "http",
        upstreamStatus: 400,
        phase: "chunk",
        chunkIndex: 0,
        bytesReceived: Buffer.byteLength(sensitiveBody),
        bodyText: sensitiveBody,
        bodyBase64: Buffer.from(sensitiveBody).toString("base64"),
      },
      "fixture-build",
    );
    new RedactedLogger(logs).sensitiveLocalWebSocketMessage(
      {
        requestId: "local-sensitive-fixture",
        transport: "websocket-http",
        route: "responses",
        stage: "parse-message",
        reason: "unexpected-message-type",
        messageType: "response.cancel",
        ingressBytes: 18,
        storage: "memory",
        complete: true,
        rawBodyText: "private-local-frame",
        rawBodyBase64: Buffer.from("private-local-frame").toString("base64"),
      },
      "fixture-build",
    );
    new RedactedLogger(logs, () => "2026-07-23T10:00:00.000Z").error(
      "APP_FAILURE",
      "Bearer access-token-secret at /Users/private-user/Library/state.json",
    );
    new RedactedLogger(logs, () => "2026-07-23T10:01:00.000Z").info(
      "DEV_ROUTER_REQUEST",
      "Router request reached a terminal state",
      {
        requestId: "must-not-be-exported",
        outcome: "request-failed",
        transport: "websocket-http",
        requestKind: "compact-anchored-continuation",
        attempts: 1,
        fallbackCount: 0,
        replayCount: 0,
        lastFailurePhase: "upstream-response",
        lastFailureCode: "upstream-400",
        upstream: [{ status: 400, errorCode: "invalid_request_error", count: 1 }],
        protocolEvents: [{ type: "response.created", count: 1, firstSequence: 0, lastSequence: 0 }],
      },
    );
    new RedactedLogger(logs, () => "2026-07-23T10:02:00.000Z").info(
      "DEV_IPC_ACTION",
      "Renderer action completed",
      {
        channel: "codex-switcher:integration:disconnect",
        outcome: "error",
        resultCode: "history-operation-failed:stopped-action-failed:backup:insufficient-storage",
      },
    );
    new RedactedLogger(logs, () => "2026-07-23T10:03:00.000Z").debug(
      "INTEGRATION_MODE_TRANSITION_STEP",
      "Integration mode transition step changed state",
      {
        transitionId: "transition-1",
        step: "native-account-activate",
        state: "failed",
        error: new Error("injected transition failure"),
      },
    );
    const endpoint = new Endpoint();
    const service = new IpcDiagnosticPreviewService(
      endpoint,
      new DesktopDiagnosticPreviewActions({
        appVersion: "0.1.0",
        platform: "darwin",
        homeDirectory: "/Users/private-user",
        router: {
          status: {
            state: "running",
            address: { host: "127.0.0.1", port: 1456 },
            errorCode: null,
          },
        },
        integrationStatus: () =>
          Promise.resolve({
            apiVersion: 1,
            code: "connected-and-healthy",
            managed: true,
            configExists: true,
            bound: true,
            router: "healthy",
            cli: "found",
            restartRequired: false,
          }),
        storage: { databaseSchemaVersion: 4, vaultSchemaVersion: 1 },
        logs,
        selectExportTarget: () => Promise.resolve(null),
        now: () => new Date("2026-07-23T10:00:00.000Z"),
        compatibility: {
          mode: "compatibility",
          features: { quotaProbes: false, webSocketResponses: false },
        },
      }),
    );
    service.start();
    const response = diagnosticPreviewResponseSchema.parse(
      await endpoint.handlers.get(ipcChannels.getDiagnosticPreview)?.({ apiVersion: 1 }),
    );
    expect(response.apiVersion).toBe(1);
    expect(response.byteLength).toBeGreaterThan(0);
    expect(JSON.stringify(response)).not.toContain("access-token-secret");
    expect(response.json).not.toContain(sensitiveBody);
    expect(response.json).not.toContain(Buffer.from(sensitiveBody).toString("base64"));
    expect(response.json).not.toContain("ROUTER_UPSTREAM_ERROR_BODY_SENSITIVE");
    expect(response.json).not.toContain("ROUTER_LOCAL_MESSAGE_SENSITIVE");
    expect(
      logs.search({ query: "ROUTER_UPSTREAM_ERROR_BODY_SENSITIVE", limit: 1 })[0]?.details,
    ).toMatchObject({ bodyText: sensitiveBody });
    expect(response.json).toContain("<home>/Library/state.json");
    expect(response.json).not.toContain("/Users/private-user");
    expect(JSON.stringify(response)).toContain("APP_FAILURE");
    expect(response.json).toContain('"profileVersion": "1"');
    expect(response.json).toContain('"mode": "compatibility"');
    expect(response.json).toContain('"webSocketResponses": false');
    expect(response.json).toContain('"databaseSchemaVersion": 4');
    expect(response.json).toContain(
      '"lastIntegrationMutationCode": "history-operation-failed:stopped-action-failed:backup:insufficient-storage"',
    );
    expect(response.json).toContain('"requestKind": "compact-anchored-continuation"');
    expect(response.json).toContain('"code": "INTEGRATION_MODE_TRANSITION_STEP"');
    expect(response.json).toContain('"transitionId": "transition-1"');
    expect(response.json).not.toContain("must-not-be-exported");
    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });

  it("exports only after a main-process target is selected and handles cancellation", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-ipc-export-"));
    const target = path.join(directory, "diagnostics.json");
    const endpoint = new Endpoint();
    let selectedTarget: string | null = target;
    const logs = new BoundedLogStore();
    new RedactedLogger(logs).error("APP_FAILURE", "at /Users/private-user/Library/state.json");
    const service = new IpcDiagnosticPreviewService(
      endpoint,
      new DesktopDiagnosticPreviewActions({
        appVersion: "0.1.0",
        platform: "darwin",
        homeDirectory: "/Users/private-user",
        router: {
          status: {
            state: "running",
            address: { host: "127.0.0.1", port: 1456 },
            errorCode: null,
          },
        },
        integrationStatus: () =>
          Promise.resolve({
            apiVersion: 1,
            code: "connected-and-healthy",
            managed: true,
            configExists: true,
            bound: true,
            router: "healthy",
            cli: "found",
            restartRequired: false,
          }),
        storage: { databaseSchemaVersion: 4, vaultSchemaVersion: 1 },
        logs,
        selectExportTarget: () => Promise.resolve(selectedTarget),
        now: () => new Date("2026-07-23T10:00:00.000Z"),
      }),
    );
    try {
      service.start();
      await expect(
        endpoint.handlers.get(ipcChannels.exportDiagnosticBundle)?.({ apiVersion: 1 }),
      ).resolves.toEqual({ apiVersion: 1, result: "saved" });
      expect(await readFile(target, "utf8")).toContain('"version": "0.1.0"');
      expect(await readFile(target, "utf8")).toContain("<home>/Library/state.json");
      expect(await readFile(target, "utf8")).not.toContain("/Users/private-user");

      selectedTarget = null;
      await expect(
        endpoint.handlers.get(ipcChannels.exportDiagnosticBundle)?.({ apiVersion: 1 }),
      ).resolves.toEqual({ apiVersion: 1, result: "cancelled" });
    } finally {
      service.stop();
      await rm(directory, { recursive: true });
    }
  });
});
