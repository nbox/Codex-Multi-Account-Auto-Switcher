// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RendererApi, StorageInventoryResponse } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "../../../../test/install-renderer-api.js";
import { StorageScreen } from "./storage-screen.js";

const INVENTORY: StorageInventoryResponse = {
  activeRoots: { bytes: 4_096, count: 1 },
  apiVersion: 1,
  archived: { bytes: 0, count: 0 },
  backupBytes: 0,
  backups: [],
  defaultBackupLocationPath: "/fixture/codex-switcher-backups",
  historyBytes: 6_144,
  reclaimableBytes: 2_048,
  recommendedThreadIds: ["subagent-thread"],
  scannedAt: "2026-07-27T00:00:00.000Z",
  subagents: { bytes: 2_048, count: 1 },
  threads: [
    {
      agentNickname: null,
      agentPath: null,
      agentRole: null,
      archived: false,
      descendantBytes: 2_048,
      descendantCount: 1,
      id: "root-thread",
      kind: "root",
      name: "Main task",
      parentThreadId: null,
      protected: true,
      sizeBytes: 4_096,
      snapshotAvailable: false,
      subagentType: null,
      updatedAt: "2026-07-27T00:00:00.000Z",
      workspaceName: "Fixture workspace",
    },
    {
      agentNickname: "Review worker",
      agentPath: "review_worker",
      agentRole: "review",
      archived: false,
      descendantBytes: 0,
      descendantCount: 0,
      id: "subagent-thread",
      kind: "subagent",
      name: "Review worker",
      parentThreadId: "root-thread",
      protected: false,
      sizeBytes: 2_048,
      snapshotAvailable: false,
      subagentType: "review",
      updatedAt: "2026-07-27T00:00:00.000Z",
      workspaceName: "Fixture workspace",
    },
  ],
  unknown: { bytes: 0, count: 0 },
};

