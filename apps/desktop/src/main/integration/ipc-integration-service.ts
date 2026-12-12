import {
  adoptSessionHistoryRequestSchema,
  activateAutomaticIntegrationRequestSchema,
  activateNativeAccountRequestSchema,
  connectIntegrationRequestSchema,
  disconnectIntegrationRequestSchema,
  integrationMutationResponseSchema,
  integrationModeMutationResponseSchema,
  integrationModeStatusRequestSchema,
  integrationModeStatusResponseSchema,
  nativeSwitchGuardStatusRequestSchema,
  nativeSwitchGuardStatusResponseSchema,
  importNativeAccountRequestSchema,
  resolveNativeCredentialConflictRequestSchema,
  integrationStatusRequestSchema,
  integrationStatusResponseSchema,
  ipcChannels,
  repairIntegrationRequestSchema,
  removeActiveNativeAccountRequestSchema,
  suggestActiveAccountReplacementRequestSchema,
  suggestActiveAccountReplacementResponseSchema,
  restartCodexRequestSchema,
  restartCodexResponseSchema,
  restoreSessionHistoryRequestSchema,
  sessionHistoryStatusRequestSchema,
  sessionHistoryStatusResponseSchema,
  type IntegrationMutationResponse,
  type IntegrationRepairStrategy,
  type IntegrationModeMutationResponse,
  type IntegrationModeStatusResponse,
  type NativeSwitchGuardStatusResponse,
  type IntegrationStatusResponse,
  type RestartCodexResponse,
  type SessionHistoryStatusResponse,
  type SuggestActiveAccountReplacementResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface IntegrationActions {
  status(checkStoppedAction?: true): Promise<IntegrationStatusResponse>;
  connect(allowFileStoreSetup?: true): Promise<IntegrationMutationResponse>;
  disconnect(restoreChats: boolean): Promise<IntegrationMutationResponse>;
  repair(strategy: IntegrationRepairStrategy): Promise<IntegrationMutationResponse>;
  historyStatus(assessRecovery?: true, threadId?: string): Promise<SessionHistoryStatusResponse>;
  adoptSessionHistory(): Promise<RestartCodexResponse>;
  restoreSessionHistory(): Promise<RestartCodexResponse>;
  restartCodex(migrateChats: boolean, threadId?: string): Promise<RestartCodexResponse>;
  modeStatus(): Promise<IntegrationModeStatusResponse>;
  nativeSwitchGuardStatus(): Promise<NativeSwitchGuardStatusResponse>;
  importNativeAccount(): Promise<IntegrationModeMutationResponse>;
  resolveNativeCredentialConflict(input: {
    accountId: string;
    observedAuthSha256: string;
    savedCredentialSha256: string;
    choice: "codex" | "saved";
  }): Promise<IntegrationModeMutationResponse>;
  activateNativeAccount(accountId: string): Promise<IntegrationModeMutationResponse>;
  suggestActiveAccountReplacement(
    accountId: string,
  ): Promise<SuggestActiveAccountReplacementResponse>;
  removeActiveNativeAccount(
    accountId: string,
    replacementAccountId: string | null,
  ): Promise<IntegrationModeMutationResponse>;
  activateAutomaticIntegration(): Promise<IntegrationModeMutationResponse>;
  recoverNativeIntegration(): Promise<IntegrationModeMutationResponse>;
}

export class IpcIntegrationService implements LifecycleService {
  readonly name = "ipc-integration";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: IntegrationActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getIntegrationStatus, async (request) => {
      const { checkStoppedAction } = integrationStatusRequestSchema.parse(request);
      return integrationStatusResponseSchema.parse(
        await (checkStoppedAction ? this.actions.status(true) : this.actions.status()),
      );
    });
    this.endpoint.register(ipcChannels.connectIntegration, async (request) => {
      const { allowFileStoreSetup } = connectIntegrationRequestSchema.parse(request);
      return integrationMutationResponseSchema.parse(
        await (allowFileStoreSetup === true ? this.actions.connect(true) : this.actions.connect()),
      );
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
      const { assessRecovery, threadId } = sessionHistoryStatusRequestSchema.parse(request);
      return sessionHistoryStatusResponseSchema.parse(
        await (threadId !== undefined
          ? this.actions.historyStatus(true, threadId)
          : assessRecovery
            ? this.actions.historyStatus(true)
            : this.actions.historyStatus()),
      );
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
      return restartCodexResponseSchema.parse(
        await this.actions.restartCodex(
          parsed.migrateChats,
          ...(parsed.threadId === undefined ? [] : ([parsed.threadId] as const)),
        ),
      );
    });
    this.endpoint.register(ipcChannels.getIntegrationMode, async (request) => {
      integrationModeStatusRequestSchema.parse(request);
      return integrationModeStatusResponseSchema.parse(await this.actions.modeStatus());
    });
    this.endpoint.register(ipcChannels.getNativeSwitchGuardStatus, async (request) => {
      nativeSwitchGuardStatusRequestSchema.parse(request);
      return nativeSwitchGuardStatusResponseSchema.parse(
        await this.actions.nativeSwitchGuardStatus(),
      );
    });
    this.endpoint.register(ipcChannels.importNativeAccount, async (request) => {
      importNativeAccountRequestSchema.parse(request);
      return integrationModeMutationResponseSchema.parse(await this.actions.importNativeAccount());
    });
    this.endpoint.register(ipcChannels.resolveNativeCredentialConflict, async (request) => {
      const parsed = resolveNativeCredentialConflictRequestSchema.parse(request);
      return integrationModeMutationResponseSchema.parse(
        await this.actions.resolveNativeCredentialConflict(parsed),
      );
    });
    this.endpoint.register(ipcChannels.activateNativeAccount, async (request) => {
      const parsed = activateNativeAccountRequestSchema.parse(request);
      return integrationModeMutationResponseSchema.parse(
        await this.actions.activateNativeAccount(parsed.accountId),
      );
    });
    this.endpoint.register(ipcChannels.suggestActiveAccountReplacement, async (request) => {
      const parsed = suggestActiveAccountReplacementRequestSchema.parse(request);
      return suggestActiveAccountReplacementResponseSchema.parse(
        await this.actions.suggestActiveAccountReplacement(parsed.accountId),
      );
    });
    this.endpoint.register(ipcChannels.removeActiveNativeAccount, async (request) => {
      const parsed = removeActiveNativeAccountRequestSchema.parse(request);
      return integrationModeMutationResponseSchema.parse(
        await this.actions.removeActiveNativeAccount(parsed.accountId, parsed.replacementAccountId),
      );
    });
    this.endpoint.register(ipcChannels.activateAutomaticIntegration, async (request) => {
      activateAutomaticIntegrationRequestSchema.parse(request);
      return integrationModeMutationResponseSchema.parse(
        await this.actions.activateAutomaticIntegration(),
      );
    });
    this.endpoint.register(ipcChannels.recoverNativeIntegration, async (request) => {
      integrationModeStatusRequestSchema.parse(request);
      return integrationModeMutationResponseSchema.parse(
        await this.actions.recoverNativeIntegration(),
      );
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.activateAutomaticIntegration);
    this.endpoint.unregister(ipcChannels.recoverNativeIntegration);
    this.endpoint.unregister(ipcChannels.removeActiveNativeAccount);
    this.endpoint.unregister(ipcChannels.suggestActiveAccountReplacement);
    this.endpoint.unregister(ipcChannels.activateNativeAccount);
    this.endpoint.unregister(ipcChannels.importNativeAccount);
    this.endpoint.unregister(ipcChannels.resolveNativeCredentialConflict);
    this.endpoint.unregister(ipcChannels.getIntegrationMode);
    this.endpoint.unregister(ipcChannels.getNativeSwitchGuardStatus);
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
