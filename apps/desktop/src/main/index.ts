import {
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  ipcMain,
  Notification,
  screen,
  shell,
} from "electron";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createDesktopApplication } from "./bootstrap/application.js";
import { createAccountRuntime, type AccountRuntime } from "./accounts/account-runtime.js";
import { nativeSwitchGuardStatus } from "./integration/native-switch-guard-status.js";
import { createElectronIpcEndpoint } from "./bootstrap/ipc-endpoint.js";
import { ShutdownCoordinator } from "./bootstrap/shutdown-coordinator.js";
import {
  isDevelopmentRuntimeMarker,
  loadRuntimeConfig,
  resolveRuntimeMode,
  type RuntimeConfig,
} from "./config/runtime-config.js";
import { JsonLineLogSink, RedactedLogger } from "./diagnostics/redacted-logger.js";
import {
  BoundedLogStore,
  CompositeLogSink,
  ConsecutiveCoalescingLogSink,
  RotatingJsonFileLogSink,
} from "./diagnostics/bounded-log-store.js";
import {
  DevelopmentRoutingEventSink,
  DevelopmentTrace,
  DevelopmentTraceService,
  safeRouterProtocolTraceDetails,
} from "./diagnostics/development-trace.js";
import { DesktopLogActions } from "./diagnostics/ipc-log-service.js";
import { DesktopDiagnosticPreviewActions } from "./diagnostics/ipc-diagnostic-preview-service.js";
import { DetailedLoggingController } from "./diagnostics/detailed-logging-controller.js";
import {
  ROUTING_TIMELINE_CODE,
  ROUTING_TIMELINE_LIMIT,
  routingTimelineDetails,
} from "./diagnostics/routing-timeline.js";
import { safeErrorMessage } from "./diagnostics/redaction.js";
import { installDefaultDenyPermissionPolicy } from "./session-security.js";
import { ElectronTrayService } from "./tray/electron-tray-service.js";
import { isTrustedExternalUrl, shouldHideWindowOnClose } from "./window-policy.js";
import {
  assertNoPendingNativeProfileRepair,
  CodexAppServerClient,
  CodexIntegrationService,
  CodexSessionRetagService,
  CodexStorageCleanerService,
  ConfigurationMutationLeaseManager,
  HttpCodexRouterVerifier,
  createProtocolFeatureFlags,
  discoverCodexCli,
  protocolFeaturesForMode,
  resolveCodexBindingPaths,
  resolveCodexHome,
} from "@codex-switcher/codex-integration";
import { resolveApplicationDataDirectory } from "@codex-switcher/platform-node";
import { createLocalizationInstance, type TranslationKey } from "@codex-switcher/localization";
import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";
import { effectiveQuotaRemainingPercent } from "@codex-switcher/core";
import { DesktopIntegrationActions } from "./integration/desktop-integration-actions.js";
import { NativeAuthModeError } from "./integration/native-auth-mode.js";
import {
  CodexDesktopRestarter,
  NodeCodexDesktopProcessRuntime,
} from "./integration/codex-desktop-restarter.js";
import { CodexCdpLaunchSession } from "./integration/codex-cdp-launch-session.js";
import { CodexQuotaPoolOverlay } from "./integration/codex-quota-pool-overlay.js";
import { DesktopRouterRuntime } from "./router/desktop-router-runtime.js";
import { openLocalRouterIdentity } from "./router/local-router-identity.js";
import {
  ElectronResetNotificationSink,
  ResetNotificationService,
} from "./notifications/reset-notification-service.js";
import {
  AccountSwitchNotificationService,
  ElectronAccountSwitchNotificationSink,
} from "./notifications/account-switch-notification-service.js";
import { DesktopNotificationActions } from "./notifications/desktop-notification-actions.js";
import { FileNotificationPreferencesStore } from "./notifications/notification-preferences-store.js";
import { DesktopSystemPreferencesActions } from "./settings/desktop-system-preferences-actions.js";
import { FileCompatibilityModeStore } from "./settings/compatibility-mode-store.js";
import { FileQuotaPoolOverlayPreferenceStore } from "./settings/quota-pool-overlay-preference-store.js";
import {
  GitHubLatestReleaseClient,
  ManualUpgradeActions,
} from "./updates/manual-upgrade-actions.js";
import { readManualUpgradeSource } from "./updates/release-source.js";
import { detectHomebrew } from "./updates/homebrew-detection.js";
import { FileUpdatePreferenceStore } from "./updates/update-preference-store.js";
import { serializeFindInPageResult } from "./search/ipc-find-in-page-service.js";
import { FileLocalePreferenceStore } from "./localization/locale-preference-store.js";
import { DesktopLocalizationService } from "./localization/desktop-localization-service.js";
import { isTrustedDeepLink, type CodexSwitcherProtocol } from "./deep-link.js";
import { startupErrorPresentation } from "./startup-error-message.js";
import { UsageChangeRoutingEventSink } from "./usage/usage-change-routing-event-sink.js";
import { DesktopStorageActions } from "./storage/desktop-storage-actions.js";
import { openMacosKeychainAccess } from "./security/macos-keychain-access.js";
import {
  CodexVersionActions,
  createInstalledCodexVersionReader,
  OpenAiCodexVersionSource,
} from "./updates/codex-version-actions.js";

// Normal builds inject a sanitized git revision; standalone tsc is explicit.
declare const __CODEX_SWITCHER_BUILD_ID__: string;
const buildId =
  typeof __CODEX_SWITCHER_BUILD_ID__ === "string" ? __CODEX_SWITCHER_BUILD_ID__ : "unversioned";
const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const fallbackLocalization = createLocalizationInstance("en");
let activeLocalization: DesktopLocalizationService | undefined;
const logStore = new BoundedLogStore();
const routingTimeline = new BoundedLogStore(ROUTING_TIMELINE_LIMIT);
const logSinks = new CompositeLogSink([
  new JsonLineLogSink((line) => process.stderr.write(line)),
  logStore,
  {
    write: (entry) => {
      if (entry.eventCode === ROUTING_TIMELINE_CODE) routingTimeline.write(entry);
    },
  },
]);
const logger = new RedactedLogger(logSinks);
const hasSingleInstanceLock = app.requestSingleInstanceLock();
const protocolScheme: CodexSwitcherProtocol =
  process.env["CODEX_SWITCHER_DEVELOPMENT_APP_PATH"] !== undefined &&
  process.env["CODEX_SWITCHER_PROTOCOL_SCHEME"] === "codex-switcher-dev"
    ? "codex-switcher-dev"
    : "codex-switcher";
