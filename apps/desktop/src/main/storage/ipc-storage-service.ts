import {
  deleteStorageBackupRequestSchema,
  deleteStorageBackupResponseSchema,
  deleteAllStorageBackupsRequestSchema,
  deleteAllStorageBackupsResponseSchema,
  executeStorageCleanupRequestSchema,
  executeStorageCleanupResponseSchema,
  ipcChannels,
  restoreStorageBackupRequestSchema,
  restoreStorageBackupResponseSchema,
  selectStorageBackupDirectoryRequestSchema,
  selectStorageBackupDirectoryResponseSchema,
  storageCleanupPreviewRequestSchema,
  storageCleanupPreviewResponseSchema,
  storageInventoryRequestSchema,
  storageInventoryResponseSchema,
  type DeleteStorageBackupResponse,
  type DeleteAllStorageBackupsResponse,
  type ExecuteStorageCleanupResponse,
  type RestoreStorageBackupResponse,
  type SelectStorageBackupDirectoryResponse,
  type StorageCleanupPreviewResponse,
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
  preview(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectoryToken?: string;
  }): Promise<StorageCleanupPreviewResponse>;
  selectBackupDirectory(): Promise<SelectStorageBackupDirectoryResponse>;
  cleanup(input: {
    readonly preset?: CodexStorageCleanupPreset;
    readonly threadIds?: readonly string[];
    readonly backupMode: CodexStorageBackupMode;
    readonly backupDirectoryToken?: string;
    readonly confirmedWithoutBackup?: true;
  }): Promise<ExecuteStorageCleanupResponse>;
  restore(backupId: string): Promise<RestoreStorageBackupResponse>;
  deleteBackup(backupId: string): Promise<DeleteStorageBackupResponse>;
  deleteAllBackups(): Promise<DeleteAllStorageBackupsResponse>;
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
    this.endpoint.register(ipcChannels.previewStorageCleanup, async (request) => {
      const parsed = storageCleanupPreviewRequestSchema.parse(request);
      return storageCleanupPreviewResponseSchema.parse(
        await this.actions.preview({
          ...(parsed.preset === undefined ? {} : { preset: parsed.preset }),
          ...(parsed.threadIds === undefined ? {} : { threadIds: parsed.threadIds }),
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
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.deleteAllStorageBackups);
    this.endpoint.unregister(ipcChannels.deleteStorageBackup);
    this.endpoint.unregister(ipcChannels.restoreStorageBackup);
    this.endpoint.unregister(ipcChannels.executeStorageCleanup);
    this.endpoint.unregister(ipcChannels.selectStorageBackupDirectory);
    this.endpoint.unregister(ipcChannels.previewStorageCleanup);
    this.endpoint.unregister(ipcChannels.getStorageInventory);
  }
}
