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
  it("returns a bounded secret-free preview and unregisters its handler", async () => {
    const logs = new BoundedLogStore();
    new RedactedLogger(logs, () => "2026-07-23T10:00:00.000Z").error(
      "APP_FAILURE",
      "Bearer access-token-secret",
    );
    const endpoint = new Endpoint();
    const service = new IpcDiagnosticPreviewService(
      endpoint,
      new DesktopDiagnosticPreviewActions({
        appVersion: "0.1.0",
        platform: "darwin",
        router: {
          status: {
            state: "running",
            address: { host: "127.0.0.1", port: 1456 },
            errorCode: null,
          },
        },
        integrationCode: () => "connected-and-healthy",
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
    expect(JSON.stringify(response)).toContain("APP_FAILURE");
    expect(response.json).toContain('"profileVersion": "1"');
    expect(response.json).toContain('"mode": "compatibility"');
    expect(response.json).toContain('"webSocketResponses": false');
    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });

  it("exports only after a main-process target is selected and handles cancellation", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-ipc-export-"));
    const target = path.join(directory, "diagnostics.json");
    const endpoint = new Endpoint();
    let selectedTarget: string | null = target;
    const service = new IpcDiagnosticPreviewService(
      endpoint,
      new DesktopDiagnosticPreviewActions({
        appVersion: "0.1.0",
        platform: "darwin",
        router: {
          status: {
            state: "running",
            address: { host: "127.0.0.1", port: 1456 },
            errorCode: null,
          },
        },
        integrationCode: () => "connected-and-healthy",
        logs: new BoundedLogStore(),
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
