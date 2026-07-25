import {
  clearGlobalPinRequestSchema,
  ipcChannels,
  routingStatusRequestSchema,
  routingStatusResponseSchema,
  setGlobalPinRequestSchema,
  type RoutingStatusResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface RoutingActions {
  status(): Promise<RoutingStatusResponse>;
  setGlobalPin(accountId: string): Promise<RoutingStatusResponse>;
  clearGlobalPin(): Promise<RoutingStatusResponse>;
}

export class IpcRoutingService implements LifecycleService {
  readonly name = "ipc-routing";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: RoutingActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getRoutingStatus, async (request) => {
      routingStatusRequestSchema.parse(request);
      return routingStatusResponseSchema.parse(await this.actions.status());
    });
    this.endpoint.register(ipcChannels.setGlobalPin, async (request) => {
      const parsed = setGlobalPinRequestSchema.parse(request);
      return routingStatusResponseSchema.parse(await this.actions.setGlobalPin(parsed.accountId));
    });
    this.endpoint.register(ipcChannels.clearGlobalPin, async (request) => {
      clearGlobalPinRequestSchema.parse(request);
      return routingStatusResponseSchema.parse(await this.actions.clearGlobalPin());
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.clearGlobalPin);
    this.endpoint.unregister(ipcChannels.setGlobalPin);
    this.endpoint.unregister(ipcChannels.getRoutingStatus);
  }
}
