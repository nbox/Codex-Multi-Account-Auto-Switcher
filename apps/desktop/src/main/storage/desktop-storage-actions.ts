import { randomUUID } from "node:crypto";

import type {
  CodexStorageBackupMode,
  CodexStorageCleanerService,
  CodexStorageCleanupPreset,
} from "@codex-switcher/codex-integration";
import type {
  DeleteStorageBackupResponse,
  DeleteAllStorageBackupsResponse,
  ExecuteStorageCleanupResponse,
  RestoreStorageBackupResponse,
  SelectStorageBackupDirectoryResponse,
  StorageCleanupPreviewResponse,
  StorageInventoryResponse,
} from "@codex-switcher/shared-ipc";

import type { CodexDesktopRestarter } from "../integration/codex-desktop-restarter.js";
import type { StorageActions } from "./ipc-storage-service.js";

const DIRECTORY_SELECTION_TTL_MS = 15 * 60_000;

export interface DesktopStorageActionsOptions {
  readonly cleaner: Pick<
    CodexStorageCleanerService,
    "inventory" | "preview" | "cleanup" | "restoreBackup" | "deleteBackup"
  >;
  readonly desktopRestarter: Pick<CodexDesktopRestarter, "restartWithCodexStopped">;
  readonly selectBackupDirectory: () => Promise<string | null>;
  readonly now?: () => number;
  readonly randomId?: () => string;
}

interface DirectorySelection {
  readonly directory: string;
  readonly expiresAt: number;
}

export class DesktopStorageActions implements StorageActions {
  readonly #cleaner: DesktopStorageActionsOptions["cleaner"];
  readonly #desktopRestarter: DesktopStorageActionsOptions["desktopRestarter"];
  readonly #selectBackupDirectory: () => Promise<string | null>;
  readonly #now: () => number;
  readonly #randomId: () => string;
  readonly #directorySelections = new Map<string, DirectorySelection>();

  public constructor(options: DesktopStorageActionsOptions) {
    this.#cleaner = options.cleaner;
    this.#desktopRestarter = options.desktopRestarter;
    this.#selectBackupDirectory = options.selectBackupDirectory;
    this.#now = options.now ?? Date.now;
    this.#randomId = options.randomId ?? randomUUID;
  }

  public async inventory(): Promise<StorageInventoryResponse> {
    const inventory = await this.#cleaner.inventory();
    return {
      apiVersion: 1,
      ...inventory,
      threads: [...inventory.threads],
      backups: [...inventory.backups],
    };
  }

  public async preview(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectoryToken?: string;
  }): Promise<StorageCleanupPreviewResponse> {
    const backupDirectory = this.#peekSelection(input.backupDirectoryToken);
    const preview = await this.#cleaner.preview({
      ...(input.preset === undefined ? {} : { preset: input.preset }),
      ...(input.threadIds === undefined ? {} : { threadIds: input.threadIds }),
      backupMode: input.backupMode,
      ...(backupDirectory === undefined ? {} : { backupDirectory }),
    });
    return {
      apiVersion: 1,
      ...preview,
      selectedThreadIds: [...preview.selectedThreadIds],
      deleteRootIds: [...preview.deleteRootIds],
    };
  }

  public async selectBackupDirectory(): Promise<SelectStorageBackupDirectoryResponse> {
    this.#removeExpiredSelections();
    const directory = await this.#selectBackupDirectory();
    if (directory === null) {
      return { apiVersion: 1, selectionToken: null, displayPath: null };
    }
    const selectionToken = this.#randomId();
    this.#directorySelections.set(selectionToken, {
      directory,
      expiresAt: this.#now() + DIRECTORY_SELECTION_TTL_MS,
    });
    return {
      apiVersion: 1,
      selectionToken,
      displayPath: directory,
    };
  }

  public async cleanup(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectoryToken?: string;
    readonly confirmedWithoutBackup?: true;
  }): Promise<ExecuteStorageCleanupResponse> {
    const backupDirectory = this.#consumeSelection(input.backupDirectoryToken);
    let result: Awaited<ReturnType<CodexStorageCleanerService["cleanup"]>> | null = null;
    const outcome = await this.#desktopRestarter.restartWithCodexStopped(async () => {
      result = await this.#cleaner.cleanup({
        ...(input.preset === undefined ? {} : { preset: input.preset }),
        ...(input.threadIds === undefined ? {} : { threadIds: input.threadIds }),
        backupMode: input.backupMode,
        ...(input.confirmedWithoutBackup === undefined
          ? {}
          : { confirmedWithoutBackup: input.confirmedWithoutBackup }),
        confirmed: true,
        ...(backupDirectory === undefined ? {} : { backupDirectory }),
      });
    });
    return { apiVersion: 1, outcome, result };
  }

  public async restore(backupId: string): Promise<RestoreStorageBackupResponse> {
    let result: Awaited<ReturnType<CodexStorageCleanerService["restoreBackup"]>> | null = null;
    const outcome = await this.#desktopRestarter.restartWithCodexStopped(async () => {
      result = await this.#cleaner.restoreBackup(backupId, true);
    });
    return { apiVersion: 1, outcome, result };
  }

  public async deleteBackup(backupId: string): Promise<DeleteStorageBackupResponse> {
    await this.#cleaner.deleteBackup(backupId, true);
    return { apiVersion: 1, deleted: true };
  }

  public async deleteAllBackups(): Promise<DeleteAllStorageBackupsResponse> {
    const inventory = await this.#cleaner.inventory();
    const failedBackupIds: string[] = [];
    let deletedCount = 0;
    for (const backup of inventory.backups) {
      if (!backup.deletable) continue;
      try {
        await this.#cleaner.deleteBackup(backup.id, true);
        deletedCount += 1;
      } catch {
        failedBackupIds.push(backup.id);
      }
    }
    return { apiVersion: 1, deletedCount, failedBackupIds };
  }

  #consumeSelection(token: string | undefined): string | undefined {
    this.#removeExpiredSelections();
    if (token === undefined) return undefined;
    const selection = this.#directorySelections.get(token);
    this.#directorySelections.delete(token);
    if (selection === undefined) {
      throw new Error("The selected recovery snapshot directory has expired");
    }
    return selection.directory;
  }

  #peekSelection(token: string | undefined): string | undefined {
    this.#removeExpiredSelections();
    if (token === undefined) return undefined;
    const selection = this.#directorySelections.get(token);
    if (selection === undefined) {
      throw new Error("The selected recovery snapshot directory has expired");
    }
    return selection.directory;
  }

  #removeExpiredSelections(): void {
    const now = this.#now();
    for (const [token, selection] of this.#directorySelections) {
      if (selection.expiresAt <= now) this.#directorySelections.delete(token);
    }
  }
}
