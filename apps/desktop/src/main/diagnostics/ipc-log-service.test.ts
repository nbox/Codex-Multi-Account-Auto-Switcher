import { ipcChannels } from "@codex-switcher/shared-ipc";
import { describe, expect, it } from "vitest";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import { BoundedLogStore } from "./bounded-log-store.js";
import { DesktopLogActions, IpcLogService } from "./ipc-log-service.js";
import { RedactedLogger } from "./redacted-logger.js";

class Endpoint implements IpcEndpoint {
  readonly handlers = new Map<string, (request: unknown) => unknown>();
  register(channel: string, handler: (request: unknown) => unknown): void {
    this.handlers.set(channel, handler);
  }
  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcLogService", () => {
  it("exposes only bounded redacted projections and unregisters its handler", async () => {
    const store = new BoundedLogStore();
    new RedactedLogger(store, () => "2026-07-23T10:00:00.000Z").error(
      "APP_FAILURE",
      "Bearer access-token-secret",
      { accessToken: "access-token-secret" },
    );
    const endpoint = new Endpoint();
    const service = new IpcLogService(endpoint, new DesktopLogActions(store));
    service.start();
    const response = await endpoint.handlers.get(ipcChannels.searchLogs)?.({
      apiVersion: 1,
      query: "app",
      limit: 20,
    });
    expect(response).toMatchObject({ entries: [{ eventCode: "APP_FAILURE" }] });
    expect(JSON.stringify(response)).not.toContain("access-token-secret");
    expect(JSON.stringify(response)).toContain("details");
    expect(JSON.stringify(response)).toContain('"accessToken":"[REDACTED]"');
    expect(() =>
      endpoint.handlers.get(ipcChannels.searchLogs)?.({ apiVersion: 1, query: "", limit: 0 }),
    ).toThrow();
    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });

  it("excludes unredacted captures before applying the search limit", () => {
    const store = new BoundedLogStore();
    const logger = new RedactedLogger(store);
    logger.info("ROUTER_RECOVERY_ATTEMPT", "Retry scheduled");
    logger.sensitiveUpstreamErrorBody(
      {
        format: "sse-event-data",
        requestId: "request-a",
        transport: "http",
        upstreamStatus: 200,
        phase: "complete",
        chunkIndex: 0,
        bytesReceived: 12,
        bodyText: "private text",
        bodyBase64: "cHJpdmF0ZSB0ZXh0",
      },
      "test-build",
    );
    expect(store.search({ query: "", limit: 1 })[0]?.eventCode).toBe(
      "ROUTER_UPSTREAM_ERROR_BODY_SENSITIVE",
    );
    expect(new DesktopLogActions(store).search({ query: "", limit: 1 }).entries).toEqual([
      expect.objectContaining({ eventCode: "ROUTER_RECOVERY_ATTEMPT" }),
    ]);
  });
});
