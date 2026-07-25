import { describe, expect, it } from "vitest";

import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";

import { IpcStatusService } from "./ipc-status-service.js";
import type { InvokeHandler, IpcEndpoint } from "./ipc-endpoint.js";

class TestEndpoint implements IpcEndpoint {
  channel: string | undefined;
  handler: InvokeHandler | undefined;

  register(channel: string, handler: InvokeHandler): void {
    this.channel = channel;
    this.handler = handler;
  }

  unregister(channel: string): void {
    if (this.channel === channel) {
      this.channel = undefined;
      this.handler = undefined;
    }
  }
}

describe("IpcStatusService", () => {
  it("validates requests and unregisters its exact channel", () => {
    const endpoint = new TestEndpoint();
    const statusService = new IpcStatusService(endpoint, () => ({
      apiVersion: IPC_API_VERSION,
      appVersion: "0.1.0",
      platform: "darwin",
      router: {
        state: "stopped",
        host: "127.0.0.1",
        port: null,
        errorCode: null,
      },
      closeToTray: true,
    }));

    statusService.start();
    expect(endpoint.channel).toBe(ipcChannels.getAppStatus);
    expect(endpoint.handler).toBeDefined();

    const handler = endpoint.handler;
    if (!handler) throw new Error("IPC handler was not registered");
    expect(() => handler({ apiVersion: 99 })).toThrow();
    expect(handler({ apiVersion: 1 })).toMatchObject({ appVersion: "0.1.0" });

    statusService.stop();
    expect(endpoint.handler).toBeUndefined();
  });
});
