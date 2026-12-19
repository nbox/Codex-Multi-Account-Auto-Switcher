import {
  adoptSessionHistoryRequestSchema,
  activateAutomaticIntegrationRequestSchema,
  activateNativeAccountRequestSchema,
  accountMutationResponseSchema,
  accountInsightsRequestSchema,
  accountInsightsResponseSchema,
  appStatusRequestSchema,
  appStatusResponseSchema,
  quotaRefreshChangedEventSchema,
  findInPageRequestSchema,
  findInPageResponseSchema,
  findInPageResultEventSchema,
  stopFindInPageRequestSchema,
  authorizeAccountRequestSchema,
  authorizeAccountResponseSchema,
  authorizationStatusRequestSchema,
  authorizationStatusResponseSchema,
  cancelAuthorizationRequestSchema,
  cancelAuthorizationResponseSchema,
  copyAuthorizationUrlRequestSchema,
  copyAuthorizationUrlResponseSchema,
  copyAccountEmailRequestSchema,
  copyAccountEmailResponseSchema,
  consumeQuotaResetRequestSchema,
  consumeQuotaResetResponseSchema,
  IPC_API_VERSION,
  ipcChannels,
  listAccountsRequestSchema,
  listAccountsResponseSchema,
  importCredentialFileRequestSchema,
  importCredentialFileResponseSchema,
  rotateAccountTokensRequestSchema,
  rotateAccountTokensResponseSchema,
  removeAccountRequestSchema,
  removeAccountResponseSchema,
  removeActiveNativeAccountRequestSchema,
  suggestActiveAccountReplacementRequestSchema,
  suggestActiveAccountReplacementResponseSchema,
  refreshQuotaRequestSchema,
  refreshQuotaResponseSchema,
  refreshAllQuotasRequestSchema,
  refreshAllQuotasResponseSchema,
  routingStatusRequestSchema,
  routingStatusResponseSchema,
  setAutomaticRoutingStrategyRequestSchema,
  setAutomaticRoutingPreferencesRequestSchema,
  setGlobalPinRequestSchema,
  clearGlobalPinRequestSchema,
  connectIntegrationRequestSchema,
  disconnectIntegrationRequestSchema,
  integrationMutationResponseSchema,
  integrationModeMutationResponseSchema,
  integrationModeStatusRequestSchema,
  integrationModeStatusResponseSchema,
  nativeSwitchGuardStatusRequestSchema,
  nativeSwitchGuardStatusResponseSchema,
  nativeSwitchGuardChangedEventSchema,
  importNativeAccountRequestSchema,
  resolveNativeCredentialConflictRequestSchema,
  integrationStatusRequestSchema,
  integrationStatusResponseSchema,
  storageInventoryRequestSchema,
  storageInventoryResponseSchema,
  storageCleanupPreviewRequestSchema,
  storageCleanupPreviewResponseSchema,
  storageCleanupProgressRequestSchema,
  storageCleanupProgressResponseSchema,
  selectStorageBackupDirectoryRequestSchema,
  selectStorageBackupDirectoryResponseSchema,
  executeStorageCleanupRequestSchema,
  executeStorageCleanupResponseSchema,
  restoreStorageBackupRequestSchema,
  restoreStorageBackupResponseSchema,
  deleteStorageBackupRequestSchema,
  deleteStorageBackupResponseSchema,
  deleteAllStorageBackupsRequestSchema,
  deleteAllStorageBackupsResponseSchema,
  locateStorageBackupRequestSchema,
  locateStorageBackupResponseSchema,
  moveStorageBackupRequestSchema,
  moveStorageBackupResponseSchema,
  manualUpgradeRequestSchema,
  manualUpgradeStatusResponseSchema,
  openManualUpgradePageResponseSchema,
  setManualUpgradePreferencesRequestSchema,
  listCodexVersionsRequestSchema,
  codexVersionsResponseSchema,
  openCodexVersionDownloadRequestSchema,
  openCodexVersionDownloadResponseSchema,
  repairIntegrationRequestSchema,
  restartCodexRequestSchema,
  restartCodexResponseSchema,
  restoreSessionHistoryRequestSchema,
  sessionHistoryStatusRequestSchema,
  sessionHistoryStatusResponseSchema,
  setAccountEnabledRequestSchema,
  setAccountRoutingPriorityRequestSchema,
  testAccountRequestSchema,
  testAccountResponseSchema,
  accountTokenUsageRequestSchema,
  accountTokenUsageResponseSchema,
  usageSummaryRequestSchema,
  usageSummaryResponseSchema,
  usageChangedEventSchema,
  usageHistoryStatusRequestSchema,
  usageHistoryStatusResponseSchema,
  setUsageHistoryBudgetRequestSchema,
  setUsageHistoryBudgetResponseSchema,
  clearUsageHistoryRequestSchema,
  clearUsageHistoryResponseSchema,
  notificationPreferencesRequestSchema,
  notificationPreferencesResponseSchema,
  setNotificationQuietModeRequestSchema,
  setLaunchAtLoginRequestSchema,
  setCompatibilityModeRequestSchema,
  setDetailedLoggingRequestSchema,
  setQuotaPoolOverlayRequestSchema,
  setLanguagePreferenceRequestSchema,
  systemPreferencesRequestSchema,
  systemPreferencesResponseSchema,
  searchLogsRequestSchema,
  searchLogsResponseSchema,
  startAuthorizationResponseSchema,
  diagnosticPreviewRequestSchema,
  diagnosticPreviewResponseSchema,
  exportDiagnosticBundleRequestSchema,
  exportDiagnosticBundleResponseSchema,
  recordRendererTraceRequestSchema,
  recordRendererTraceResponseSchema,
  type RendererTraceSample,
  type RendererApi,
  type AccountRoutingPriority,
  type AutomaticRoutingStrategy,
  type AutomaticRoutingPreferences,
  type UsageHistoryBudgetBytes,
} from "@codex-switcher/shared-ipc";
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

