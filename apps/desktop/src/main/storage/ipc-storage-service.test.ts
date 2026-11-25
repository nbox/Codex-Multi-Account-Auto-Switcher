import { describe, expect, it, vi } from "vitest";

import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import { IpcStorageService, type StorageActions } from "./ipc-storage-service.js";

class Endpoint implements IpcEndpoint {
  readonly handlers = new Map<string, (request: unknown) => unknown>();

  register(channel: string, handler: (request: unknown) => unknown): void {
    this.handlers.set(channel, handler);
  }

  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

const inventory = {
  apiVersion: IPC_API_VERSION,
  scannedAt: "2026-07-26T12:00:00.000Z",
  defaultBackupLocationPath: "/private/app/backups/storage-cleaner",
  threads: [],
  activeRoots: { count: 0, bytes: 0 },
  subagents: { count: 0, bytes: 0 },
  archived: { count: 0, bytes: 0 },
  unknown: { count: 0, bytes: 0 },
  historyBytes: 0,
  backupBytes: 0,
  reclaimableBytes: 0,
  backups: [],
};

describe("IpcStorageService", () => {
  it("validates destructive confirmations and unregisters all handlers", async () => {
    const endpoint = new Endpoint();
    const cleanup = vi.fn<StorageActions["cleanup"]>().mockResolvedValue({
      apiVersion: 1,
      outcome: "restarted",
      result: {
        backupId: null,
        deletedCount: 1,
        deletedBytes: 100,
        failedThreadIds: [],
      },
    });
    const actions: StorageActions = {
      cleanupProgress: vi.fn().mockReturnValue({ apiVersion: 1, progress: null }),
      inventory: vi.fn().mockResolvedValue(inventory),
      preview: vi.fn().mockResolvedValue({
        apiVersion: 1,
        selectedThreadIds: ["thread-1"],
        deleteRootIds: ["thread-1"],
        itemCount: 1,
        bytes: 100,
        backupBytes: 100,
        immediateReclaimBytes: 0,
        unknownExcludedCount: 0,
      }),
      selectBackupDirectory: vi
        .fn()
        .mockResolvedValue({ apiVersion: 1, selectionToken: null, displayPath: null }),
      cleanup,
      restore: vi.fn().mockResolvedValue({
        apiVersion: 1,
        outcome: "restarted",
        result: { backupId: "backup-1", restoredCount: 1, alreadyPresentCount: 0 },
      }),
      deleteBackup: vi.fn().mockResolvedValue({ apiVersion: 1, deleted: true }),
      moveBackup: vi.fn(),
      locateBackup: vi.fn(),
      deleteAllBackups: vi
        .fn()
        .mockResolvedValue({ apiVersion: 1, deletedCount: 2, failedBackupIds: [] }),
    };
    const service = new IpcStorageService(endpoint, actions);
    service.start();

    await expect(
      endpoint.handlers.get(ipcChannels.getStorageInventory)?.({ apiVersion: 1 }),
    ).resolves.toEqual(inventory);
    await expect(
      endpoint.handlers.get(ipcChannels.executeStorageCleanup)?.({
        apiVersion: 1,
        threadIds: ["thread-1"],
        backupMode: "none",
        confirmed: true,
        confirmedWithoutBackup: true,
      }),
    ).resolves.toMatchObject({ outcome: "restarted" });
    expect(cleanup).toHaveBeenCalledWith({
      threadIds: ["thread-1"],
      backupMode: "none",
      confirmedWithoutBackup: true,
    });
    await expect(
      endpoint.handlers.get(ipcChannels.executeStorageCleanup)?.({
        apiVersion: 1,
        threadIds: ["thread-1"],
        backupMode: "none",
        confirmed: false,
      }),
    ).rejects.toThrow();
    await expect(
      endpoint.handlers.get(ipcChannels.deleteAllStorageBackups)?.({
        apiVersion: 1,
        confirmed: true,
      }),
    ).resolves.toEqual({ apiVersion: 1, deletedCount: 2, failedBackupIds: [] });
    await expect(
      endpoint.handlers.get(ipcChannels.deleteAllStorageBackups)?.({
        apiVersion: 1,
        confirmed: false,
      }),
    ).rejects.toThrow();

    service.stop();
    expect(endpoint.handlers).toHaveLength(0);
  });
});