let openWindowFromDeepLink: (() => void) | undefined;
let pendingDeepLink = false;

function handleDeepLink(value: string): void {
  if (!isTrustedDeepLink(value, protocolScheme)) return;
  if (openWindowFromDeepLink === undefined) {
    pendingDeepLink = true;
    return;
  }
  openWindowFromDeepLink();
}

/**
 * Register the callback scheme before starting the long-running application
 * services. OAuth may finish while startup is still reconciling storage or the
 * router; delaying this registration leaves macOS/Windows with a stale handler
 * from a previous Electron development run.
 */
function registerProtocolClient(): void {
  const developmentApplicationPath = path.resolve(currentDirectory, "../..");
  const registrationArguments = app.isPackaged
    ? []
    : [process.execPath, developmentApplicationPath];
  try {
    const registered = app.isPackaged
      ? app.setAsDefaultProtocolClient(protocolScheme)
      : app.setAsDefaultProtocolClient(
          protocolScheme,
          registrationArguments[0],
          registrationArguments.slice(1),
        );
    logger.info("DEEP_LINK_PROTOCOL_REGISTERED", "OAuth callback protocol handler registered", {
      packaged: app.isPackaged,
      protocolScheme,
      registered,
      ...(app.isPackaged
        ? {}
        : {
            executable: registrationArguments[0],
            applicationPath: developmentApplicationPath,
          }),
    });
  } catch (error) {
    // Protocol registration is best-effort. The app remains usable and the
    // diagnostic event makes stale LaunchServices/registry state observable.
    logger.warn(
      "DEEP_LINK_PROTOCOL_REGISTRATION_FAILED",
      "OAuth callback protocol handler could not be registered",
      { packaged: app.isPackaged, protocolScheme, error },
    );
  }
}

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, commandLine) => {
    const deepLink = commandLine.find((argument) => isTrustedDeepLink(argument, protocolScheme));
    if (deepLink !== undefined) handleDeepLink(deepLink);
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });
}

crashReporter.start({ uploadToServer: false });
process.on("uncaughtExceptionMonitor", (error) => {
  logger.error("UNCAUGHT_EXCEPTION", "The main process encountered an uncaught exception", {
    error,
  });
});
process.on("exit", () => logger.flush());

function createWindow(
  config: RuntimeConfig,
  shouldHideOnClose: () => boolean,
  title: string,
  onFocus: () => void,
  onReadyToShow?: () => void,
): BrowserWindow {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const preferredWidth = 1_280;
  const preferredHeight = 820;
  const availableWidth = Math.max(1, workArea.width - 48);
  const availableHeight = Math.max(1, workArea.height - 96);
  const minimumWidth = Math.min(960, availableWidth);
  const minimumHeight = Math.min(640, availableHeight);
  const window = new BrowserWindow({
    width: Math.max(minimumWidth, Math.min(preferredWidth, availableWidth)),
    height: Math.max(minimumHeight, Math.min(preferredHeight, availableHeight)),
    minWidth: minimumWidth,
    minHeight: minimumHeight,
    show: false,
    backgroundColor: "#10131a",
    title,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: config.devToolsEnabled,
      preload: path.join(currentDirectory, "../preload/index.cjs"),
    },
  });

  window.on("focus", onFocus);

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isTrustedExternalUrl(url, [])) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault();
    }
  });
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.webContents.on("found-in-page", (_event, result) => {
    if (window.isDestroyed()) return;
    window.webContents.send(
      ipcChannels.findInPageResult,
      serializeFindInPageResult({
        requestId: result.requestId,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      }),
    );
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    logger.error("RENDER_PROCESS_GONE", "The renderer process exited unexpectedly", {
      reason: details.reason,
      exitCode: details.exitCode,
    });
  });
  installDefaultDenyPermissionPolicy(window.webContents.session);

  window.once("ready-to-show", () => {
    window.show();
    onReadyToShow?.();
    logger.info("APP_STARTUP_PHASE", "Desktop window is ready to show", {
      phase: "window-ready-to-show",
    });
  });

  window.on("close", (event) => {
    if (shouldHideOnClose()) {
      event.preventDefault();
      window.hide();
    }
  });

  if (config.renderer.kind === "url") {
    void window.loadURL(config.renderer.url);
  } else {
    void window.loadFile(path.join(currentDirectory, "../renderer/index.html"));
  }

  return window;
}

