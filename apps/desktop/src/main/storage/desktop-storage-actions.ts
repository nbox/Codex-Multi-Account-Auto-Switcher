import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";

import type {
  CodexStorageBackupMode,
  CodexStorageCleanerService,
  CodexStorageCleanupPreset,
} from "@codex-switcher/codex-integration";
import type {
  DeleteStorageBackupResponse,
  DeleteAllStorageBackupsResponse,
  ExecuteStorageCleanupResponse,
  LocateStorageBackupResponse,
  MoveStorageBackupResponse,
  RestoreStorageBackupResponse,
  SelectStorageBackupDirectoryResponse,
  StorageCleanupPreviewResponse,
  StorageCleanupProgressResponse,
  StorageInventoryResponse,
} from "@codex-switcher/shared-ipc";

import type { CodexDesktopRestarter } from "../integration/codex-desktop-restarter.js";
import type { StorageActions } from "./ipc-storage-service.js";
import {
  cleanStaleCatalog,
  freeStorageBytes,
  measureCodexProfile,
  staleCatalogSelection,
  type StaleCatalogSelection,
} from "./profile-disk-usage.js";

const DIRECTORY_SELECTION_TTL_MS = 15 * 60_000;
type CleanupProgress = NonNullable<StorageCleanupProgressResponse["progress"]>;
type CleanupDiagnostic = {
  readonly operationId: string;
  readonly durationMs: number;
  readonly stage?: CleanupProgress["stage"];
  readonly outcome?: ExecuteStorageCleanupResponse["outcome"];
  readonly deletedCount?: number;
  readonly failedCount?: number;
  readonly cacheDeletedBytes?: number;
  readonly notRemovedCount?: number;
};
const EMPTY_PREVIEW = {
  selectedThreadIds: [],
  deleteRootIds: [],
  itemCount: 0,
  bytes: 0,
  backupBytes: 0,
  immediateReclaimBytes: 0,
  unknownExcludedCount: 0,
};

export interface DesktopStorageActionsOptions {
  readonly cleaner: Pick<
    CodexStorageCleanerService,
    | "inventory"
    | "preview"
    | "cleanup"
    | "restoreBackup"
    | "deleteBackup"
    | "moveBackup"
    | "locateBackup"
    | "listBackups"
  >;
  readonly codexHome?: string;
  readonly desktopRestarter: Pick<CodexDesktopRestarter, "restartWithCodexStopped">;
  readonly selectBackupDirectory: () => Promise<string | null>;
  readonly now?: () => number;
  readonly randomId?: () => string;
  readonly onCleanupDiagnostic?: (event: CleanupDiagnostic) => void;
}

interface DirectorySelection {
  readonly directory: string;
  readonly expiresAt: number;
}

interface CleanupPlan {
  readonly id: string;
  readonly expiresAt: number;
  readonly backupMode: CodexStorageBackupMode;
  readonly directoryToken?: string;
  readonly threadIds: readonly string[];
  readonly cache: StaleCatalogSelection;
  readonly backupAllowed: boolean;
}

export class DesktopStorageActions implements StorageActions {
  readonly #cleaner: DesktopStorageActionsOptions["cleaner"];
  readonly #desktopRestarter: DesktopStorageActionsOptions["desktopRestarter"];
  readonly #selectBackupDirectory: () => Promise<string | null>;
  readonly #now: () => number;
  readonly #randomId: () => string;
  readonly #directorySelections = new Map<string, DirectorySelection>();
  readonly #codexHome: string | undefined;
  #plan: CleanupPlan | undefined;
  #cleanupProgress: { readonly planId: string; readonly progress: CleanupProgress } | undefined;
  readonly #onCleanupDiagnostic: DesktopStorageActionsOptions["onCleanupDiagnostic"];

  public constructor(options: DesktopStorageActionsOptions) {
    this.#cleaner = options.cleaner;
    this.#desktopRestarter = options.desktopRestarter;
    this.#selectBackupDirectory = options.selectBackupDirectory;
    this.#now = options.now ?? Date.now;
    this.#randomId = options.randomId ?? randomUUID;
    this.#codexHome = options.codexHome;
    this.#onCleanupDiagnostic = options.onCleanupDiagnostic;
  }

  public cleanupProgress(planId: string): StorageCleanupProgressResponse {
    const current = this.#cleanupProgress;
    return { apiVersion: 1, progress: current?.planId === planId ? current.progress : null };
  }

