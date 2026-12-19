import type { AppStatusResponse } from "@codex-switcher/shared-ipc";
import type { LoopbackServerStatus } from "@codex-switcher/router";

import { IpcStatusService, type AppStatusProvider } from "./ipc-status-service.js";
import { IpcAccountsService, type AccountActions } from "../accounts/ipc-accounts-service.js";
import { IpcRoutingService, type RoutingActions } from "../routing/ipc-routing-service.js";
import { IpcUsageService, type UsageActions } from "../usage/ipc-usage-service.js";
import {
  IpcNotificationService,
  type NotificationPreferencesActions,
} from "../notifications/ipc-notification-service.js";
import { IpcLogService, type LogActions } from "../diagnostics/ipc-log-service.js";
import {
  IpcDiagnosticPreviewService,
  type DiagnosticPreviewActions,
} from "../diagnostics/ipc-diagnostic-preview-service.js";
import {
  IpcIntegrationService,
  type IntegrationActions,
} from "../integration/ipc-integration-service.js";
import {
  IpcSystemPreferencesService,
  type SystemPreferencesActions,
} from "../settings/ipc-system-preferences-service.js";
import {
  IpcManualUpgradeService,
  type ManualUpgradeActionPort,
} from "../updates/ipc-manual-upgrade-service.js";
import {
  IpcCodexVersionService,
  type CodexVersionActionPort,
} from "../updates/ipc-codex-version-service.js";
import { IpcStorageService, type StorageActions } from "../storage/ipc-storage-service.js";
import {
  IpcFindInPageService,
  type FindInPageActions,
} from "../search/ipc-find-in-page-service.js";
import type { IpcEndpoint } from "./ipc-endpoint.js";
import { ServiceLifecycle, type LifecycleService } from "./service-lifecycle.js";

export interface DesktopApplication {
  readonly lifecycle: ServiceLifecycle;
}

export interface DesktopApplicationDependencies {
  readonly appVersion: string;
  readonly ipcEndpoint: IpcEndpoint;
  readonly platform: NodeJS.Platform;
  readonly router: LifecycleService & {
    readonly status: LoopbackServerStatus;
    readonly recoveries?: AppStatusResponse["recoveries"];
    readonly lastRecoveryStop?: AppStatusResponse["lastRecoveryStop"];
  };
  readonly createTrayService: (getStatus: AppStatusProvider) => LifecycleService;
  readonly accountActions: AccountActions;
  readonly routingActions: RoutingActions;
  readonly usageActions: UsageActions;
  readonly resetNotifications: LifecycleService;
  readonly accountSwitchNotifications: LifecycleService;
  readonly notificationActions: NotificationPreferencesActions;
  readonly systemPreferencesActions: SystemPreferencesActions;
  readonly manualUpgradeActions: ManualUpgradeActionPort;
  readonly codexVersionActions: CodexVersionActionPort;
  readonly storageActions: StorageActions;
  readonly findInPageActions: FindInPageActions;
  readonly logActions: LogActions;
  readonly diagnosticPreviewActions: DiagnosticPreviewActions;
  readonly developmentTrace: LifecycleService;
  readonly integrationActions: IntegrationActions;
  readonly accountRuntime: LifecycleService;
  readonly quotaPoolOverlay: LifecycleService;
}

export function createDesktopApplication(
  dependencies: DesktopApplicationDependencies,
): DesktopApplication {
  const getStatus: AppStatusProvider = () =>
    createStatus(dependencies.appVersion, dependencies.platform, dependencies.router);
  const statusService = new IpcStatusService(dependencies.ipcEndpoint, getStatus);
  const accountsService = new IpcAccountsService(
    dependencies.ipcEndpoint,
    dependencies.accountActions,
  );
  const routingService = new IpcRoutingService(
    dependencies.ipcEndpoint,
    dependencies.routingActions,
  );
  const usageService = new IpcUsageService(dependencies.ipcEndpoint, dependencies.usageActions);
  const integrationService = new IpcIntegrationService(
    dependencies.ipcEndpoint,
    dependencies.integrationActions,
  );
  const notificationService = new IpcNotificationService(
    dependencies.ipcEndpoint,
    dependencies.notificationActions,
  );
  const systemPreferencesService = new IpcSystemPreferencesService(
    dependencies.ipcEndpoint,
    dependencies.systemPreferencesActions,
  );
  const manualUpgradeService = new IpcManualUpgradeService(
    dependencies.ipcEndpoint,
    dependencies.manualUpgradeActions,
  );
  const codexVersionService = new IpcCodexVersionService(
    dependencies.ipcEndpoint,
    dependencies.codexVersionActions,
  );
  const storageService = new IpcStorageService(
    dependencies.ipcEndpoint,
    dependencies.storageActions,
  );
  const findInPageService = new IpcFindInPageService(
    dependencies.ipcEndpoint,
    dependencies.findInPageActions,
  );
  const logService = new IpcLogService(dependencies.ipcEndpoint, dependencies.logActions);
  const diagnosticPreviewService = new IpcDiagnosticPreviewService(
    dependencies.ipcEndpoint,
    dependencies.diagnosticPreviewActions,
  );
  const trayService = dependencies.createTrayService(getStatus);
  const lifecycle = new ServiceLifecycle([
    dependencies.developmentTrace,
    dependencies.accountRuntime,
    dependencies.router,
    dependencies.quotaPoolOverlay,
    dependencies.resetNotifications,
    dependencies.accountSwitchNotifications,
    notificationService,
    systemPreferencesService,
    manualUpgradeService,
    codexVersionService,
    storageService,
    findInPageService,
    logService,
    diagnosticPreviewService,
    statusService,
    accountsService,
    routingService,
    usageService,
    integrationService,
    trayService,
  ]);
  return { lifecycle };
}

function createStatus(
  appVersion: string,
  platform: NodeJS.Platform,
  router: {
    readonly status: LoopbackServerStatus;
    readonly recoveries?: AppStatusResponse["recoveries"];
    readonly lastRecoveryStop?: AppStatusResponse["lastRecoveryStop"];
  },
): AppStatusResponse {
  const routerStatus = router.status;
  const recoveries = router.recoveries;
  const lastRecoveryStop = router.lastRecoveryStop;
  return {
    apiVersion: 1,
    appVersion,
    platform: platform === "darwin" || platform === "win32" ? platform : "unsupported",
    router: {
      state: routerStatus.state,
      host: routerStatus.address?.host ?? "127.0.0.1",
      port: routerStatus.address?.port ?? null,
      errorCode: routerStatus.errorCode,
    },
    closeToTray: true,
    ...(recoveries?.length ? { recoveries } : {}),
    ...(lastRecoveryStop === undefined ? {} : { lastRecoveryStop }),
  };
}