async function startDesktopApplication(): Promise<void> {
  const startupStartedAt = performance.now();
  const markStartupPhase = (phase: string) => {
    logger.info("APP_STARTUP_PHASE", "Desktop startup phase completed", {
      phase,
      elapsedMs: Math.max(0, Math.round(performance.now() - startupStartedAt)),
    });
  };
  let developmentMarkerPresent = false;
  if (app.isPackaged && process.platform === "darwin") {
    try {
      const marker: unknown = JSON.parse(
        readFileSync(path.join(process.resourcesPath, "development-runtime.json"), "utf8"),
      );
      developmentMarkerPresent = isDevelopmentRuntimeMarker(marker);
    } catch {
      developmentMarkerPresent = false;
    }
  }
  const runtimeMode = resolveRuntimeMode({
    developmentMarkerPresent,
    isPackaged: app.isPackaged,
    platform: process.platform,
  });
  const runtimeConfig = loadRuntimeConfig({
    environment: process.env,
    mode: runtimeMode,
  });
  const applicationDataDirectory =
    runtimeConfig.dataDirectoryOverride ??
    (runtimeConfig.mode === "production"
      ? app.getPath("userData")
      : resolveApplicationDataDirectory({
          platform: process.platform,
          homeDirectory: app.getPath("home"),
          ...(process.platform === "win32"
            ? { roamingAppDataDirectory: app.getPath("appData") }
            : {}),
        }));
  logSinks.add(
    new ConsecutiveCoalescingLogSink(
      new RotatingJsonFileLogSink(path.join(applicationDataDirectory, "logs", "application.jsonl")),
    ),
  );
  markStartupPhase("logging-ready");
  markStartupPhase("runtime-config-ready");
  await assertNoPendingNativeProfileRepair(path.join(applicationDataDirectory, "integration"));
  const localization = new DesktopLocalizationService(
    new FileLocalePreferenceStore(
      path.join(applicationDataDirectory, "locale-preferences.json"),
      process.platform,
    ),
    app.getPreferredSystemLanguages(),
    app.getSystemLocale(),
  );
  const detailedLogging = new DetailedLoggingController(
    path.join(applicationDataDirectory, "diagnostic-preferences.json"),
    process.platform,
  );
  if (process.platform === "darwin" && !app.isPackaged) {
    try {
      app.dock?.setIcon(path.resolve(currentDirectory, "../../build/icon.png"));
    } catch (error) {
      logger.warn("MACOS_DOCK_ICON_UNAVAILABLE", "The development Dock icon could not be applied", {
        error,
      });
    }
  }
  activeLocalization = localization;
  let quitRequested = false;
  let window: BrowserWindow | undefined;
  let startPostWindowStartupWork: () => void = () => undefined;

  const openWindow = () => {
    if (!window || window.isDestroyed()) {
      window = createWindow(
        runtimeConfig,
        () =>
          shouldHideWindowOnClose({
            closeToTray: runtimeConfig.closeToTray,
            quitRequested,
          }),
        localization.t("common:brand.accessibleName"),
        () => {
          const runtime = accountRuntimeForLaunch.current;
          if (quitRequested || runtime === undefined) return;
          void runtime.refreshQuotasOnFocus().catch((error: unknown) => {
            logger.warn("QUOTA_FOCUS_REFRESH_FAILED", "Window focus quota refresh failed", {
              error,
            });
          });
        },
        () => {
          startPostWindowStartupWork();
        },
      );
      window.once("closed", () => {
        window = undefined;
      });
      return;
    }
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  localization.subscribe(() => {
    window?.setTitle(localization.t("common:brand.accessibleName"));
  });

  const requestQuit = () => {
    quitRequested = true;
    app.quit();
  };

  const compatibilityModeStore = new FileCompatibilityModeStore(
    path.join(applicationDataDirectory, "compatibility-preferences.json"),
    process.platform,
  );
  const activeCompatibilityMode = compatibilityModeStore.readMode();
  const httpOnlyCandidate = process.env["CODEX_SWITCHER_HTTP_ONLY"] === "1";
  const protocolFeatures = httpOnlyCandidate
    ? createProtocolFeatureFlags({ webSocketResponses: false })
    : protocolFeaturesForMode(activeCompatibilityMode);
  const discoverInstalledCodex = () =>
    discoverCodexCli({
      platform: process.platform,
      environment: process.env,
    });
  const notifyUsageChanged = () => {
    const target = window?.webContents;
    if (target === undefined || target.isDestroyed()) return;
    target.send(ipcChannels.usageChanged, { apiVersion: IPC_API_VERSION });
  };
  const notifyNativeSwitchGuardChanged = () => {
    const target = window?.webContents;
    if (target === undefined || target.isDestroyed()) return;
    target.send(ipcChannels.nativeSwitchGuardChanged, { apiVersion: IPC_API_VERSION });
  };
  let quotaStateNotification: ReturnType<typeof setTimeout> | undefined;
  const notifyQuotaRefreshChanged = () => {
    if (quotaStateNotification !== undefined) return;
    quotaStateNotification = setTimeout(() => {
      quotaStateNotification = undefined;
      const target = window?.webContents;
      if (target !== undefined && !target.isDestroyed()) {
        target.send(ipcChannels.quotaRefreshChanged, { apiVersion: IPC_API_VERSION });
      }
    }, 100);
    quotaStateNotification.unref?.();
  };
  const quotaPoolOverlayPreferenceStore = new FileQuotaPoolOverlayPreferenceStore(
    path.join(applicationDataDirectory, "quota-pool-overlay-preferences.json"),
    process.platform,
  );
  let quotaPoolOverlayEnabled = quotaPoolOverlayPreferenceStore.readEnabled();
  const cdpLaunchSession = new CodexCdpLaunchSession(
    path.join(applicationDataDirectory, "codex-ui", "cdp-session.json"),
  );
  await cdpLaunchSession.load();
  markStartupPhase("cdp-session-ready");
  const accountRuntimeForLaunch: { current?: AccountRuntime } = {};
  const desktopRestarter = new CodexDesktopRestarter({
    discover: discoverInstalledCodex,
    platform: process.platform,
    runtime: new NodeCodexDesktopProcessRuntime(process.platform),
    launchArguments: () =>
      cdpLaunchSession.argumentsForLaunch(
        quotaPoolOverlayEnabled &&
          accountRuntimeForLaunch.current !== undefined &&
          !accountRuntimeForLaunch.current.nativeAuthMode.isNativeManual(),
      ),
    onDiagnosticError: (error, phase) => {
      logger.error(
        "CODEX_DESKTOP_RESTART_INTERNAL_ERROR",
        "Codex desktop restart operation failed",
        { phase, error },
      );
    },
  });
  const accounts = await createAccountRuntime(
    app,
    protocolFeatures,
    applicationDataDirectory,
    (error) => {
      logger.warn("USAGE_HISTORY_RETENTION_FAILED", "Automatic usage history retention failed", {
        error,
      });
    },
    {
      desktopRestarter,
      onAuthorizationSessionError: (error, code) => {
        logger.error(
          "ACCOUNT_AUTHORIZATION_SESSION_FAILED",
          "Account authorization session failed",
          { code, error },
        );
      },
      onQuotaRefresh: ({ accountId, durationMs, outcome, trigger }) => {
        const details = {
          accountRef: createHash("sha256").update(String(accountId)).digest("hex").slice(0, 12),
          attempts: outcome.attempts,
          durationMs,
          status: outcome.status,
          trigger,
          ...(outcome.status === "refreshed" ? {} : { reason: outcome.reason }),
        };
        if (
          outcome.status === "failed" ||
          outcome.status === "reauth-required" ||
          outcome.status === "retry-scheduled" ||
          outcome.status === "timed-out"
        ) {
          logger.warn(
            "QUOTA_REFRESH_COMPLETED",
            "Quota refresh did not produce a fresh snapshot",
            details,
          );
        } else {
          logger.info("QUOTA_REFRESH_COMPLETED", "Quota refresh completed", details);
        }
        if (
          outcome.status === "refreshed" ||
          outcome.status === "reauth-required" ||
          outcome.status === "missing-credential" ||
          outcome.status === "failed" ||
          outcome.status === "retry-scheduled"
        ) {
          // The coordinator publishes these outcomes after committing account
          // health or quota. Existing renderer listeners coalesce invalidations.
          notifyUsageChanged();
        }
      },
      onQuotaRefreshStateChanged: notifyQuotaRefreshChanged,
      onNativeAuthModeStep: (event) => {
        notifyNativeSwitchGuardChanged();
        if (!detailedLogging.isEnabled()) return;
        logger.debug(
          "NATIVE_AUTH_MODE_STEP",
          "Native auth mode mutation step changed state",
          event,
        );
      },
      onRefreshTransitionBarrierStateChanged: notifyNativeSwitchGuardChanged,
      onActiveAccountChanged: notifyUsageChanged,
    },
    {
      selectFile: async () => {
        const result = await dialog.showOpenDialog({
          title: localization.t("main:dialogs.credentialImportTitle"),
          buttonLabel: localization.t("main:dialogs.credentialImportButton"),
          properties: ["openFile"],
          filters: [{ name: localization.t("main:dialogs.jsonFiles"), extensions: ["json"] }],
        });
        if (result.canceled) return null;
        const filePath = result.filePaths.at(0);
        if (filePath === undefined) return null;
        if (statSync(filePath).size > 1 * 1024 * 1024) {
          throw new Error("Credential file is too large (maximum 1 MiB)");
        }
        return readFileSync(filePath, "utf8");
      },
      confirmReplacement: async (conflictCount) => {
        const result = await dialog.showMessageBox({
          type: "warning",
          title: localization.t("main:dialogs.credentialReplacementTitle"),
          message: localization.t("main:dialogs.credentialReplacementMessage", {
            count: conflictCount,
          }),
          detail: localization.t("main:dialogs.credentialReplacementDetail"),
          buttons: [
            localization.t("main:dialogs.credentialReplacementKeep"),
            localization.t("main:dialogs.credentialReplacementReplace"),
          ],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        return result.response === 1;
      },
    },
  );
  accountRuntimeForLaunch.current = accounts;
  markStartupPhase("account-runtime-ready");
  const trayQuotaAttemptAt = new Map<string, number>();
  const developmentTrace = new DevelopmentTrace({
    enabled: runtimeConfig.developmentTraceEnabled,
    logger,
    appVersion: app.getVersion(),
    buildId,
    platform: process.platform,
    architecture: process.arch,
    locale: localization.snapshot.resolved,
    compatibilityMode: activeCompatibilityMode,
  });
  openWindowFromDeepLink = () => {
    developmentTrace.recordUserAction("deep-link-open");
    openWindow();
  };
  const ipcEndpoint = createElectronIpcEndpoint(
    ipcMain,
    () => window?.webContents,
    developmentTrace,
  );
  const releaseMetadataPath =
    runtimeConfig.mode === "production"
      ? path.join(process.resourcesPath, "release-metadata.json")
      : path.resolve(currentDirectory, "../../../../release-metadata.json");
  const manualUpgradeSource = await readManualUpgradeSource(releaseMetadataPath);
  const identity = await openLocalRouterIdentity({
    filePath: path.join(accounts.dataDirectory, "router", "identity.json"),
    platform: process.platform,
  });
  const usageEvents = new UsageChangeRoutingEventSink(
    accounts.routerPorts.events,
    notifyUsageChanged,
  );
  const router = new DesktopRouterRuntime({
    continuationFenceReader: accounts.routerPorts.continuationFenceReader,
    host: runtimeConfig.router.host,
    port: runtimeConfig.router.port,
    localToken: identity.token,
    ...(runtimeConfig.nativeProviderDiagnostic === true
      ? {
          verifyNativeBearer: (token: string) =>
            accounts.nativeAuthMode.verifyInterfaceBearer(token),
        }
      : {}),
    selector: accounts.routerPorts.selector,
    credentials: accounts.routerPorts.credentials,
    events: new DevelopmentRoutingEventSink(usageEvents, developmentTrace),
    responseAnchors: accounts.routerPorts.responseAnchors,
    modelCatalog: accounts.routerPorts.modelCatalog,
    retryPolicy: accounts.routerPorts.retryPolicy,
    responseMetadata: {
      observe: async (metadata) => {
        if (await accounts.routerPorts.routedQuota.observe(metadata)) notifyUsageChanged();
      },
    },
    tokenUsage: {
      record: async (usage) => {
        const inserted = await accounts.routerPorts.tokenUsage.record(usage);
        if (!inserted) return;
        notifyUsageChanged();
      },
    },
    features: protocolFeatures,
    onHttpAttemptFailure: (event) => {
      logger.info("ROUTER_HTTP_ATTEMPT_FAILED", "HTTP attempt failed (metadata only)", event);
      developmentTrace.recordHttpAttemptFailure(event);
      if (
        event.transport === "http" &&
        event.sendOrdinal !== undefined &&
        detailedLogging.isEnabled()
      ) {
        logger.debug(ROUTING_TIMELINE_CODE, "Generation transport stopped", {
          phase: "transport-failure",
          requestId: event.requestId,
          attempt: event.attempt,
          sendOrdinal: event.sendOrdinal,
          stage: event.stage,
          abortSource: event.abortSource,
          timeoutReason: event.timeoutReason,
          elapsedMs: event.elapsedMs,
          errorCode: event.errorCode,
          causeCode: event.causeCode,
        });
      }
    },
    onHttpAttemptHeaders: (event) => {
      logger.info("ROUTER_HTTP_ATTEMPT_HEADERS", "HTTP attempt received response headers", event);
    },
    // Only development diagnostics may retain unredacted HTTP error bodies.
    ...(runtimeConfig.developmentTraceEnabled
      ? {
          onHttpErrorResponseBody: (event) => logger.sensitiveUpstreamErrorBody(event, buildId),
          onSensitiveSseFailure: (event) =>
            logger.sensitiveUpstreamErrorBody(
              {
                format: "sse-event-data",
                requestId: event.requestId,
                attempt: event.attempt,
                transport: "http",
                upstreamStatus: event.upstreamStatus,
                phase: "complete",
                chunkIndex: 0,
                bytesReceived: Buffer.byteLength(event.eventData),
                bodyText: event.eventData,
                bodyBase64: Buffer.from(event.eventData).toString("base64"),
              },
              buildId,
            ),
          onSensitiveLocalMessage: (event) => logger.sensitiveLocalWebSocketMessage(event, buildId),
        }
      : {}),
    onRecoveryStopped: (result) => {
      logger.info("ROUTER_RECOVERY_STOPPED", "Request recovery stopped (metadata only)", {
        buildId,
        ...result,
      });
    },
    protocolTrace: (event) => {
      const timeline = routingTimelineDetails(event);
      if (timeline !== null && detailedLogging.isEnabled()) {
        logger.debug(ROUTING_TIMELINE_CODE, "Generation request milestone", timeline);
      }
      developmentTrace.recordRouterProtocolEvent(event);
      if (
        event.eventType === "router.downstream-error-written" ||
        event.eventType === "router.downstream-error-unwritten"
      ) {
        // Recorded separately; it is not another upstream/rate-limit outcome.
        return;
      }
      const protocolDetails = { buildId, ...safeRouterProtocolTraceDetails(event) };
      if (
        (event.phase === "replay" || event.phase === "fallback") &&
        event.attemptDurationMs !== undefined
      ) {
        logger.info("ROUTER_RECOVERY_ATTEMPT", "Request recovery scheduled", {
          requestId: event.requestId,
          transport: event.transport,
          requestKind: event.requestKind,
          ...protocolDetails,
        });
      }
      if (
        (event.phase === "upstream-response" || event.phase === "upstream-event") &&
        event.eventType?.startsWith("failure:sse-error") === true
      ) {
        logger.warn("ROUTER_UPSTREAM_SSE_ERROR", "Upstream response contained an error event", {
          requestId: event.requestId,
          transport: event.transport,
          requestKind: event.requestKind,
          ...protocolDetails,
          ...(event.attempt === undefined ? {} : { attempt: event.attempt }),
          ...(event.upstreamStatus === undefined ? {} : { upstreamStatus: event.upstreamStatus }),
          eventType: event.eventType,
          ...(event.upstreamFailureShape === undefined
            ? {}
            : { upstreamFailureShape: event.upstreamFailureShape }),
        });
      }
      if (event.phase === "upstream-response" && event.upstreamStatus === 429) {
        logger.warn("ROUTER_UPSTREAM_RATE_LIMITED", "Upstream returned HTTP 429", {
          requestId: event.requestId,
          transport: event.transport,
          requestKind: event.requestKind,
          ...protocolDetails,
          ...(event.attempt === undefined ? {} : { attempt: event.attempt }),
        });
      }
      if (event.phase === "terminal" && event.upstreamStatus === 429) {
        logger.warn("ROUTER_RATE_LIMIT_TERMINAL", "Router returned an upstream rate limit", {
          requestId: event.requestId,
          transport: event.transport,
          requestKind: event.requestKind,
          ...protocolDetails,
          ...(event.attempt === undefined ? {} : { attempt: event.attempt }),
          ...(event.recoveryRemainingMs === undefined
            ? {}
            : { recoveryRemainingMs: event.recoveryRemainingMs }),
        });
      }
    },
    onRequestBodyEvent: (event) => {
      const details = {
        transport: event.transport,
        outcome: event.outcome,
        ...(event.phase === undefined ? {} : { phase: event.phase }),
        ...(event.status === undefined ? {} : { status: event.status }),
        ...(event.storageFailure === undefined ? {} : { storageFailure: event.storageFailure }),
        ...(event.storageCapacity === undefined ? {} : { storageCapacity: event.storageCapacity }),
        ...(event.ingressBytes === undefined ? {} : { ingressBytes: event.ingressBytes }),
        ...(event.forwardedBytes === undefined ? {} : { forwardedBytes: event.forwardedBytes }),
        ...(event.storage === undefined ? {} : { storage: event.storage }),
        ...(event.reasonCode === undefined ? {} : { reasonCode: event.reasonCode }),
        ...(event.requestId === undefined ? {} : { requestId: event.requestId }),
        ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
      };
      if (event.outcome === "rejected") {
        logger.warn("ROUTER_REQUEST_BODY_REJECTED", "Local request body was rejected", details);
      } else {
        logger.info(
          "ROUTER_REQUEST_BODY_SPOOLED",
          "Large request body used temporary storage",
          details,
        );
      }
    },
    onLocalRouteRejection: (event) => {
      logger.warn("ROUTER_LOCAL_ROUTE_REJECTED", "Local router rejected a request route", {
        route: event.route,
        method: event.method,
        status: event.status,
        reasonCode: event.reasonCode,
        ...(event.requestId === undefined ? {} : { requestId: event.requestId }),
        durationMs: event.durationMs,
      });
    },
    onLocalAdmissionRejection: (event) => {
      logger.warn("ROUTER_LOCAL_ADMISSION_REJECTED", "Local router admission rejected a request", {
        transport: event.transport,
        route: event.route,
        status: event.status,
        reasonCode: event.reasonCode,
        active: event.active,
        queued: event.queued,
        maxActive: event.maxActive,
        maxQueued: event.maxQueued,
        ...(event.connections === undefined ? {} : { connections: event.connections }),
        ...(event.maxConnections === undefined ? {} : { maxConnections: event.maxConnections }),
      });
    },
  });
  const notificationPreferences = new FileNotificationPreferencesStore(
    path.join(accounts.dataDirectory, "notification-preferences.json"),
    process.platform,
  );
  const quietMode = notificationPreferences.readQuietMode();
  const resetNotifications = new ResetNotificationService({
    source: accounts.resetNotificationSource,
    sink: new ElectronResetNotificationSink(),
    quietMode,
    translate: (key, options) => localization.t(key, options),
  });
  const accountSwitchNotifications = new AccountSwitchNotificationService({
    source: accounts.accountSwitchNotificationSource,
    sink: new ElectronAccountSwitchNotificationSink(),
    quietMode,
    translate: (key) => localization.t(key),
  });
  const notificationActions = new DesktopNotificationActions(
    resetNotifications,
    accountSwitchNotifications,
    notificationPreferences,
  );
  const homeDirectory = app.getPath("home");
  const codexHome = resolveCodexHome({
    platform: process.platform,
    homeDirectory,
    environment: process.env,
  });
  const bindingPaths = resolveCodexBindingPaths({
    platform: process.platform,
    configPath: codexHome.configPath,
    applicationDataDirectory: accounts.dataDirectory,
  });
  const integrationLease = new ConfigurationMutationLeaseManager({
    leasePath: bindingPaths.leasePath,
    owner: "desktop",
  });
  const integration = new CodexIntegrationService({
    assertProfileOwnership: () => accounts.nativeAuthMode.assertProfileOwnership(),
    paths: bindingPaths,
    leaseManager: integrationLease,
    routerVerifier: new HttpCodexRouterVerifier({
      onDiagnostic: (diagnostic) => {
        if (diagnostic.outcome === "failure") {
          logger.warn(
            "INTEGRATION_ROUTER_VERIFICATION_FAILED",
            "Managed loopback router verification failed",
            diagnostic,
          );
          return;
        }
        if (detailedLogging.isEnabled()) {
          logger.debug(
            "INTEGRATION_ROUTER_VERIFICATION_COMPLETED",
            "Managed loopback router verification completed",
            diagnostic,
          );
        }
      },
    }),
  });
  const sessionRetag = new CodexSessionRetagService({
    codexHome: codexHome.codexHome,
    platform: process.platform,
    leaseManager: integrationLease,
  });
  const inspectWindowsCodexAuth = async (
    inspect: (client: CodexAppServerClient) => Promise<boolean>,
  ): Promise<boolean> => {
    const discovery = discoverInstalledCodex();
    if (discovery.status !== "found" || discovery.candidate.source !== "desktop-bundle") {
      throw new NativeAuthModeError(
        "file-store-setup-failed",
        "The installed Codex app-server could not be identified",
      );
    }
    const client = new CodexAppServerClient({
      candidate: discovery.candidate,
      codexHome: codexHome.codexHome,
      requestTimeoutMs: 8_000,
    });
    try {
      await client.start();
      return await inspect(client);
    } catch {
      // App-server errors may include config or account data. Never forward raw output.
      throw new NativeAuthModeError(
        "file-store-setup-failed",
        "Codex could not confirm the profile settings",
      );
    } finally {
      await client.close();
    }
  };
  const integrationActions = new DesktopIntegrationActions({
    service: integration,
    ...(runtimeConfig.nativeProviderDiagnostic === true ? { seamlessProvider: true } : {}),
    discover: discoverInstalledCodex,
    router,
    sessionRetag,
    nativeAuthMode: accounts.nativeAuthMode,
    ...(process.platform !== "win32"
      ? {}
      : {
          windowsFileStoreSetup: {
            assertPolicy: async () => {
              if (!(await inspectWindowsCodexAuth((client) => client.allowsFileChatGptSignIn()))) {
                throw new NativeAuthModeError(
                  "file-store-policy-blocked",
                  "Codex policy disallows file-based ChatGPT sign-in",
                );
              }
            },
            prepare: () => integration.prepareFileCredentialStore(),
            verify: async (email) => {
              if (
                !(await inspectWindowsCodexAuth(
                  async (client) =>
                    (await client.allowsFileChatGptSignIn()) &&
                    (await client.hasFileChatGptSignIn(email)),
                ))
              ) {
                throw new NativeAuthModeError(
                  "file-store-setup-failed",
                  "Codex did not confirm the configured sign-in",
                );
              }
            },
          },
        }),
    nativeSwitchGuardStatus: () =>
      nativeSwitchGuardStatus({
        barrierState: accounts.refreshTransitionBarrierState,
        nativeAuthMode: accounts.nativeAuthMode,
      }),
    desktopRestarter,
    removeAccount: (accountId) => accounts.actions.remove(accountId),
    onModeTransitionFailure: ({ transitionId, operation, phase, code, error }) => {
      logger.error(
        "INTEGRATION_MODE_TRANSITION_FAILED",
        "Integration mode transition failed and was stopped or compensated",
        { transitionId, operation, phase, code, error },
      );
    },
    onModeTransitionStep: (event) => {
      notifyNativeSwitchGuardChanged();
      if (!detailedLogging.isEnabled()) return;
      logger.debug(
        "INTEGRATION_MODE_TRANSITION_STEP",
        "Integration mode transition step changed state",
        event,
      );
    },
  });
  const quotaPoolOverlay = new CodexQuotaPoolOverlay({
    source: accounts.automaticPoolQuota,
    launchSession: cdpLaunchSession,
    isAutomaticMode: () => !accounts.nativeAuthMode.isNativeManual(),
    isEnabled: () => quotaPoolOverlayEnabled,
    labels: (projection) => ({
      pool: localization.t("main:quotaPool.pool"),
      short: localization.t("main:quotaPool.short"),
      weekly: localization.t("main:quotaPool.weekly"),
      tooltip: localization.t(
        projection.pinned ? "main:quotaPool.pinnedTooltip" : "main:quotaPool.tooltip",
        {
          total: projection.accountCount,
          ready: projection.routableAccountCount,
          fresh: projection.freshAccountCount,
        },
      ),
    }),
    onDiagnostic: (diagnostic) => {
      if (diagnostic.outcome === "attached") {
        logger.info(
          "CODEX_QUOTA_POOL_OVERLAY_ATTACHED",
          "The automatic account-pool quota projection was attached to Codex",
          diagnostic,
        );
      } else if (detailedLogging.isEnabled()) {
        logger.debug(
          "CODEX_QUOTA_POOL_OVERLAY_UNAVAILABLE",
          "The Codex quota-pool projection is temporarily unavailable",
          diagnostic,
        );
      }
    },
  });
  const storageCleaner = new CodexStorageCleanerService({
    codexHome: codexHome.codexHome,
    applicationDataDirectory: accounts.dataDirectory,
    platform: process.platform,
    discover: discoverInstalledCodex,
    leaseManager: integrationLease,
    discardProviderRetagBackup: async (id) =>
      (await sessionRetag.discardBackup(id, { confirmed: true })).discarded,
    providerRetagBackupDeletable: () => sessionRetag.canDiscardBackup(),
  });
  const storageActions = new DesktopStorageActions({
    cleaner: storageCleaner,
    codexHome: codexHome.codexHome,
    desktopRestarter,
    onCleanupDiagnostic: (event) =>
      logger.info(
        event.stage === undefined ? "STORAGE_CLEANUP_FINISHED" : "STORAGE_CLEANUP_STAGE",
        event.stage === undefined ? "Storage cleanup finished" : "Storage cleanup phase finished",
        event,
      ),
    selectBackupDirectory: async () => {
      const result = await dialog.showOpenDialog({
        title: localization.t("main:dialogs.storageBackupDirectoryTitle"),
        buttonLabel: localization.t("main:dialogs.storageBackupDirectoryButton"),
        properties: ["openDirectory", "createDirectory"],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  });
  const application = createDesktopApplication({
    accountActions: accounts.actions,
    accountRuntime: accounts.lifecycle,
    routingActions: accounts.routingActions,
    usageActions: accounts.usageActions,
    resetNotifications,
    accountSwitchNotifications,
    notificationActions,
    systemPreferencesActions: new DesktopSystemPreferencesActions(
      {
        isPackaged: runtimeConfig.mode === "production" && app.isPackaged,
        platform: process.platform,
        get: () => app.getLoginItemSettings(),
        set: (settings) => app.setLoginItemSettings(settings),
      },
      {
        activeMode: activeCompatibilityMode,
        store: compatibilityModeStore,
      },
      localization,
      {
        status: () => detailedLogging.status(),
        setEnabled: async (enabled) => {
          const status = await detailedLogging.setEnabled(enabled);
          logger.info(
            "DETAILED_LOGGING_PREFERENCE_CHANGED",
            enabled
              ? "Detailed diagnostic logging was enabled for a bounded period"
              : "Detailed diagnostic logging was disabled",
            status,
          );
          return status;
        },
      },
      {
        status: () => ({
          enabled: quotaPoolOverlayEnabled,
          // This is tracked launch state, not a probe of a running process or listener.
          restartRequired: quotaPoolOverlayEnabled
            ? !accounts.nativeAuthMode.isNativeManual() && cdpLaunchSession.currentPort() === null
            : cdpLaunchSession.currentPort() !== null,
        }),
        setEnabled: async (enabled) => {
          await quotaPoolOverlayPreferenceStore.writeEnabled(enabled);
          quotaPoolOverlayEnabled = enabled;
          await quotaPoolOverlay.refreshPreference();
        },
      },
    ),
    manualUpgradeActions: new ManualUpgradeActions({
      currentVersion: app.getVersion(),
      source: manualUpgradeSource,
      latestReleaseClient: new GitHubLatestReleaseClient(),
      openExternal: (url) => shell.openExternal(url),
      platform: process.platform,
      architecture: process.arch,
      preferences: new FileUpdatePreferenceStore(
        path.join(applicationDataDirectory, "update-preferences.json"),
        process.platform,
      ),
      homebrewAvailable: () => detectHomebrew(process.platform),
    }),
    codexVersionActions: new CodexVersionActions({
      platform: process.platform,
      architecture: process.arch,
      source: new OpenAiCodexVersionSource(),
      readInstalledVersion: createInstalledCodexVersionReader({
        platform: process.platform,
        discover: discoverInstalledCodex,
      }),
      openExternal: (url) => shell.openExternal(url),
    }),
    storageActions,
    findInPageActions: {
      find: ({ text, forward, findNext }) => {
        const target = window?.webContents;
        if (target === undefined || target.isDestroyed()) {
          return { apiVersion: IPC_API_VERSION, requestId: 0 };
        }
        return {
          apiVersion: IPC_API_VERSION,
          requestId: target.findInPage(text, { forward, findNext }),
        };
      },
      stop: () => {
        const target = window?.webContents;
        if (target !== undefined && !target.isDestroyed()) {
          target.stopFindInPage("clearSelection");
        }
      },
    },
    logActions: new DesktopLogActions(logStore),
    diagnosticPreviewActions: new DesktopDiagnosticPreviewActions({
      appVersion: app.getVersion(),
      platform: process.platform,
      homeDirectory,
      router,
      integrationStatus: () => integrationActions.status(),
      integrationModeStatus: () => integrationActions.modeStatus(),
      storage: accounts.storageDiagnostics,
      logs: logStore,
      routingLogs: routingTimeline,
      selectExportTarget: async () => {
        const result = await dialog.showSaveDialog({
          title: localization.t("main:dialogs.exportTitle"),
          defaultPath: "codex-switcher-diagnostics.json",
          filters: [{ name: localization.t("main:dialogs.jsonFiles"), extensions: ["json"] }],
          properties: ["createDirectory", "showOverwriteConfirmation"],
        });
        return result.canceled ? null : result.filePath;
      },
      compatibility: { mode: activeCompatibilityMode, features: protocolFeatures },
    }),
    developmentTrace: new DevelopmentTraceService(ipcEndpoint, developmentTrace),
    integrationActions,
    quotaPoolOverlay,
    router,
    appVersion: app.getVersion(),
    ipcEndpoint,
    platform: process.platform,
    createTrayService: (getStatus) =>
      new ElectronTrayService({
        getRouterState: () => getStatus().router.state,
        getMenuData: async () => {
          const [accountResponse, routingResponse, modeResponse] = await Promise.all([
            accounts.actions.list(),
            accounts.routingActions.status(),
            integrationActions.modeStatus(),
          ]);
          const activeAccountId =
            modeResponse.mode === "native-manual"
              ? modeResponse.activeAccountId
              : (routingResponse.globalPinAccountId ?? routingResponse.activeAccountId);
          return {
            integrationMode: modeResponse.mode,
            accounts: accountResponse.accounts.map((account) => ({
              accountId: account.id,
              label: account.displayName ?? account.email,
              enabled: account.enabled,
              selected:
                modeResponse.mode === "native-manual"
                  ? modeResponse.activeAccountId === account.id
                  : routingResponse.globalPinAccountId === account.id,
              active: activeAccountId === account.id,
              remainingPercent:
                account.quota?.assessment === "fresh"
                  ? effectiveQuotaRemainingPercent(account.quota.windows)
                  : null,
            })),
          };
        },
        revalidateMenuData: async () => {
          // Status reconciliation must finish before probing the account that
          // native Codex may have refreshed while Switcher was in the tray.
          const modeResponse = await integrationActions.modeStatus();
          const [accountResponse, routingResponse] = await Promise.all([
            accounts.actions.list(),
            accounts.routingActions.status(),
          ]);
          const activeAccountId =
            modeResponse.mode === "native-manual"
              ? modeResponse.activeAccountId
              : (routingResponse.globalPinAccountId ?? routingResponse.activeAccountId);
          if (activeAccountId === null) return;
          const activeAccount = accountResponse.accounts.find(
            (account) => account.id === activeAccountId,
          );
          if (
            activeAccount === undefined ||
            !activeAccount.enabled ||
            activeAccount.quota?.assessment === "fresh"
          ) {
            return;
          }
          const now = Date.now();
          const previousAttempt =
            trayQuotaAttemptAt.get(activeAccount.id) ?? Number.NEGATIVE_INFINITY;
          if (now - previousAttempt < 60_000) return;
          trayQuotaAttemptAt.set(activeAccount.id, now);
          await accounts.actions.refreshQuota(activeAccount.id, "tray-open");
        },
        selectAccount: async (accountId, expectedMode) => {
          const startedAt = performance.now();
          const action =
            expectedMode === "native-manual"
              ? "tray-select-native-account"
              : "tray-select-routing-account";
          try {
            const currentMode = await integrationActions.modeStatus();
            if (currentMode.mode !== expectedMode) {
              throw new Error("Integration mode changed while the tray menu was open");
            }
            if (expectedMode === "native-manual") {
              if (currentMode.activeAccountId === accountId) return;
              const response = await integrationActions.activateNativeAccount(accountId);
              if (
                response.errorCode !== null ||
                response.status.mode !== "native-manual" ||
                response.status.activeAccountId !== accountId
              ) {
                throw new Error("Native account activation did not complete");
              }
            } else {
              await accounts.routingActions.setGlobalPin(accountId);
            }
            developmentTrace.recordUserAction(action, "success", performance.now() - startedAt);
          } catch (error) {
            developmentTrace.recordUserAction(action, "error", performance.now() - startedAt);
            throw error;
          }
        },
        selectAutomatic: async (expectedMode) => {
          const startedAt = performance.now();
          try {
            if ((await integrationActions.modeStatus()).mode !== expectedMode) {
              throw new Error("Integration mode changed while the tray menu was open");
            }
            await accounts.routingActions.clearGlobalPin();
            developmentTrace.recordUserAction(
              "tray-select-automatic",
              "success",
              performance.now() - startedAt,
            );
          } catch (error) {
            developmentTrace.recordUserAction(
              "tray-select-automatic",
              "error",
              performance.now() - startedAt,
            );
            throw error;
          }
        },
        reportActionError: () => {
          if (!Notification.isSupported()) return;
          new Notification({
            title: localization.t("main:tray.accountSwitchFailedTitle"),
            body: localization.t("main:tray.accountSwitchFailedBody"),
            silent: true,
          }).show();
        },
        recordMenuOpened: () => {
          developmentTrace.recordUserAction("tray-open-menu");
        },
        openWindow: () => {
          developmentTrace.recordUserAction("tray-open-window");
          openWindow();
        },
        requestQuit: () => {
          developmentTrace.recordUserAction("tray-quit");
          requestQuit();
        },
        translate: (key, options) => localization.t(key, options),
        subscribeLanguageChange: (listener) => localization.subscribe(listener),
      }),
  });
  await application.lifecycle.start();
  // Binding reconciliation is safety-critical: showing a usable window before
  // fixing a stale Codex endpoint could race the first user request.
  try {
    const modeBeforeReconciliation = await integrationActions.modeStatus();
    const reconciliation = await integrationActions.reconcileManagedBinding();
    const [integrationStatus, modeAfterReconciliation] = await Promise.all([
      integrationActions.status(),
      integrationActions.modeStatus(),
    ]);
    logger.info("INTEGRATION_BINDING_RECONCILED", "Managed Codex binding was inspected", {
      compatibilityMode: activeCompatibilityMode,
      reconciliation,
      statusCode: integrationStatus.code,
      modeBefore: modeBeforeReconciliation.mode,
      modeAfter: modeAfterReconciliation.mode,
      modeErrorBefore: modeBeforeReconciliation.errorCode,
      modeErrorAfter: modeAfterReconciliation.errorCode,
    });
  } catch (error) {
    logger.error(
      "INTEGRATION_BINDING_RECONCILIATION_FAILED",
      "Managed Codex binding could not be reconciled",
      { compatibilityMode: activeCompatibilityMode, error },
    );
  }
  markStartupPhase("lifecycle-ready");
  logger.info("APP_SERVICES_STARTED", "Application services started");
  const shutdown = new ShutdownCoordinator({
    stopServices: () => application.lifecycle.stop(),
    exit: (code) => {
      app.exit(code);
    },
    reportFailure: (error) => {
      const message = safeErrorMessage(error, localization.t("main:dialogs.shutdownFallback"));
      logger.error("APP_SHUTDOWN_FAILED", "Application shutdown failed", { error });
      dialog.showErrorBox(localization.t("main:dialogs.shutdownTitle"), message);
    },
  });
  let postWindowStartupWorkStarted = false;
  startPostWindowStartupWork = () => {
    if (postWindowStartupWorkStarted || quitRequested) return;
    postWindowStartupWorkStarted = true;
    accountRuntimeForLaunch.current?.startBackgroundMaintenance();
    void sessionRetag
      .recoveryState()
      .then((recoveryState) => {
        logger.info("SESSION_HISTORY_RECOVERY_RECONCILED", "Session recovery state was inspected", {
          repairRequired: recoveryState.repairRequired,
          backupAvailable: recoveryState.backupAvailable,
        });
      })
      .catch((error: unknown) => {
        logger.error(
          "SESSION_HISTORY_RECOVERY_RECONCILIATION_FAILED",
          "Session recovery state could not be inspected",
          { error },
        );
      });
  };
  openWindow();
  markStartupPhase("window-created");
  if (process.platform === "win32") {
    const startupDeepLink = process.argv.find((argument) =>
      isTrustedDeepLink(argument, protocolScheme),
    );
    if (startupDeepLink !== undefined) pendingDeepLink = true;
  }
  if (pendingDeepLink) {
    pendingDeepLink = false;
    openWindowFromDeepLink?.();
  }

  app.on("before-quit", (event) => {
    quitRequested = true;
    shutdown.handleBeforeQuit(event);
  });
  app.on("activate", openWindow);
  app.on("child-process-gone", (_event, details) => {
    logger.error("CHILD_PROCESS_GONE", "An Electron child process exited unexpectedly", {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      serviceName: details.serviceName,
      name: details.name,
    });
  });
}

async function handleStartupFailure(error: unknown): Promise<void> {
  const localization = activeLocalization ?? fallbackLocalization;
  const translate = (key: TranslationKey) => localization.t(key);
  const title = translate("main:dialogs.startupTitle");
  const presentation = startupErrorPresentation(
    error,
    translate,
    translate("main:dialogs.startupFallback"),
    process.platform,
  );
  logger.error("APP_STARTUP_FAILED", "Application startup failed", { error });
  logger.flush();

  if (presentation.recovery === "macos-keychain") {
    const result = await dialog.showMessageBox({
      type: "error",
      title,
      message: presentation.message,
      detail: presentation.detail ?? "",
      buttons: [translate("main:dialogs.openKeychainAccess"), translate("main:dialogs.quit")],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (result.response === 0) {
      try {
        await openMacosKeychainAccess((applicationPath) => shell.openPath(applicationPath));
      } catch (openError) {
        logger.error("KEYCHAIN_ACCESS_OPEN_FAILED", "Keychain Access could not be opened", {
          error: openError,
        });
        logger.flush();
        dialog.showErrorBox(title, translate("main:dialogs.keychainOpenFailed"));
      }
    }
    app.exit(1);
    return;
  }

  dialog.showErrorBox(title, presentation.message);
  app.exit(1);
}

if (hasSingleInstanceLock) {
  void app
    .whenReady()
    .then(() => {
      registerProtocolClient();
      return startDesktopApplication();
    })
    .catch(handleStartupFailure);
}