describe("StorageScreen interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows backend counters while cleanup is running", async () => {
    const planId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const getStorageCleanupProgress = vi
      .fn<RendererApi["getStorageCleanupProgress"]>()
      .mockResolvedValue({
        apiVersion: 1,
        progress: { stage: "deleting", processed: 380, total: 1021 },
      });
    const running = new Promise<Awaited<ReturnType<RendererApi["executeStorageCleanup"]>>>(
      () => undefined,
    );
    installRendererApi({
      getStorageInventory: vi.fn().mockResolvedValue(INVENTORY),
      previewStorageCleanup: vi.fn().mockResolvedValue({
        apiVersion: 1,
        backupBytes: 0,
        bytes: 2_048,
        deleteRootIds: ["subagent-thread"],
        immediateReclaimBytes: 2_048,
        itemCount: 1,
        selectedThreadIds: ["subagent-thread"],
        unknownExcludedCount: 0,
        planId,
      }),
      getStorageCleanupProgress,
      executeStorageCleanup: () => running,
    });
    const user = userEvent.setup();
    render(<StorageScreen />);
    await user.click(await screen.findByRole("button", { name: "Free up space" }));
    await user.click(await screen.findByRole("button", { name: "Delete without recovery" }));
    expect((await screen.findByRole("progressbar")).getAttribute("value")).toBe("380");
    expect(screen.getByText("Processed 380 of 1021 chats")).toBeDefined();
    expect(getStorageCleanupProgress).toHaveBeenCalledWith(planId);
  });

  it("requires a preview before executing a selected subagent cleanup", async () => {
    const getStorageInventory = vi
      .fn<RendererApi["getStorageInventory"]>()
      .mockResolvedValue(INVENTORY);
    const previewStorageCleanup = vi.fn<RendererApi["previewStorageCleanup"]>().mockResolvedValue({
      apiVersion: 1,
      backupBytes: 0,
      bytes: 2_048,
      deleteRootIds: ["subagent-thread"],
      immediateReclaimBytes: 2_048,
      itemCount: 1,
      selectedThreadIds: ["subagent-thread"],
      unknownExcludedCount: 0,
    });
    const executeStorageCleanup = vi.fn<RendererApi["executeStorageCleanup"]>().mockResolvedValue({
      apiVersion: 1,
      outcome: "not-running",
      result: {
        backupId: null,
        deletedBytes: 2_048,
        deletedCount: 1,
        failedThreadIds: [],
      },
    });
    installRendererApi({
      executeStorageCleanup,
      getStorageInventory,
      previewStorageCleanup,
    });

    const user = userEvent.setup();
    render(<StorageScreen />);

    await user.click(await screen.findByRole("button", { name: "Free up space" }));

    await waitFor(() =>
      expect(previewStorageCleanup).toHaveBeenCalledWith({
        backupMode: "none",
        threadIds: ["subagent-thread"],
      }),
    );
    expect(executeStorageCleanup).not.toHaveBeenCalled();
    const execute = await screen.findByRole("button", { name: "Delete without recovery" });
    await user.click(execute);

    await waitFor(() =>
      expect(executeStorageCleanup).toHaveBeenCalledWith({
        backupMode: "none",
        confirmedWithoutBackup: true,
        threadIds: ["subagent-thread"],
      }),
    );
    expect((await screen.findByRole("status")).textContent).toContain("deleted");
    expect(getStorageInventory).toHaveBeenCalledTimes(2);
  });

  it.each([null, "backup-1"])("reports partial cleanup with snapshot ID %s", async (backupId) => {
    installRendererApi({
      getStorageInventory: vi.fn().mockResolvedValue(INVENTORY),
      selectStorageBackupDirectory: vi.fn().mockResolvedValue({
        apiVersion: 1,
        selectionToken: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        displayPath: "/fixture/external",
      }),
      previewStorageCleanup: vi.fn().mockResolvedValue({
        apiVersion: 1,
        backupBytes: backupId === null ? 0 : 2_048,
        bytes: 2_048,
        deleteRootIds: ["subagent-thread"],
        immediateReclaimBytes: 0,
        itemCount: 1,
        selectedThreadIds: ["subagent-thread"],
        unknownExcludedCount: 0,
      }),
      executeStorageCleanup: vi.fn().mockResolvedValue({
        apiVersion: 1,
        outcome: "restarted",
        result: {
          backupId,
          deletedBytes: 0,
          deletedCount: 0,
          failedThreadIds: ["subagent-thread"],
        },
      }),
    });
    const user = userEvent.setup();
    render(<StorageScreen />);
    await user.click(await screen.findByRole("button", { name: "Free up space" }));
    if (backupId !== null) {
      await user.click(await screen.findByRole("button", { name: /Save a copy on another disk/u }));
    }
    await user.click(
      await screen.findByRole("button", {
        name: backupId === null ? "Delete without recovery" : "Clean and restart Codex",
      }),
    );

    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("some items could not be removed");
    expect(status.textContent?.includes("The recovery snapshot was kept.")).toBe(backupId !== null);
  });

  it("blocks a copy that does not fit and requires a new confirmation to delete without it", async () => {
    const directoryToken = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const previewStorageCleanup = vi
      .fn<RendererApi["previewStorageCleanup"]>()
      .mockImplementation((input) =>
        Promise.resolve({
          apiVersion: 1,
          backupBytes: input.backupMode === "recovery-snapshot" ? 2_048 : 0,
          bytes: 2_048,
          deleteRootIds: ["subagent-thread"],
          immediateReclaimBytes: 2_048,
          itemCount: 1,
          selectedThreadIds: ["subagent-thread"],
          unknownExcludedCount: 0,
          ...(input.backupMode === "recovery-snapshot" ? { backupSpaceSufficient: false } : {}),
        }),
      );
    const executeStorageCleanup = vi.fn<RendererApi["executeStorageCleanup"]>();
    installRendererApi({
      getStorageInventory: vi.fn().mockResolvedValue(INVENTORY),
      previewStorageCleanup,
      executeStorageCleanup,
      selectStorageBackupDirectory: vi.fn().mockResolvedValue({
        apiVersion: 1,
        selectionToken: directoryToken,
        displayPath: "/fixture/external",
      }),
    });
    const user = userEvent.setup();
    render(<StorageScreen />);
    await user.click(await screen.findByRole("button", { name: "Free up space" }));
    await user.click(await screen.findByRole("button", { name: /Save a copy on another disk/u }));
    expect(await screen.findByRole("button", { name: "Clean and restart Codex" })).toHaveProperty(
      "disabled",
      true,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("not enough space");
    expect(executeStorageCleanup).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete without a snapshot" }));
    expect(await screen.findByRole("button", { name: "Delete without recovery" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(previewStorageCleanup).toHaveBeenLastCalledWith({
      backupMode: "none",
      threadIds: ["subagent-thread"],
    });
    expect(executeStorageCleanup).not.toHaveBeenCalled();
  });

  it("reports restored chats separately from a failed Codex launch", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    installRendererApi({
      getStorageInventory: vi.fn().mockResolvedValue({
        ...INVENTORY,
        backups: [
          {
            available: true,
            bytes: 4_096,
            createdAt: "2026-07-27T00:00:00.000Z",
            deletable: true,
            id: "backup-1",
            itemCount: 1,
            kind: "cleanup-recovery",
            locationPath: "/fixture/backups/backup-1",
            restorable: true,
          },
        ],
      }),
      restoreStorageBackup: vi.fn().mockResolvedValue({
        apiVersion: 1,
        outcome: "launch-failed",
        result: { backupId: "backup-1", restoredCount: 1, alreadyPresentCount: 0 },
      }),
    });
    const user = userEvent.setup();
    render(<StorageScreen />);
    await user.click(await screen.findByRole("button", { name: /All snapshots/i }));
    await user.click(screen.getByRole("button", { name: "Restore" }));

    expect((await screen.findByRole("status")).textContent).toBe("1 chat was restored.");
    expect((await screen.findByRole("alert")).textContent).toContain("Open it manually");
  });

  it("keeps snapshot details collapsed and deletes all removable snapshots explicitly", async () => {
    const backupInventory: StorageInventoryResponse = {
      ...INVENTORY,
      backupBytes: 4_096,
      backups: [
        {
          available: true,
          bytes: 4_096,
          createdAt: "2026-07-27T00:00:00.000Z",
          deletable: true,
          id: "backup-1",
          itemCount: 1,
          kind: "cleanup-recovery",
          locationPath: "/fixture/backups/backup-1",
          restorable: true,
        },
      ],
    };
    const getStorageInventory = vi
      .fn<RendererApi["getStorageInventory"]>()
      .mockResolvedValue(backupInventory);
    const deleteAllStorageBackups = vi
      .fn<RendererApi["deleteAllStorageBackups"]>()
      .mockResolvedValue({ apiVersion: 1, deletedCount: 1, failedBackupIds: [] });
    installRendererApi({ deleteAllStorageBackups, getStorageInventory });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    const user = userEvent.setup();
    render(<StorageScreen />);

    const accordion = await screen.findByRole("button", { name: /All snapshots/i });
    expect(accordion.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("#storage-backup-list")?.hasAttribute("hidden")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Delete all" }));

    await waitFor(() => expect(deleteAllStorageBackups).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("does not claim history repair is required when snapshot deletion is only unavailable", async () => {
    installRendererApi({
      getStorageInventory: vi.fn().mockResolvedValue({
        ...INVENTORY,
        backups: [
          {
            id: "provider-retag",
            kind: "provider-retag",
            bytes: 4096,
            itemCount: 1,
            createdAt: "2026-07-27T00:00:00.000Z",
            available: true,
            restorable: false,
            deletable: false,
            deleteBlockedReason: "active-operation",
            locationPath: "/fixture/backups/retag",
          },
        ],
      }),
    });
    const user = userEvent.setup();
    render(<StorageScreen />);
    await user.click(await screen.findByRole("button", { name: /All snapshots/i }));
    expect(
      await screen.findByText("Snapshot deletion is unavailable. Refresh and try again."),
    ).toBeTruthy();
    expect(screen.queryByText(/interrupted chat migration/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete snapshot" })).toBeNull();
  });
});
