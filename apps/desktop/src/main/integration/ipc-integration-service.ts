import {
  adoptSessionHistoryRequestSchema,
  connectIntegrationRequestSchema,
  disconnectIntegrationRequestSchema,
  integrationMutationResponseSchema,
  integrationStatusRequestSchema,
  integrationStatusResponseSchema,
  ipcChannels,
  repairIntegrationRequestSchema,
  restartCodexRequestSchema,
  restartCodexResponseSchema,
  restoreSessionHistoryRequestSchema,
  sessionHistoryStatusRequestSchema,
  sessionHistoryStatusResponseSchema,
  type IntegrationMutationResponse,
  type IntegrationStatusResponse,
  type RestartCodexResponse,
  type SessionHistoryStatusResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface IntegrationActions {
  status(): Promise<IntegrationStatusResponse>;
  connect(): Promise<IntegrationMutationResponse>;
  disconnect(restoreChats: true): Promise<IntegrationMutationResponse>;
  repair(strategy: "restore-native" | "reconnect"): Promise<IntegrationMutationResponse>;
  historyStatus(): Promise<SessionHistoryStatusResponse>;
  adoptSessionHistory(): Promise<RestartCodexResponse>;
  restoreSessionHistory(): Promise<RestartCodexResponse>;
  restartCodex(migrateChats: boolean): Promise<RestartCodexResponse>;
}

export class IpcIntegrationService implements LifecycleService {
  readonly name = "ipc-integration";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: IntegrationActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getIntegrationStatus, async (request) => {
      integrationStatusRequestSchema.parse(request);
      return integrationStatusResponseSchema.parse(await this.actions.status());
    });
    this.endpoint.register(ipcChannels.connectIntegration, async (request) => {
      connectIntegrationRequestSchema.parse(request);
      return integrationMutationResponseSchema.parse(await this.actions.connect());
    });
    this.endpoint.register(ipcChannels.disconnectIntegration, async (request) => {
      const parsed = disconnectIntegrationRequestSchema.parse(request);
      return integrationMutationResponseSchema.parse(
        await this.actions.disconnect(parsed.restoreChats),
      );
    });
    this.endpoint.register(ipcChannels.repairIntegration, async (request) => {
      const parsed = repairIntegrationRequestSchema.parse(request);
      return integrationMutationResponseSchema.parse(await this.actions.repair(parsed.strategy));
    });
    this.endpoint.register(ipcChannels.getSessionHistoryStatus, async (request) => {
      sessionHistoryStatusRequestSchema.parse(request);
      return sessionHistoryStatusResponseSchema.parse(await this.actions.historyStatus());
    });
    this.endpoint.register(ipcChannels.adoptSessionHistory, async (request) => {
      adoptSessionHistoryRequestSchema.parse(request);
      return restartCodexResponseSchema.parse(await this.actions.adoptSessionHistory());
    });
    this.endpoint.register(ipcChannels.restoreSessionHistory, async (request) => {
      restoreSessionHistoryRequestSchema.parse(request);
      return restartCodexResponseSchema.parse(await this.actions.restoreSessionHistory());
    });
    this.endpoint.register(ipcChannels.restartCodex, async (request) => {
      const parsed = restartCodexRequestSchema.parse(request);
      return restartCodexResponseSchema.parse(await this.actions.restartCodex(parsed.migrateChats));
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.restartCodex);
    this.endpoint.unregister(ipcChannels.restoreSessionHistory);
    this.endpoint.unregister(ipcChannels.adoptSessionHistory);
    this.endpoint.unregister(ipcChannels.getSessionHistoryStatus);
    this.endpoint.unregister(ipcChannels.repairIntegration);
    this.endpoint.unregister(ipcChannels.disconnectIntegration);
    this.endpoint.unregister(ipcChannels.connectIntegration);
    this.endpoint.unregister(ipcChannels.getIntegrationStatus);
  }
}
