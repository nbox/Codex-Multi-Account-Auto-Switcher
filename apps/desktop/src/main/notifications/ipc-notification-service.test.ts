import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";
import { describe, expect, it, vi } from "vitest";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import {
  IpcNotificationService,
  type NotificationPreferencesActions,
} from "./ipc-notification-service.js";

class Endpoint implements IpcEndpoint {
  readonly handlers = new Map<string, (request: unknown) => unknown>();

  register(channel: string, handler: (request: unknown) => unknown): void {
    this.handlers.set(channel, handler);
  }

  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcNotificationService", () => {
  it("validates quiet-mode preferences and unregisters both handlers", async () => {
    const endpoint = new Endpoint();
    const setQuietMode = vi
      .fn()
      .mockResolvedValue({ apiVersion: IPC_API_VERSION, quietMode: true });
    const actions: NotificationPreferencesActions = {
      get: vi.fn().mockReturnValue({ apiVersion: IPC_API_VERSION, quietMode: false }),
      setQuietMode,
    };
    const service = new IpcNotificationService(endpoint, actions);
    service.start();

    expect(
      endpoint.handlers.get(ipcChannels.getNotificationPreferences)?.({ apiVersion: 1 }),
    ).toEqual({ apiVersion: 1, quietMode: false });
    await expect(
      endpoint.handlers.get(ipcChannels.setNotificationQuietMode)?.({
        apiVersion: 1,
        quietMode: true,
      }),
    ).resolves.toEqual({ apiVersion: 1, quietMode: true });
    await expect(
      endpoint.handlers.get(ipcChannels.setNotificationQuietMode)?.({ apiVersion: 1 }),
    ).rejects.toThrow();
    expect(setQuietMode).toHaveBeenCalledWith(true);

    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