  #logCleanup(event: CleanupDiagnostic): void {
    try {
      this.#onCleanupDiagnostic?.(event);
    } catch {
      /* A diagnostic must not affect cleanup. */
    }
  }

  public async inventory(): Promise<StorageInventoryResponse> {
    const [inventory, diskUsage, cache] = await Promise.all([
      this.#cleaner.inventory(),
      this.#codexHome === undefined
        ? undefined
        : measureCodexProfile(this.#codexHome).catch(() => undefined),
      this.#codexHome === undefined
        ? []
        : staleCatalogSelection(this.#codexHome, this.#now()).catch(() => []),
    ]);
    const { recommendedThreadIds, ...summary } = inventory;
    return {
      apiVersion: 1,
      ...summary,
      threads: [...inventory.threads],
      backups: [...inventory.backups],
      ...(recommendedThreadIds === undefined
        ? {}
        : { recommendedThreadIds: [...recommendedThreadIds] }),
      ...(diskUsage === undefined ? {} : { diskUsage }),
      cleanableCache: {
        count: cache.length,
        bytes: cache.reduce((sum, entry) => sum + entry.allocated, 0),
      },
    };
  }

  public async preview(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectoryToken?: string;
    readonly cleanCache?: boolean;
  }): Promise<StorageCleanupPreviewResponse> {
    const backupDirectory = this.#peekSelection(input.backupDirectoryToken);
    const preview =
      input.preset === undefined && (input.threadIds?.length ?? 0) === 0
        ? EMPTY_PREVIEW
        : await this.#cleaner.preview({
            ...(input.preset === undefined ? {} : { preset: input.preset }),
            ...(input.threadIds === undefined ? {} : { threadIds: input.threadIds }),
            backupMode: input.backupMode,
            ...(backupDirectory === undefined ? {} : { backupDirectory }),
          });
    const home = this.#codexHome;
    const cache =
      input.cleanCache === true && home !== undefined
        ? await staleCatalogSelection(home, this.#now())
        : [];
    const cleanCacheBytes = cache.reduce((sum, entry) => sum + entry.allocated, 0);
    const sourceFreeBytes =
      home === undefined ? undefined : await freeStorageBytes(home).catch(() => undefined);
    const targetFreeBytes =
      backupDirectory === undefined
        ? undefined
        : await freeStorageBytes(backupDirectory).catch(() => undefined);
    const backupOnDifferentVolume =
      backupDirectory === undefined || home === undefined
        ? undefined
        : await Promise.all([stat(home), stat(backupDirectory)])
            .then(([source, target]) => source.dev !== target.dev)
            .catch(() => undefined);
    const backupSpaceSufficient =
      backupDirectory === undefined || preview.backupBytes === 0
        ? undefined
        : targetFreeBytes !== undefined && targetFreeBytes >= preview.backupBytes;
    const planId = this.#randomId();
    this.#plan = {
      id: planId,
      expiresAt: this.#now() + DIRECTORY_SELECTION_TTL_MS,
      backupMode: input.backupMode,
      ...(input.backupDirectoryToken === undefined
        ? {}
        : { directoryToken: input.backupDirectoryToken }),
      threadIds: [...preview.selectedThreadIds],
      cache,
      backupAllowed:
        backupSpaceSufficient !== false &&
        (!("snapshotUnsupportedCount" in preview) || (preview.snapshotUnsupportedCount ?? 0) === 0),
    };
    return {
      apiVersion: 1,
      ...preview,
      selectedThreadIds: [...preview.selectedThreadIds],
      deleteRootIds: [...preview.deleteRootIds],
      planId,
      cleanCacheBytes,
      immediateReclaimBytes: preview.immediateReclaimBytes + cleanCacheBytes,
      ...(sourceFreeBytes === undefined ? {} : { sourceFreeBytes }),
      ...(targetFreeBytes === undefined ? {} : { targetFreeBytes }),
      ...(backupSpaceSufficient === undefined ? {} : { backupSpaceSufficient }),
      ...(backupOnDifferentVolume === undefined ? {} : { backupOnDifferentVolume }),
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
    readonly cleanCache?: boolean;
    readonly planId?: string;
  }): Promise<ExecuteStorageCleanupResponse> {
    if (this.#cleanupProgress !== undefined)
      return { apiVersion: 1, outcome: "busy", result: null };
    const plan = this.#plan;
    const usePlan =
      this.#codexHome !== undefined || input.planId !== undefined || input.cleanCache === true;
    if (input.backupMode === "none" && input.confirmedWithoutBackup !== true) {
      throw new Error("Cleanup without a snapshot requires confirmation");
    }
    if (
      usePlan &&
      (plan === undefined ||
        plan.id !== input.planId ||
        plan.expiresAt <= this.#now() ||
        plan.backupMode !== input.backupMode ||
        plan.directoryToken !== input.backupDirectoryToken ||
        !plan.backupAllowed ||
        (plan.threadIds.length === 0 && plan.cache.length === 0))
    ) {
      throw new Error("The cleanup preview is unavailable. Review cleanup again");
    }
    if (usePlan) this.#plan = undefined;
    const backupDirectory = this.#consumeSelection(input.backupDirectoryToken);
    const home = this.#codexHome;
    let result: ExecuteStorageCleanupResponse["result"] = null;
    const operationId = plan?.id ?? this.#randomId();
    const started = performance.now();
    let stageSince = started;
    const finishStage = () => {
      const stage = this.#cleanupProgress?.progress.stage;
      if (stage !== undefined)
        this.#logCleanup({
          operationId,
          stage,
          durationMs: Math.round(performance.now() - stageSince),
        });
    };
    const report = (progress: CleanupProgress) => {
      if (this.#cleanupProgress?.progress.stage !== progress.stage) {
        finishStage();
        stageSince = performance.now();
      }
      this.#cleanupProgress = { planId: operationId, progress };
    };
    const setStage = (stage: CleanupProgress["stage"]) => report({ stage, processed: 0, total: 0 });
    setStage("closing");
    try {
      const outcome = await this.#desktopRestarter.restartWithCodexStopped(async () => {
        const approved = usePlan ? plan : undefined;
        const chats =
          approved?.threadIds.length === 0
            ? {
                backupId: null,
                deletedCount: 0,
                deletedBytes: 0,
                failedThreadIds: [],
              }
            : await this.#cleaner.cleanup({
                ...(approved === undefined
                  ? {
                      ...(input.preset === undefined ? {} : { preset: input.preset }),
                      ...(input.threadIds === undefined ? {} : { threadIds: input.threadIds }),
                    }
                  : { threadIds: approved.threadIds, expectedThreadIds: approved.threadIds }),
                backupMode: input.backupMode,
                ...(input.confirmedWithoutBackup === undefined
                  ? {}
                  : { confirmedWithoutBackup: input.confirmedWithoutBackup }),
                confirmed: true,
                onProgress: report,
                ...(backupDirectory === undefined ? {} : { backupDirectory }),
              });
        setStage("cache");
        const cache =
          home === undefined || approved === undefined || approved.cache.length === 0
            ? {}
            : await cleanStaleCatalog(home, approved.cache, this.#now()).catch(() => ({
                cacheDeletedBytes: 0,
                cacheFailedCount: approved.cache.length,
              }));
        const freeBytesAfter =
          home === undefined ? undefined : await freeStorageBytes(home).catch(() => undefined);
        result = {
          ...chats,
          failedThreadIds: [...chats.failedThreadIds],
          ...cache,
          ...(freeBytesAfter === undefined ? {} : { freeBytesAfter }),
        };
        setStage("reopening");
      });
      const response: ExecuteStorageCleanupResponse = { apiVersion: 1, outcome, result };
      this.#logCleanup({
        operationId,
        outcome,
        durationMs: Math.round(performance.now() - started),
        deletedCount: response.result?.deletedCount ?? 0,
        failedCount: response.result?.failedThreadIds.length ?? 0,
        cacheDeletedBytes: response.result?.cacheDeletedBytes ?? 0,
        notRemovedCount: Math.max(
          0,
          (plan?.threadIds.length ?? 0) - (response.result?.deletedCount ?? 0),
        ),
      });
      return response;
    } finally {
      finishStage();
      this.#cleanupProgress = undefined;
    }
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
    const backups = await this.#cleaner.listBackups();
    const failedBackupIds: string[] = [];
    let deletedCount = 0;
    for (const backup of backups) {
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

  public async moveBackup(
    backupId: string,
    directoryToken: string,
  ): Promise<MoveStorageBackupResponse> {
    const directory = this.#consumeSelection(directoryToken)!;
    return { apiVersion: 1, moved: true, ...(await this.#cleaner.moveBackup(backupId, directory)) };
  }

  public async locateBackup(directoryToken: string): Promise<LocateStorageBackupResponse> {
    const directory = this.#consumeSelection(directoryToken)!;
    return { apiVersion: 1, backupId: await this.#cleaner.locateBackup(directory) };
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
