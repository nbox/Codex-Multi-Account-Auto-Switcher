import type { RendererApi } from "@codex-switcher/shared-ipc";

function unavailable(): Promise<never> {
  return Promise.reject(new Error("Renderer API method is not configured for this test"));
}

const defaultApi: RendererApi = {
  activateAutomaticIntegration: unavailable,
  activateNativeAccount: unavailable,
  adoptSessionHistory: unavailable,
  authorizeAccount: unavailable,
  cancelAuthorization: unavailable,
  checkManualUpgrade: unavailable,
  clearUsageHistory: unavailable,
  clearGlobalPin: unavailable,
  connectIntegration: unavailable,
  consumeQuotaReset: unavailable,
  copyAccountEmail: unavailable,
  copyAuthorizationUrl: unavailable,
  deleteStorageBackup: unavailable,
  deleteAllStorageBackups: unavailable,
  disconnectIntegration: unavailable,
  executeStorageCleanup: unavailable,
  exportDiagnosticBundle: unavailable,
  getAppStatus: unavailable,
  getAccountInsights: unavailable,
  getAccountTokenUsage: unavailable,
  getAuthorizationStatus: unavailable,
  getDiagnosticPreview: unavailable,
  getIntegrationMode: unavailable,
  getIntegrationStatus: unavailable,
  importNativeAccount: unavailable,
  getManualUpgradeStatus: unavailable,
  getNotificationPreferences: unavailable,
  getRoutingStatus: unavailable,
  getSessionHistoryStatus: unavailable,
  getStorageInventory: unavailable,
  getSystemPreferences: unavailable,
  getUsageSummary: unavailable,
  getUsageHistoryStatus: unavailable,
  listAccounts: unavailable,
  listCodexVersions: unavailable,
  onUsageChanged: () => () => undefined,
  openManualUpgradePage: unavailable,
  openCodexVersionDownload: unavailable,
  previewStorageCleanup: unavailable,
  recordRendererTrace: unavailable,
  refreshAllQuotas: unavailable,
  refreshQuota: unavailable,
  removeAccount: unavailable,
  removeActiveNativeAccount: unavailable,
  repairIntegration: unavailable,
  restartCodex: unavailable,
  restoreSessionHistory: unavailable,
  restoreStorageBackup: unavailable,
  searchLogs: unavailable,
  selectStorageBackupDirectory: unavailable,
  setAccountEnabled: unavailable,
  setAutomaticRoutingStrategy: unavailable,
  setCompatibilityMode: unavailable,
  setGlobalPin: unavailable,
  setLanguagePreference: unavailable,
  setLaunchAtLogin: unavailable,
  setNotificationQuietMode: unavailable,
  setUsageHistoryBudget: unavailable,
  startAuthorization: unavailable,
  testAccount: unavailable,
};

export function installRendererApi(overrides: Partial<RendererApi>): RendererApi {
  const api: RendererApi = { ...defaultApi, ...overrides };
  Object.defineProperty(window, "codexSwitcher", {
    configurable: true,
    value: api,
  });
  return api;
}
