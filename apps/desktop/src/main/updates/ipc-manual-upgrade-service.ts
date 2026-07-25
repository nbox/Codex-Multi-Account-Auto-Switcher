import {
  ipcChannels,
  manualUpgradeRequestSchema,
  manualUpgradeStatusResponseSchema,
  openManualUpgradePageResponseSchema,
  type ManualUpgradeStatusResponse,
  type OpenManualUpgradePageResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface ManualUpgradeActionPort {
  get(): ManualUpgradeStatusResponse;
  check(): Promise<ManualUpgradeStatusResponse>;
  openReleasePage(): Promise<OpenManualUpgradePageResponse>;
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
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.getManualUpgradeStatus);
    this.endpoint.unregister(ipcChannels.checkManualUpgrade);
    this.endpoint.unregister(ipcChannels.openManualUpgradePage);
  }
}
