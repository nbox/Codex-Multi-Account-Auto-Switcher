import {
  ipcChannels,
  manualUpgradeRequestSchema,
  manualUpgradeStatusResponseSchema,
  openManualUpgradePageResponseSchema,
  setManualUpgradePreferencesRequestSchema,
  type ManualUpgradeStatusResponse,
  type OpenManualUpgradePageResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface ManualUpgradeActionPort {
  get(): ManualUpgradeStatusResponse;
  check(): Promise<ManualUpgradeStatusResponse>;
  openReleasePage(): Promise<OpenManualUpgradePageResponse>;
  setPreferences(input: {
    readonly version: string;
    readonly skipVersion: boolean;
    readonly disableUpdates: boolean;
  }): Promise<ManualUpgradeStatusResponse>;
  openDownload(): Promise<OpenManualUpgradePageResponse>;
}

export class IpcManualUpgradeService implements LifecycleService {
  readonly name = "ipc-manual-upgrade";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: ManualUpgradeActionPort,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getManualUpgradeStatus, (request) => {
      manualUpgradeRequestSchema.parse(request);
      return manualUpgradeStatusResponseSchema.parse(this.actions.get());
    });
    this.endpoint.register(ipcChannels.checkManualUpgrade, async (request) => {
      manualUpgradeRequestSchema.parse(request);
      return manualUpgradeStatusResponseSchema.parse(await this.actions.check());
    });
    this.endpoint.register(ipcChannels.openManualUpgradePage, async (request) => {
      manualUpgradeRequestSchema.parse(request);
      return openManualUpgradePageResponseSchema.parse(await this.actions.openReleasePage());
    });
    this.endpoint.register(ipcChannels.setManualUpgradePreferences, async (request) => {
      const parsed = setManualUpgradePreferencesRequestSchema.parse(request);
      return manualUpgradeStatusResponseSchema.parse(
        await this.actions.setPreferences({
          version: parsed.version,
          skipVersion: parsed.skipVersion,
          disableUpdates: parsed.disableUpdates,
        }),
      );
    });
    this.endpoint.register(ipcChannels.openManualUpgradeDownload, async (request) => {
      manualUpgradeRequestSchema.parse(request);
      return openManualUpgradePageResponseSchema.parse(await this.actions.openDownload());
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.getManualUpgradeStatus);
    this.endpoint.unregister(ipcChannels.checkManualUpgrade);
    this.endpoint.unregister(ipcChannels.openManualUpgradePage);
    this.endpoint.unregister(ipcChannels.setManualUpgradePreferences);
    this.endpoint.unregister(ipcChannels.openManualUpgradeDownload);
  }
}
