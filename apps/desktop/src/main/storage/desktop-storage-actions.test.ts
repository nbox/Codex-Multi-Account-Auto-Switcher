import { describe, expect, it, vi } from "vitest";

import type { CodexStorageCleanerService } from "@codex-switcher/codex-integration";

import { DesktopStorageActions } from "./desktop-storage-actions.js";

function cleanerMock(): Pick<
  CodexStorageCleanerService,
  | "inventory"
  | "preview"
  | "cleanup"
  | "restoreBackup"
  | "deleteBackup"
  | "moveBackup"
  | "locateBackup"
  | "listBackups"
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
    moveBackup: vi.fn<CodexStorageCleanerService["moveBackup"]>(),
    locateBackup: vi.fn<CodexStorageCleanerService["locateBackup"]>(),
    listBackups: vi.fn<CodexStorageCleanerService["listBackups"]>(),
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

  it("executes only the confirmed plan and consumes it once", async () => {
    const cleaner = cleanerMock();
    vi.mocked(cleaner.cleanup).mockResolvedValue({
      backupId: null,
      deletedCount: 1,
      deletedBytes: 100,
      failedThreadIds: [],
    });
    const restartWithCodexStopped = vi.fn(async (operation?: () => Promise<void>) => {
      await operation?.();
      return "restarted" as const;
    });
    const actions = new DesktopStorageActions({
      cleaner,
      desktopRestarter: { restartWithCodexStopped },
      selectBackupDirectory: () => Promise.resolve(null),
    });
    const preview = await actions.preview({ threadIds: ["thread-1"], backupMode: "none" });
    const input = {
      threadIds: ["different-thread"],
      backupMode: "none" as const,
      confirmedWithoutBackup: true as const,
      planId: preview.planId!,
    };
    await expect(actions.cleanup({ ...input, planId: "old-preview" })).rejects.toThrow("preview");
    expect(restartWithCodexStopped).not.toHaveBeenCalled();
    await expect(actions.cleanup(input)).resolves.toMatchObject({ result: { deletedCount: 1 } });
    expect(cleaner.cleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        threadIds: ["thread-1"],
        expectedThreadIds: ["thread-1"],
      }),
    );
    await expect(actions.cleanup(input)).rejects.toThrow("preview");
    expect(restartWithCodexStopped).toHaveBeenCalledTimes(1);
  });

  it("exposes only the running plan's progress and logs phase timings", async () => {
    const cleaner = cleanerMock();
    const onCleanupDiagnostic = vi.fn();
    const actions = new DesktopStorageActions({
      cleaner,
      desktopRestarter: {
        restartWithCodexStopped: async (action) => {
          await action?.();
          return "restarted";
        },
      },
      selectBackupDirectory: () => Promise.resolve(null),
      onCleanupDiagnostic,
    });
    const preview = await actions.preview({ threadIds: ["thread-1"], backupMode: "none" });
    const planId = preview.planId!;
    vi.mocked(cleaner.cleanup).mockImplementation((options) => {
      options.onProgress?.({ stage: "deleting", processed: 1, total: 2 });
      expect(actions.cleanupProgress(planId).progress).toEqual({
        stage: "deleting",
        processed: 1,
        total: 2,
      });
      expect(actions.cleanupProgress("other-plan").progress).toBeNull();
      return Promise.resolve({
        backupId: null,
        deletedCount: 1,
        deletedBytes: 100,
        failedThreadIds: [],
      });
    });
    await actions.cleanup({
      planId,
      threadIds: ["thread-1"],
      backupMode: "none",
      confirmedWithoutBackup: true,
    });
    expect(actions.cleanupProgress(planId).progress).toBeNull();
    expect(onCleanupDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ stage: "deleting", operationId: planId }),
    );
    expect(onCleanupDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "restarted", deletedCount: 1 }),
    );
  });

  it("deletes every deletable snapshot and reports isolated failures", async () => {
    const cleaner = cleanerMock();
    vi.mocked(cleaner.listBackups).mockResolvedValue([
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
    ]);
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