const rendererApi: RendererApi = Object.freeze({
  onFindInPageResult(listener: Parameters<RendererApi["onFindInPageResult"]>[0]) {
    const handler = (_event: IpcRendererEvent, payload: unknown) => {
      const parsed = findInPageResultEventSchema.safeParse(payload);
      if (!parsed.success) return;
      try {
        listener(parsed.data);
      } catch {
        // A search observer must not affect renderer IPC handling.
      }
    };
    ipcRenderer.on(ipcChannels.findInPageResult, handler);
    return () => ipcRenderer.removeListener(ipcChannels.findInPageResult, handler);
  },
  onQuotaRefreshChanged(listener: () => void) {
    const handler = (_event: IpcRendererEvent, payload: unknown) => {
      if (!quotaRefreshChangedEventSchema.safeParse(payload).success) return;
      try {
        listener();
      } catch {
        // A state-only observer must not affect quota work.
      }
    };
    ipcRenderer.on(ipcChannels.quotaRefreshChanged, handler);
    return () => ipcRenderer.removeListener(ipcChannels.quotaRefreshChanged, handler);
  },
  async getAppStatus() {
    const request = appStatusRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getAppStatus, request);
    return appStatusResponseSchema.parse(response);
  },
  async listAccounts() {
    const request = listAccountsRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.listAccounts, request);
    return listAccountsResponseSchema.parse(response);
  },
  async importCredentialFile() {
    const request = importCredentialFileRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.importCredentialFile, request);
    return importCredentialFileResponseSchema.parse(response);
  },
  async rotateAccountTokens(accountId: string) {
    const request = rotateAccountTokensRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.rotateAccountTokens, request);
    return rotateAccountTokensResponseSchema.parse(response);
  },
  async getAccountInsights(accountId: string) {
    const request = accountInsightsRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getAccountInsights, request);
    return accountInsightsResponseSchema.parse(response);
  },
  async authorizeAccount(targetAccountId?: string) {
    const request = authorizeAccountRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...(targetAccountId === undefined ? {} : { targetAccountId }),
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.authorizeAccount, request);
    return authorizeAccountResponseSchema.parse(response);
  },
  async startAuthorization(targetAccountId?: string) {
    const request = authorizeAccountRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...(targetAccountId === undefined ? {} : { targetAccountId }),
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.startAuthorization, request);
    return startAuthorizationResponseSchema.parse(response);
  },
  async getAuthorizationStatus(flowId: string) {
    const request = authorizationStatusRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      flowId,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getAuthorizationStatus, request);
    return authorizationStatusResponseSchema.parse(response);
  },
  async cancelAuthorization(flowId: string) {
    const request = cancelAuthorizationRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      flowId,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.cancelAuthorization, request);
    return cancelAuthorizationResponseSchema.parse(response);
  },
  async copyAuthorizationUrl(flowId: string) {
    const request = copyAuthorizationUrlRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      flowId,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.copyAuthorizationUrl, request);
    return copyAuthorizationUrlResponseSchema.parse(response);
  },
  async copyAccountEmail(accountId: string) {
    const request = copyAccountEmailRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.copyAccountEmail, request);
    return copyAccountEmailResponseSchema.parse(response);
  },
  async setAccountEnabled(accountId: string, enabled: boolean) {
    const request = setAccountEnabledRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
      enabled,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.setAccountEnabled, request);
    return accountMutationResponseSchema.parse(response);
  },
  async setAccountRoutingPriority(accountId: string, routingPriority: AccountRoutingPriority) {
    const request = setAccountRoutingPriorityRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
      routingPriority,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.setAccountRoutingPriority,
      request,
    );
    return accountMutationResponseSchema.parse(response);
  },
  async testAccount(accountId: string) {
    const request = testAccountRequestSchema.parse({ apiVersion: IPC_API_VERSION, accountId });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.testAccount, request);
    return testAccountResponseSchema.parse(response);
  },
  async refreshQuota(accountId: string, trigger?: "manual" | "tray-open" | "window-focus") {
    const request = refreshQuotaRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
      ...(trigger === undefined ? {} : { trigger }),
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.refreshQuota, request);
    return refreshQuotaResponseSchema.parse(response);
  },
  async refreshAllQuotas() {
    const request = refreshAllQuotasRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.refreshAllQuotas, request);
    return refreshAllQuotasResponseSchema.parse(response);
  },
  async consumeQuotaReset(accountId: string) {
    const request = consumeQuotaResetRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.consumeQuotaReset, request);
    return consumeQuotaResetResponseSchema.parse(response);
  },
  async removeAccount(accountId: string) {
    const request = removeAccountRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.removeAccount, request);
    return removeAccountResponseSchema.parse(response);
  },
  async getRoutingStatus() {
    const request = routingStatusRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getRoutingStatus, request);
    return routingStatusResponseSchema.parse(response);
  },
  async setGlobalPin(accountId: string) {
    const request = setGlobalPinRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.setGlobalPin, request);
    return routingStatusResponseSchema.parse(response);
  },
  async clearGlobalPin() {
    const request = clearGlobalPinRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.clearGlobalPin, request);
    return routingStatusResponseSchema.parse(response);
  },
  async setAutomaticRoutingStrategy(strategy: AutomaticRoutingStrategy) {
    const request = setAutomaticRoutingStrategyRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      strategy,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.setAutomaticRoutingStrategy,
      request,
    );
    return routingStatusResponseSchema.parse(response);
  },
  async setAutomaticRoutingPreferences(preferences: AutomaticRoutingPreferences) {
    const request = setAutomaticRoutingPreferencesRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...preferences,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.setAutomaticRoutingPreferences,
      request,
    );
    return routingStatusResponseSchema.parse(response);
  },
  async getIntegrationStatus(checkStoppedAction?: true) {
    const request = integrationStatusRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...(checkStoppedAction === undefined ? {} : { checkStoppedAction }),
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getIntegrationStatus, request);
    return integrationStatusResponseSchema.parse(response);
  },
  async connectIntegration(consent: true, allowFileStoreSetup?: true) {
    const request = connectIntegrationRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      consent,
      ...(allowFileStoreSetup === undefined ? {} : { allowFileStoreSetup }),
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.connectIntegration, request);
    return integrationMutationResponseSchema.parse(response);
  },
  async disconnectIntegration(restoreChats = false) {
    const request = disconnectIntegrationRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      restoreChats,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.disconnectIntegration, request);
    return integrationMutationResponseSchema.parse(response);
  },
  async repairIntegration(strategy: Parameters<RendererApi["repairIntegration"]>[0]) {
    const request = repairIntegrationRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      strategy,
      ...(strategy === "restore-native" ? {} : { consent: true }),
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.repairIntegration, request);
    return integrationMutationResponseSchema.parse(response);
  },
  async getSessionHistoryStatus(assessRecovery?: true, threadId?: string) {
    const request = sessionHistoryStatusRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...(assessRecovery === undefined ? {} : { assessRecovery }),
      ...(threadId === undefined ? {} : { threadId }),
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.getSessionHistoryStatus,
      request,
    );
    return sessionHistoryStatusResponseSchema.parse(response);
  },
  async adoptSessionHistory() {
    const request = adoptSessionHistoryRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.adoptSessionHistory, request);
    return restartCodexResponseSchema.parse(response);
  },
  async restoreSessionHistory() {
    const request = restoreSessionHistoryRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.restoreSessionHistory, request);
    return restartCodexResponseSchema.parse(response);
  },
  async restartCodex(migrateChats: boolean, threadId?: string) {
    const request = restartCodexRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      migrateChats,
      ...(threadId === undefined ? {} : { threadId }),
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.restartCodex, request);
    return restartCodexResponseSchema.parse(response);
  },
  async getIntegrationMode() {
    const request = integrationModeStatusRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getIntegrationMode, request);
    return integrationModeStatusResponseSchema.parse(response);
  },
  async getNativeSwitchGuardStatus() {
    const request = nativeSwitchGuardStatusRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.getNativeSwitchGuardStatus,
      request,
    );
    return nativeSwitchGuardStatusResponseSchema.parse(response);
  },
  onNativeSwitchGuardChanged(listener: () => void) {
    const handler = (_event: IpcRendererEvent, payload: unknown) => {
      if (!nativeSwitchGuardChangedEventSchema.safeParse(payload).success) return;
      try {
        listener();
      } catch {
        // A renderer listener cannot affect the isolated preload event boundary.
      }
    };
    ipcRenderer.on(ipcChannels.nativeSwitchGuardChanged, handler);
    return () => ipcRenderer.removeListener(ipcChannels.nativeSwitchGuardChanged, handler);
  },
  async importNativeAccount() {
    const request = importNativeAccountRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.importNativeAccount, request);
    return integrationModeMutationResponseSchema.parse(response);
  },
  async resolveNativeCredentialConflict(input: {
    accountId: string;
    observedAuthSha256: string;
    savedCredentialSha256: string;
    choice: "codex" | "saved";
  }) {
    const request = resolveNativeCredentialConflictRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...input,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.resolveNativeCredentialConflict,
      request,
    );
    return integrationModeMutationResponseSchema.parse(response);
  },
  async activateNativeAccount(accountId: string) {
    const request = activateNativeAccountRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.activateNativeAccount, request);
    return integrationModeMutationResponseSchema.parse(response);
  },
  async suggestActiveAccountReplacement(accountId: string) {
    const request = suggestActiveAccountReplacementRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.suggestActiveAccountReplacement,
      request,
    );
    return suggestActiveAccountReplacementResponseSchema.parse(response);
  },
  async removeActiveNativeAccount(accountId: string, replacementAccountId: string | null) {
    const request = removeActiveNativeAccountRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      accountId,
      replacementAccountId,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.removeActiveNativeAccount,
      request,
    );
    return integrationModeMutationResponseSchema.parse(response);
  },
  async activateAutomaticIntegration() {
    const request = activateAutomaticIntegrationRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.activateAutomaticIntegration,
      request,
    );
    return integrationModeMutationResponseSchema.parse(response);
  },
  async recoverNativeIntegration() {
    const request = integrationModeStatusRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.recoverNativeIntegration,
      request,
    );
    return integrationModeMutationResponseSchema.parse(response);
  },
  async getStorageInventory() {
    const request = storageInventoryRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getStorageInventory, request);
    return storageInventoryResponseSchema.parse(response);
  },
  async getStorageCleanupProgress(planId: string) {
    const request = storageCleanupProgressRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      planId,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.getStorageCleanupProgress,
      request,
    );
    return storageCleanupProgressResponseSchema.parse(response);
  },
  async previewStorageCleanup(input: {
    readonly preset?: "subagents" | "archived" | "subagents-and-archived";
    readonly threadIds?: readonly string[];
    readonly backupMode: "recovery-snapshot" | "none";
    readonly backupDirectoryToken?: string;
  }) {
    const request = storageCleanupPreviewRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...input,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.previewStorageCleanup, request);
    return storageCleanupPreviewResponseSchema.parse(response);
  },
  async selectStorageBackupDirectory() {
    const request = selectStorageBackupDirectoryRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.selectStorageBackupDirectory,
      request,
    );
    return selectStorageBackupDirectoryResponseSchema.parse(response);
  },
  async executeStorageCleanup(input: {
    readonly preset?: "subagents" | "archived" | "subagents-and-archived";
    readonly threadIds?: readonly string[];
    readonly backupMode: "recovery-snapshot" | "none";
    readonly backupDirectoryToken?: string;
    readonly confirmedWithoutBackup?: true;
  }) {
    const request = executeStorageCleanupRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...input,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.executeStorageCleanup, request);
    return executeStorageCleanupResponseSchema.parse(response);
  },
  async restoreStorageBackup(backupId: string) {
    const request = restoreStorageBackupRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      backupId,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.restoreStorageBackup, request);
    return restoreStorageBackupResponseSchema.parse(response);
  },
  async deleteStorageBackup(backupId: string) {
    const request = deleteStorageBackupRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      backupId,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.deleteStorageBackup, request);
    return deleteStorageBackupResponseSchema.parse(response);
  },
  async deleteAllStorageBackups() {
    const request = deleteAllStorageBackupsRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.deleteAllStorageBackups,
      request,
    );
    return deleteAllStorageBackupsResponseSchema.parse(response);
  },
  async moveStorageBackup(input: {
    readonly backupId: string;
    readonly backupDirectoryToken: string;
  }) {
    const request = moveStorageBackupRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      ...input,
      confirmed: true,
    });
    return moveStorageBackupResponseSchema.parse(
      await ipcRenderer.invoke(ipcChannels.moveStorageBackup, request),
    );
  },
  async locateStorageBackup(backupDirectoryToken: string) {
    const request = locateStorageBackupRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      backupDirectoryToken,
    });
    return locateStorageBackupResponseSchema.parse(
      await ipcRenderer.invoke(ipcChannels.locateStorageBackup, request),
    );
  },
  async getUsageSummary(startAt: string, endAt: string) {
    const request = usageSummaryRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      startAt,
      endAt,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getUsageSummary, request);
    return usageSummaryResponseSchema.parse(response);
  },
  async getAccountTokenUsage(startDate: string, endDate: string, bypassCache?: boolean) {
    const request = accountTokenUsageRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      startDate,
      endDate,
      ...(bypassCache === undefined ? {} : { bypassCache }),
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getAccountTokenUsage, request);
    return accountTokenUsageResponseSchema.parse(response);
  },
  async getUsageHistoryStatus() {
    const request = usageHistoryStatusRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getUsageHistoryStatus, request);
    return usageHistoryStatusResponseSchema.parse(response);
  },
  async setUsageHistoryBudget(budgetBytes: UsageHistoryBudgetBytes) {
    const request = setUsageHistoryBudgetRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      budgetBytes,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.setUsageHistoryBudget, request);
    return setUsageHistoryBudgetResponseSchema.parse(response);
  },
  async clearUsageHistory() {
    const request = clearUsageHistoryRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      confirmed: true,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.clearUsageHistory, request);
    return clearUsageHistoryResponseSchema.parse(response);
  },
  onUsageChanged(listener: () => void) {
    const handler = (_event: IpcRendererEvent, payload: unknown) => {
      if (!usageChangedEventSchema.safeParse(payload).success) return;
      try {
        listener();
      } catch {
        // A renderer listener cannot affect the isolated preload event boundary.
      }
    };
    ipcRenderer.on(ipcChannels.usageChanged, handler);
    return () => ipcRenderer.removeListener(ipcChannels.usageChanged, handler);
  },
  async getNotificationPreferences() {
    const request = notificationPreferencesRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.getNotificationPreferences,
      request,
    );
    return notificationPreferencesResponseSchema.parse(response);
  },
  async setNotificationQuietMode(enabled: boolean) {
    const request = setNotificationQuietModeRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      quietMode: enabled,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.setNotificationQuietMode,
      request,
    );
    return notificationPreferencesResponseSchema.parse(response);
  },
  async getSystemPreferences() {
    const request = systemPreferencesRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getSystemPreferences, request);
    return systemPreferencesResponseSchema.parse(response);
  },
  async setLaunchAtLogin(enabled: boolean) {
    const request = setLaunchAtLoginRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      enabled,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.setLaunchAtLogin, request);
    return systemPreferencesResponseSchema.parse(response);
  },
  async setCompatibilityMode(mode: "standard" | "compatibility") {
    const request = setCompatibilityModeRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      mode,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.setCompatibilityMode, request);
    return systemPreferencesResponseSchema.parse(response);
  },
  async setDetailedLogging(enabled: boolean) {
    const request = setDetailedLoggingRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      enabled,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.setDetailedLogging, request);
    return systemPreferencesResponseSchema.parse(response);
  },
  async setQuotaPoolOverlay(enabled: boolean) {
    const request = setQuotaPoolOverlayRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      enabled,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.setQuotaPoolOverlay, request);
    return systemPreferencesResponseSchema.parse(response);
  },
  async setLanguagePreference(
    preference:
      "system" | "en" | "ru" | "zh-Hans" | "es" | "de" | "fr" | "pt-BR" | "hi" | "ja" | "ko",
  ) {
    const request = setLanguagePreferenceRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      preference,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.setLanguagePreference, request);
    return systemPreferencesResponseSchema.parse(response);
  },
  async getManualUpgradeStatus() {
    const request = manualUpgradeRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getManualUpgradeStatus, request);
    return manualUpgradeStatusResponseSchema.parse(response);
  },
  async checkManualUpgrade() {
    const request = manualUpgradeRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.checkManualUpgrade, request);
    return manualUpgradeStatusResponseSchema.parse(response);
  },
  async openManualUpgradePage() {
    const request = manualUpgradeRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.openManualUpgradePage, request);
    return openManualUpgradePageResponseSchema.parse(response);
  },
  async setManualUpgradePreferences(
    version: string,
    skipVersion: boolean,
    disableUpdates: boolean,
  ) {
    const request = setManualUpgradePreferencesRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      version,
      skipVersion,
      disableUpdates,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.setManualUpgradePreferences,
      request,
    );
    return manualUpgradeStatusResponseSchema.parse(response);
  },
  async openManualUpgradeDownload() {
    const request = manualUpgradeRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.openManualUpgradeDownload,
      request,
    );
    return openManualUpgradePageResponseSchema.parse(response);
  },
  async findInPage(text: string, forward = true, findNext = true) {
    const request = findInPageRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      text,
      forward,
      findNext,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.findInPage, request);
    return findInPageResponseSchema.parse(response);
  },
  async stopFindInPage() {
    const request = stopFindInPageRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    await ipcRenderer.invoke(ipcChannels.stopFindInPage, request);
  },
  async listCodexVersions(forceRefresh = false) {
    const request = listCodexVersionsRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      forceRefresh,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.listCodexVersions, request);
    return codexVersionsResponseSchema.parse(response);
  },
  async openCodexVersionDownload(version: string) {
    const request = openCodexVersionDownloadRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      version,
    });
    const response: unknown = await ipcRenderer.invoke(
      ipcChannels.openCodexVersionDownload,
      request,
    );
    return openCodexVersionDownloadResponseSchema.parse(response);
  },
  async searchLogs(query: string) {
    const request = searchLogsRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      query,
      limit: 100,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.searchLogs, request);
    return searchLogsResponseSchema.parse(response);
  },
  async recordRendererTrace(samples: readonly RendererTraceSample[]) {
    const request = recordRendererTraceRequestSchema.parse({
      apiVersion: IPC_API_VERSION,
      samples,
    });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.recordRendererTrace, request);
    return recordRendererTraceResponseSchema.parse(response);
  },
  async getDiagnosticPreview() {
    const request = diagnosticPreviewRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.getDiagnosticPreview, request);
    return diagnosticPreviewResponseSchema.parse(response);
  },
  async exportDiagnosticBundle() {
    const request = exportDiagnosticBundleRequestSchema.parse({ apiVersion: IPC_API_VERSION });
    const response: unknown = await ipcRenderer.invoke(ipcChannels.exportDiagnosticBundle, request);
    return exportDiagnosticBundleResponseSchema.parse(response);
  },
});

contextBridge.exposeInMainWorld("codexSwitcher", rendererApi);
