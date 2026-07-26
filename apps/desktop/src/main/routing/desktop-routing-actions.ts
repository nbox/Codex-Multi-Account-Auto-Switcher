import {
  accountId,
  EntityNotFoundError,
  type AccountRepository,
  type AutomaticRoutingPolicyRepository,
  type AutomaticRoutingStrategy,
  type Clock,
  type ManualPinRepository,
} from "@codex-switcher/core";
import { IPC_API_VERSION, type RoutingStatusResponse } from "@codex-switcher/shared-ipc";

import type { RoutingActions } from "./ipc-routing-service.js";

export interface DesktopRoutingActionsOptions {
  readonly accounts: AccountRepository;
  readonly manualPins: ManualPinRepository;
  readonly automaticPolicy?: AutomaticRoutingPolicyRepository;
  readonly clock: Clock;
}

export class DesktopRoutingActions implements RoutingActions {
  public constructor(private readonly options: DesktopRoutingActionsOptions) {}

  public async status(): Promise<RoutingStatusResponse> {
    const [globalPinAccountId, automaticPolicy] = await Promise.all([
      this.options.manualPins.getGlobalManualPin(),
      this.options.automaticPolicy?.get() ??
        Promise.resolve({
          strategy: "active-first" as const,
          activeAccountId: null,
          roundRobinCursorAccountId: null,
          updatedAt: "1970-01-01T00:00:00.000Z",
        }),
    ]);
    return {
      apiVersion: IPC_API_VERSION,
      mode: globalPinAccountId === null ? "automatic" : "manual",
      globalPinAccountId,
      automaticStrategy: automaticPolicy.strategy,
      activeAccountId: automaticPolicy.activeAccountId,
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

  public async setAutomaticStrategy(
    strategy: AutomaticRoutingStrategy,
  ): Promise<RoutingStatusResponse> {
    if (this.options.automaticPolicy === undefined) {
      throw new Error("Automatic routing policy repository is unavailable");
    }
    const current = await this.options.automaticPolicy.get();
    await this.options.automaticPolicy.save({
      ...current,
      strategy,
      roundRobinCursorAccountId:
        strategy === "round-robin" ? current.roundRobinCursorAccountId : null,
      updatedAt: this.options.clock.now().toISOString(),
    });
    await this.options.manualPins.setGlobalManualPin(null, this.options.clock.now().toISOString());
    return this.status();
  }
}
