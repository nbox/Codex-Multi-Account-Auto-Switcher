import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";
import { describe, expect, it, vi } from "vitest";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import {
  IpcManualUpgradeService,
  type ManualUpgradeActionPort,
} from "./ipc-manual-upgrade-service.js";

class Endpoint implements IpcEndpoint {
  readonly handlers = new Map<string, (request: unknown) => unknown>();

  register(channel: string, handler: (request: unknown) => unknown): void {
    this.handlers.set(channel, handler);
  }

  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcManualUpgradeService", () => {
  it("validates requests and keeps download behavior out of IPC", async () => {
    const endpoint = new Endpoint();
    const status = {
      apiVersion: IPC_API_VERSION,
      supported: true,
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateAvailable: true,
      downloadUrl:
        "https://github.com/product-owner/codex-switcher/releases/download/v1.1.0/app.dmg",
      skippedVersion: null,
      updatesDisabled: false,
      checkedAt: "2026-07-23T10:00:00.000Z",
    } as const;
    const actions: ManualUpgradeActionPort = {
      get: vi.fn().mockReturnValue({ ...status, latestVersion: null, checkedAt: null }),
      check: vi.fn().mockResolvedValue(status),
      openReleasePage: vi.fn().mockResolvedValue({ apiVersion: 1, opened: true }),
      setPreferences: vi.fn().mockResolvedValue(status),
      openDownload: vi.fn().mockResolvedValue({ apiVersion: 1, opened: true }),
    };
    const service = new IpcManualUpgradeService(endpoint, actions);
    service.start();

    await expect(
      endpoint.handlers.get(ipcChannels.checkManualUpgrade)?.({ apiVersion: 1 }),
    ).resolves.toEqual(status);
    await expect(
      endpoint.handlers.get(ipcChannels.openManualUpgradePage)?.({ apiVersion: 1 }),
    ).resolves.toEqual({ apiVersion: 1, opened: true });
    await expect(
      endpoint.handlers.get(ipcChannels.setManualUpgradePreferences)?.({
        apiVersion: 1,
        version: "1.1.0",
        skipVersion: true,
        disableUpdates: false,
      }),
    ).resolves.toEqual(status);
    await expect(
      endpoint.handlers.get(ipcChannels.openManualUpgradeDownload)?.({ apiVersion: 1 }),
    ).resolves.toEqual({ apiVersion: 1, opened: true });
    expect(() =>
      endpoint.handlers.get(ipcChannels.getManualUpgradeStatus)?.({ apiVersion: 2 }),
    ).toThrow();

    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
