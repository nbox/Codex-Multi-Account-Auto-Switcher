import {
  deleteStorageBackupRequestSchema,
  deleteStorageBackupResponseSchema,
  deleteAllStorageBackupsRequestSchema,
  deleteAllStorageBackupsResponseSchema,
  executeStorageCleanupRequestSchema,
  executeStorageCleanupResponseSchema,
  ipcChannels,
  locateStorageBackupRequestSchema,
  locateStorageBackupResponseSchema,
  moveStorageBackupRequestSchema,
  moveStorageBackupResponseSchema,
  restoreStorageBackupRequestSchema,
  restoreStorageBackupResponseSchema,
  selectStorageBackupDirectoryRequestSchema,
  selectStorageBackupDirectoryResponseSchema,
  storageCleanupPreviewRequestSchema,
  storageCleanupPreviewResponseSchema,
  storageCleanupProgressRequestSchema,
  storageCleanupProgressResponseSchema,
  storageInventoryRequestSchema,
  storageInventoryResponseSchema,
  type DeleteStorageBackupResponse,
  type DeleteAllStorageBackupsResponse,
  type ExecuteStorageCleanupResponse,
  type LocateStorageBackupResponse,
  type MoveStorageBackupResponse,
  type RestoreStorageBackupResponse,
  type SelectStorageBackupDirectoryResponse,
  type StorageCleanupPreviewResponse,
  type StorageCleanupProgressResponse,
  type StorageInventoryResponse,
} from "@codex-switcher/shared-ipc";

import type {
  CodexStorageBackupMode,
  CodexStorageCleanupPreset,
} from "@codex-switcher/codex-integration";
import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface StorageActions {
  inventory(): Promise<StorageInventoryResponse>;
  cleanupProgress(planId: string): StorageCleanupProgressResponse;
  preview(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectoryToken?: string;
    readonly cleanCache?: boolean;
  }): Promise<StorageCleanupPreviewResponse>;
  selectBackupDirectory(): Promise<SelectStorageBackupDirectoryResponse>;
  cleanup(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectoryToken?: string;
    readonly confirmedWithoutBackup?: true;
    readonly cleanCache?: boolean;
    readonly planId?: string;
  }): Promise<ExecuteStorageCleanupResponse>;
  restore(backupId: string): Promise<RestoreStorageBackupResponse>;
  deleteBackup(backupId: string): Promise<DeleteStorageBackupResponse>;
  deleteAllBackups(): Promise<DeleteAllStorageBackupsResponse>;
  moveBackup(backupId: string, directoryToken: string): Promise<MoveStorageBackupResponse>;
  locateBackup(directoryToken: string): Promise<LocateStorageBackupResponse>;
}

export class IpcStorageService implements LifecycleService {
  readonly name = "ipc-storage-cleaner";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: StorageActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getStorageInventory, async (request) => {
      storageInventoryRequestSchema.parse(request);
      return storageInventoryResponseSchema.parse(await this.actions.inventory());
    });
    this.endpoint.register(ipcChannels.getStorageCleanupProgress, (request) => {
      const { planId } = storageCleanupProgressRequestSchema.parse(request);
      return Promise.resolve(
        storageCleanupProgressResponseSchema.parse(this.actions.cleanupProgress(planId)),
      );
    });
    this.endpoint.register(ipcChannels.previewStorageCleanup, async (request) => {
      const parsed = storageCleanupPreviewRequestSchema.parse(request);
      return storageCleanupPreviewResponseSchema.parse(
        await this.actions.preview({
          ...(parsed.preset === undefined ? {} : { preset: parsed.preset }),
          ...(parsed.threadIds === undefined ? {} : { threadIds: parsed.threadIds }),
          ...(parsed.cleanCache === undefined ? {} : { cleanCache: parsed.cleanCache }),
          backupMode: parsed.backupMode,
          ...(parsed.backupDirectoryToken === undefined
            ? {}
            : { backupDirectoryToken: parsed.backupDirectoryToken }),
        }),
      );
    });
    this.endpoint.register(ipcChannels.selectStorageBackupDirectory, async (request) => {
      selectStorageBackupDirectoryRequestSchema.parse(request);
      return selectStorageBackupDirectoryResponseSchema.parse(
        await this.actions.selectBackupDirectory(),
      );
    });
    this.endpoint.register(ipcChannels.executeStorageCleanup, async (request) => {
      const parsed = executeStorageCleanupRequestSchema.parse(request);
      return executeStorageCleanupResponseSchema.parse(
        await this.actions.cleanup({
          ...(parsed.preset === undefined ? {} : { preset: parsed.preset }),
          ...(parsed.threadIds === undefined ? {} : { threadIds: parsed.threadIds }),
          ...(parsed.cleanCache === undefined ? {} : { cleanCache: parsed.cleanCache }),
          ...(parsed.planId === undefined ? {} : { planId: parsed.planId }),
          backupMode: parsed.backupMode,
          ...(parsed.backupDirectoryToken === undefined
            ? {}
            : { backupDirectoryToken: parsed.backupDirectoryToken }),
          ...(parsed.confirmedWithoutBackup === undefined
            ? {}
            : { confirmedWithoutBackup: parsed.confirmedWithoutBackup }),
        }),
      );
    });
    this.endpoint.register(ipcChannels.restoreStorageBackup, async (request) => {
      const parsed = restoreStorageBackupRequestSchema.parse(request);
      return restoreStorageBackupResponseSchema.parse(await this.actions.restore(parsed.backupId));
    });
    this.endpoint.register(ipcChannels.deleteStorageBackup, async (request) => {
      const parsed = deleteStorageBackupRequestSchema.parse(request);
      return deleteStorageBackupResponseSchema.parse(
        await this.actions.deleteBackup(parsed.backupId),
      );
    });
    this.endpoint.register(ipcChannels.deleteAllStorageBackups, async (request) => {
      deleteAllStorageBackupsRequestSchema.parse(request);
      return deleteAllStorageBackupsResponseSchema.parse(await this.actions.deleteAllBackups());
    });
    this.endpoint.register(ipcChannels.moveStorageBackup, async (request) => {
      const parsed = moveStorageBackupRequestSchema.parse(request);
      return moveStorageBackupResponseSchema.parse(
        await this.actions.moveBackup(parsed.backupId, parsed.backupDirectoryToken),
      );
    });
    this.endpoint.register(ipcChannels.locateStorageBackup, async (request) => {
      const parsed = locateStorageBackupRequestSchema.parse(request);
      return locateStorageBackupResponseSchema.parse(
        await this.actions.locateBackup(parsed.backupDirectoryToken),
      );
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.locateStorageBackup);
    this.endpoint.unregister(ipcChannels.moveStorageBackup);
    this.endpoint.unregister(ipcChannels.deleteAllStorageBackups);
    this.endpoint.unregister(ipcChannels.deleteStorageBackup);
    this.endpoint.unregister(ipcChannels.restoreStorageBackup);
    this.endpoint.unregister(ipcChannels.executeStorageCleanup);
    this.endpoint.unregister(ipcChannels.getStorageCleanupProgress);
    this.endpoint.unregister(ipcChannels.selectStorageBackupDirectory);
    this.endpoint.unregister(ipcChannels.previewStorageCleanup);
    this.endpoint.unregister(ipcChannels.getStorageInventory);
  }
}
