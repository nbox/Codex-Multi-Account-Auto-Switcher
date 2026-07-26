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
});
