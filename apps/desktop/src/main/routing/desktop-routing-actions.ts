import {
  accountId,
  EntityNotFoundError,
  type AccountRepository,
  type Clock,
  type ManualPinRepository,
} from "@codex-switcher/core";
import { IPC_API_VERSION, type RoutingStatusResponse } from "@codex-switcher/shared-ipc";

import type { RoutingActions } from "./ipc-routing-service.js";

export interface DesktopRoutingActionsOptions {
  readonly accounts: AccountRepository;
  readonly manualPins: ManualPinRepository;
  readonly clock: Clock;
}

export class DesktopRoutingActions implements RoutingActions {
  public constructor(private readonly options: DesktopRoutingActionsOptions) {}

  public async status(): Promise<RoutingStatusResponse> {
    const globalPinAccountId = await this.options.manualPins.getGlobalManualPin();
    return {
      apiVersion: IPC_API_VERSION,
      mode: globalPinAccountId === null ? "automatic" : "manual",
      globalPinAccountId,
    };
  }

  public async setGlobalPin(rawAccountId: string): Promise<RoutingStatusResponse> {
    const id = accountId(rawAccountId);
    if ((await this.options.accounts.findById(id)) === null) {
      throw new EntityNotFoundError("Account");
    }
    await this.options.manualPins.setGlobalManualPin(id, this.options.clock.now().toISOString());
    return this.status();
  }

  public async clearGlobalPin(): Promise<RoutingStatusResponse> {
    await this.options.manualPins.setGlobalManualPin(null, this.options.clock.now().toISOString());
    return this.status();
  }
}
