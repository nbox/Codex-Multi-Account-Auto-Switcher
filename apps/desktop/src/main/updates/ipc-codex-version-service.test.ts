import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";
import { describe, expect, it, vi } from "vitest";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import {
  IpcCodexVersionService,
  type CodexVersionActionPort,
} from "./ipc-codex-version-service.js";

class Endpoint implements IpcEndpoint {
  readonly handlers = new Map<string, (request: unknown) => unknown>();

  register(channel: string, handler: (request: unknown) => unknown): void {
    this.handlers.set(channel, handler);
  }

  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcCodexVersionService", () => {
  it("validates list and download requests", async () => {
    const endpoint = new Endpoint();
    const response = {
      apiVersion: IPC_API_VERSION,
      platform: "darwin",
      architecture: "arm64",
      installedVersion: "26.825.32147",
      latestVersion: "26.825.41651",
      checkedAt: "2026-08-29T04:00:00.000Z",
      fromCache: false,
      historyAvailable: true,
      releases: [
        {
          version: "26.825.41651",
          publishedAt: "2026-08-29T03:36:39.000Z",
          sizeBytes: 595_252_422,
          latest: true,
          downloadAvailable: true,
        },
      ],
    } as const;
    const list = vi.fn().mockResolvedValue(response);
    const openDownload = vi.fn().mockResolvedValue({ apiVersion: 1, opened: true });
    const actions: CodexVersionActionPort = { list, openDownload };
    const service = new IpcCodexVersionService(endpoint, actions);
    service.start();

    await expect(
      endpoint.handlers.get(ipcChannels.listCodexVersions)?.({
        apiVersion: 1,
        forceRefresh: true,
      }),
    ).resolves.toEqual(response);
    expect(list).toHaveBeenCalledWith(true);
    await expect(
      endpoint.handlers.get(ipcChannels.openCodexVersionDownload)?.({
        apiVersion: 1,
        version: "26.825.41651",
      }),
    ).resolves.toEqual({ apiVersion: 1, opened: true });
    expect(openDownload).toHaveBeenCalledWith("26.825.41651");
    await expect(
      endpoint.handlers.get(ipcChannels.listCodexVersions)?.({
        apiVersion: 1,
        forceRefresh: "yes",
      }),
    ).rejects.toThrow();

    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
