import { describe, expect, it, vi } from "vitest";

import type { CodexStorageCleanerService } from "@codex-switcher/codex-integration";

import { DesktopStorageActions } from "./desktop-storage-actions.js";

function cleanerMock(): Pick<
  CodexStorageCleanerService,
  "inventory" | "preview" | "cleanup" | "restoreBackup" | "deleteBackup"
> {
  return {
    inventory: vi.fn<CodexStorageCleanerService["inventory"]>(),
    preview: vi.fn<CodexStorageCleanerService["preview"]>().mockResolvedValue({
      selectedThreadIds: ["thread-1"],
      deleteRootIds: ["thread-1"],
      itemCount: 1,
      bytes: 100,
      backupBytes: 100,
      immediateReclaimBytes: 100,
      unknownExcludedCount: 0,
    }),
    cleanup: vi.fn<CodexStorageCleanerService["cleanup"]>(),
    restoreBackup: vi.fn<CodexStorageCleanerService["restoreBackup"]>(),
    deleteBackup: vi.fn<CodexStorageCleanerService["deleteBackup"]>(),
  };
}

describe("DesktopStorageActions", () => {
  it("returns the explicitly selected full path and refuses expired selection tokens", async () => {
    let now = 1_000;
    const cleaner = cleanerMock();
    const restartWithCodexStopped = vi.fn().mockResolvedValue("started");
    const actions = new DesktopStorageActions({
      cleaner,
      desktopRestarter: { restartWithCodexStopped },
      selectBackupDirectory: () => Promise.resolve("/Volumes/Archive/Codex recovery"),
      now: () => now,
      randomId: () => "00000000-0000-4000-8000-000000000001",
    });

    const selection = await actions.selectBackupDirectory();
    expect(selection).toEqual({
      apiVersion: 1,
      selectionToken: "00000000-0000-4000-8000-000000000001",
      displayPath: "/Volumes/Archive/Codex recovery",
    });
    await expect(
      actions.preview({
        threadIds: ["thread-1"],
        backupMode: "recovery-snapshot",
        backupDirectoryToken: selection.selectionToken!,
      }),
    ).resolves.toMatchObject({ immediateReclaimBytes: 100 });
    expect(cleaner.preview).toHaveBeenCalledWith({
      threadIds: ["thread-1"],
      backupMode: "recovery-snapshot",
      backupDirectory: "/Volumes/Archive/Codex recovery",
    });

    now += 15 * 60_000;
    await expect(
      actions.preview({
        threadIds: ["thread-1"],
        backupMode: "recovery-snapshot",
        backupDirectoryToken: selection.selectionToken!,
      }),
    ).rejects.toThrow("expired");
    expect(restartWithCodexStopped).not.toHaveBeenCalled();
  });

  it("deletes every deletable snapshot and reports isolated failures", async () => {
    const cleaner = cleanerMock();
    vi.mocked(cleaner.inventory).mockResolvedValue({
      scannedAt: "2026-07-27T00:00:00.000Z",
      defaultBackupLocationPath: "/fixture/backups",
      threads: [],
      activeRoots: { count: 0, bytes: 0 },
      subagents: { count: 0, bytes: 0 },
      archived: { count: 0, bytes: 0 },
      unknown: { count: 0, bytes: 0 },
      historyBytes: 0,
      backupBytes: 30,
      reclaimableBytes: 0,
      backups: [
        {
          id: "backup-1",
          kind: "cleanup-recovery",
          bytes: 10,
          itemCount: 1,
          createdAt: "2026-07-27T00:00:00.000Z",
          locationPath: "/fixture/backups/1",
          available: true,
          restorable: true,
          deletable: true,
        },
        {
          id: "backup-2",
          kind: "provider-retag",
          bytes: 10,
          itemCount: 1,
          createdAt: "2026-07-27T00:00:00.000Z",
          locationPath: "/fixture/backups/2",
          available: true,
          restorable: false,
          deletable: true,
        },
        {
          id: "managed",
          kind: "integration-config",
          bytes: 10,
          itemCount: 1,
          createdAt: "2026-07-27T00:00:00.000Z",
          locationPath: "/fixture/backups/managed",
          available: true,
          restorable: false,
          deletable: false,
        },
      ],
    });
    vi.mocked(cleaner.deleteBackup).mockImplementation((backupId) => {
      if (backupId === "backup-2") return Promise.reject(new Error("fixture failure"));
      return Promise.resolve();
    });
    const actions = new DesktopStorageActions({
      cleaner,
      desktopRestarter: { restartWithCodexStopped: vi.fn() },
      selectBackupDirectory: () => Promise.resolve(null),
    });

    await expect(actions.deleteAllBackups()).resolves.toEqual({
      apiVersion: 1,
      deletedCount: 1,
      failedBackupIds: ["backup-2"],
    });
    expect(cleaner.deleteBackup).toHaveBeenCalledTimes(2);
    expect(cleaner.deleteBackup).not.toHaveBeenCalledWith("managed", true);
  });
});
