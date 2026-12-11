import { useEffect, useState } from "react";

import type {
  AppStatusResponse,
  ManualUpgradeStatusResponse,
  SystemPreferencesResponse,
  UsageHistoryBudgetBytes,
  UsageHistoryStorage,
} from "@codex-switcher/shared-ipc";
import type { LocalePreference } from "@codex-switcher/localization";
import { ActivityIndicator } from "../../components/activity-indicator.js";
import { useAppLocalization } from "../../localization.js";
import {
  DIAGNOSTICS_VISIBILITY_FORCED,
  readDiagnosticsVisibility,
  writeDiagnosticsVisibility,
} from "../../diagnostics-visibility.js";

export type SettingsPendingAction =
  | "language"
  | "launch-at-login"
  | "compatibility"
  | "detailed-logging"
  | "quota-pool-overlay"
  | "quiet-mode"
  | "usage-history-budget"
  | "check-upgrade"
  | "open-upgrade";

export interface SettingsPanelProps {
  readonly status: AppStatusResponse | null;
  readonly quietMode?: boolean;
  readonly diagnosticsVisible?: boolean;
  readonly diagnosticsVisibilityForced?: boolean;
  readonly detailedLogging?: SystemPreferencesResponse["detailedLogging"];
  readonly launchAtLogin?: SystemPreferencesResponse["launchAtLogin"];
  readonly compatibility?: SystemPreferencesResponse["compatibility"];
  readonly quotaPoolOverlay?: SystemPreferencesResponse["quotaPoolOverlay"];
  readonly manualUpgrade?: ManualUpgradeStatusResponse | null;
  readonly usageHistory?: UsageHistoryStorage | null;
  readonly usageHistoryLoading?: boolean;
  readonly pendingAction?: SettingsPendingAction | null;
  readonly error?: string | null;
  readonly upgradeError?: string | null;
  readonly onQuietModeChange?: (enabled: boolean) => void;
  readonly onDiagnosticsVisibilityChange?: (visible: boolean) => void;
  readonly onDetailedLoggingChange?: (enabled: boolean) => void;
  readonly onLaunchAtLoginChange?: (enabled: boolean) => void;
  readonly onCompatibilityModeChange?: (mode: "standard" | "compatibility") => void;
  readonly onQuotaPoolOverlayChange?: (enabled: boolean) => void;
  readonly onCheckManualUpgrade?: () => void;
  readonly onOpenManualUpgradePage?: () => void;
  readonly onLanguagePreferenceChange?: (preference: LocalePreference) => void;
  readonly onUsageHistoryBudgetChange?: (budgetBytes: UsageHistoryBudgetBytes) => void;
}

export function SettingsPanel({
  status,
  quietMode = false,
  diagnosticsVisible = false,
  diagnosticsVisibilityForced = false,
  detailedLogging = { enabled: false, expiresAt: null },
  launchAtLogin = { supported: false, enabled: false },
  compatibility = {
    activeMode: "standard",
    selectedMode: "standard",
    restartRequired: false,
    activeFeatures: { quotaProbes: true, webSocketResponses: false },
  },
  quotaPoolOverlay = { enabled: true, restartRequired: false },
  manualUpgrade = null,
  usageHistory = null,
  usageHistoryLoading = false,
  pendingAction = null,
  error = null,
  upgradeError = null,
  onQuietModeChange,
  onDiagnosticsVisibilityChange,
  onDetailedLoggingChange,
  onLaunchAtLoginChange,
  onCompatibilityModeChange,
  onQuotaPoolOverlayChange,
  onCheckManualUpgrade,
  onOpenManualUpgradePage,
  onLanguagePreferenceChange,
  onUsageHistoryBudgetChange,
}: SettingsPanelProps) {
  const { locale, t } = useAppLocalization();
  const busy = pendingAction !== null;
  const version = status?.appVersion ?? manualUpgrade?.currentVersion;
  return (
    <section className="settings-panel" aria-labelledby="settings-title">
      <div className="settings-intro">
        <div>
          <p className="section-kicker">{t("renderer:settings.kicker")}</p>
          <h2 id="settings-title">{t("renderer:settings.title")}</h2>
        </div>
        {version === undefined ? null : (
          <span className="settings-value">{t("renderer:settings.appVersion", { version })}</span>
        )}
      </div>
      <div className="settings-list">
        <article className="settings-row">
          <div>
            <strong>{t("common:language.label")}</strong>
            <span>{t("common:language.description")}</span>
          </div>
          <label aria-busy={pendingAction === "language"} className="settings-mode">
            <span>{t("common:language.label")}</span>
            <select
              aria-label={t("common:language.label")}
              disabled={busy || onLanguagePreferenceChange === undefined}
              onChange={(event) => {
                const selected = event.target.value;
                const preference = locale.supported.some(({ locale: item }) => item === selected)
                  ? (selected as LocalePreference)
                  : "system";
                onLanguagePreferenceChange?.(preference);
              }}
              value={locale.preference}
            >
              <option value="system">{t("common:language.system")}</option>
              {locale.supported.map((item) => (
                <option key={item.locale} value={item.locale}>
                  {item.label}
                </option>
              ))}
            </select>
            <span className="settings-value">
              {pendingAction === "language" ? <ActivityIndicator /> : null}
              {pendingAction === "language"
                ? t("renderer:settings.saving")
                : (locale.supported.find(({ locale: item }) => item === locale.resolved)?.label ??
                  locale.resolved)}
            </span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.usageHistoryTitle")}</strong>
            <span>{t("renderer:settings.usageHistoryDescription")}</span>
          </div>
          <label
            aria-busy={usageHistoryLoading || pendingAction === "usage-history-budget"}
            className="settings-mode"
          >
            <span>{t("renderer:settings.usageHistoryLimit")}</span>
            <select
              aria-label={t("renderer:settings.usageHistoryLimit")}
              disabled={busy || usageHistory === null || onUsageHistoryBudgetChange === undefined}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (
                  value === 50 * 1024 * 1024 ||
                  value === 100 * 1024 * 1024 ||
                  value === 250 * 1024 * 1024 ||
                  value === 500 * 1024 * 1024
                ) {
                  onUsageHistoryBudgetChange?.(value);
                }
              }}
              value={usageHistory?.budgetBytes ?? ""}
            >
              {usageHistory === null ? (
                <option value="">
                  {usageHistoryLoading
                    ? t("renderer:settings.loading")
                    : t("common:status.unavailable")}
                </option>
              ) : null}
              {[50, 100, 250, 500].map((megabytes) => (
                <option key={megabytes} value={megabytes * 1024 * 1024}>
                  {t("renderer:settings.usageHistoryLimitOption", {
                    count: megabytes,
                  })}
                </option>
              ))}
            </select>
            {usageHistory === null ? null : (
              <span className="settings-value">
                {pendingAction === "usage-history-budget" ? <ActivityIndicator /> : null}
                {pendingAction === "usage-history-budget"
                  ? t("renderer:settings.saving")
                  : t("renderer:settings.usageHistoryCurrent", {
                      used: new Intl.NumberFormat(locale.formatLocale, {
                        maximumFractionDigits: 1,
                      }).format(usageHistory.usedBytes / 1024 / 1024),
                      limit: usageHistory.budgetBytes / 1024 / 1024,
                    })}
              </span>
            )}
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.launchTitle")}</strong>
            <span>{t("renderer:settings.launchDescription")}</span>
          </div>
          <label aria-busy={pendingAction === "launch-at-login"} className="settings-toggle">
            <input
              checked={launchAtLogin.enabled}
              disabled={busy || !launchAtLogin.supported || onLaunchAtLoginChange === undefined}
              onChange={(event) => onLaunchAtLoginChange?.(event.target.checked)}
              type="checkbox"
            />
            {pendingAction === "launch-at-login" ? <ActivityIndicator /> : null}
            <span>
              {launchAtLogin.supported
                ? launchAtLogin.enabled
                  ? t("common:status.enabled")
                  : t("common:status.disabled")
                : t("renderer:settings.packagedOnly")}
            </span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.protocolTitle")}</strong>
            <span>{t("renderer:settings.protocolDescription")}</span>
            {compatibility.restartRequired ? (
              <span className="settings-restart" role="status">
                {t("renderer:settings.restartRequired", {
                  active: t(`common:status.${compatibility.activeMode}`),
                  selected: t(`common:status.${compatibility.selectedMode}`),
                })}
              </span>
            ) : null}
          </div>
          <label aria-busy={pendingAction === "compatibility"} className="settings-mode">
            <span>{t("renderer:settings.mode")}</span>
            <select
              aria-label={t("renderer:settings.modeLabel")}
              disabled={busy || onCompatibilityModeChange === undefined}
              onChange={(event) =>
                onCompatibilityModeChange?.(
                  event.target.value === "compatibility" ? "compatibility" : "standard",
                )
              }
              value={compatibility.selectedMode}
            >
              <option value="standard">{t("common:status.standard")}</option>
              <option value="compatibility">{t("common:status.compatibility")}</option>
            </select>
            <span className="settings-value">
              {pendingAction === "compatibility" ? <ActivityIndicator /> : null}
              {pendingAction === "compatibility"
                ? t("renderer:settings.saving")
                : compatibility.activeFeatures.quotaProbes
                  ? t("renderer:settings.httpWebSocket")
                  : t("renderer:settings.httpOnly")}
            </span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.quotaPoolOverlayTitle")}</strong>
            <span>{t("renderer:settings.quotaPoolOverlayDescription")}</span>
            <span>{t("renderer:settings.quotaPoolOverlayDisableDescription")}</span>
            {quotaPoolOverlay.restartRequired ? (
              <span className="settings-restart" role="status">
                {t("renderer:settings.quotaPoolOverlayRestartRequired")}
              </span>
            ) : null}
          </div>
          <label aria-busy={pendingAction === "quota-pool-overlay"} className="settings-toggle">
            <input
              aria-label={t("renderer:settings.quotaPoolOverlayTitle")}
              checked={quotaPoolOverlay.enabled}
              disabled={busy || onQuotaPoolOverlayChange === undefined}
              onChange={(event) => onQuotaPoolOverlayChange?.(event.target.checked)}
              type="checkbox"
            />
            {pendingAction === "quota-pool-overlay" ? <ActivityIndicator /> : null}
            <span>
              {pendingAction === "quota-pool-overlay"
                ? t("renderer:settings.saving")
                : t(`common:status.${quotaPoolOverlay.enabled ? "enabled" : "disabled"}`)}
            </span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.routerTitle")}</strong>
            <span>{t("renderer:settings.routerDescription")}</span>
          </div>
          <span className="settings-value">
            {status?.router.port
              ? t("renderer:settings.port", { port: status.router.port })
              : t("common:status.localOnly")}
          </span>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.diagnosticsTitle")}</strong>
            <span>
              {diagnosticsVisibilityForced
                ? t("renderer:settings.diagnosticsDevelopmentDescription")
                : t("renderer:settings.diagnosticsDescription")}
            </span>
          </div>
          <label className="settings-toggle">
            <input
              checked={diagnosticsVisible}
              disabled={
                busy || diagnosticsVisibilityForced || onDiagnosticsVisibilityChange === undefined
              }
              onChange={(event) => onDiagnosticsVisibilityChange?.(event.target.checked)}
              type="checkbox"
            />
            <span>
              {diagnosticsVisible ? t("common:status.enabled") : t("common:status.disabled")}
            </span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.detailedLoggingTitle")}</strong>
            <span>{t("renderer:settings.detailedLoggingDescription")}</span>
          </div>
          <label aria-busy={pendingAction === "detailed-logging"} className="settings-toggle">
            <input
              aria-label={t("renderer:settings.detailedLoggingTitle")}
              checked={detailedLogging.enabled}
              disabled={busy || onDetailedLoggingChange === undefined}
              onChange={(event) => onDetailedLoggingChange?.(event.target.checked)}
              type="checkbox"
            />
            {pendingAction === "detailed-logging" ? <ActivityIndicator /> : null}
            <span>
              {detailedLogging.enabled && detailedLogging.expiresAt !== null
                ? t("renderer:settings.detailedLoggingUntil", {
                    date: new Intl.DateTimeFormat(locale.formatLocale, {
                      dateStyle: "short",
                      timeStyle: "short",
                    }).format(new Date(detailedLogging.expiresAt)),
                  })
                : t("common:status.disabled")}
            </span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.closeTitle")}</strong>
            <span>{t("renderer:settings.closeDescription")}</span>
          </div>
          <span className="settings-value">
            {status?.closeToTray === true
              ? t("common:status.enabled")
              : t("common:status.disabled")}
          </span>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.notificationsTitle")}</strong>
            <span>{t("renderer:settings.notificationsDescription")}</span>
          </div>
          <label aria-busy={pendingAction === "quiet-mode"} className="settings-toggle">
            <input
              checked={quietMode}
              disabled={busy || onQuietModeChange === undefined}
              onChange={(event) => onQuietModeChange?.(event.target.checked)}
              type="checkbox"
            />
            {pendingAction === "quiet-mode" ? <ActivityIndicator /> : null}
            <span>{quietMode ? t("common:status.quiet") : t("common:status.enabled")}</span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.updatesTitle")}</strong>
            <span aria-live="polite">
              {manualUpgrade?.updateAvailable === true && manualUpgrade.latestVersion !== null
                ? t("renderer:settings.updateAvailable", {
                    version: manualUpgrade.latestVersion,
                  })
                : manualUpgrade?.checkedAt != null
                  ? t("renderer:settings.upToDate")
                  : manualUpgrade?.supported === false
                    ? t("common:status.notConfigured")
                    : t("renderer:settings.updateManual")}
            </span>
            {upgradeError === null ? null : (
              <span className="settings-update-error" role="alert">
                {upgradeError}
              </span>
            )}
          </div>
          <span className="settings-actions">
            <button
              aria-busy={pendingAction === "check-upgrade"}
              className="button"
              disabled={
                busy || manualUpgrade?.supported !== true || onCheckManualUpgrade === undefined
              }
              onClick={onCheckManualUpgrade}
              type="button"
            >
              {pendingAction === "check-upgrade" ? <ActivityIndicator /> : null}
              {t("common:actions.check")}
            </button>
            <button
              aria-busy={pendingAction === "open-upgrade"}
              className="button"
              disabled={
                busy || manualUpgrade?.supported !== true || onOpenManualUpgradePage === undefined
              }
              onClick={onOpenManualUpgradePage}
              type="button"
            >
              {pendingAction === "open-upgrade" ? <ActivityIndicator /> : null}
              {t("common:actions.releasePage")}
            </button>
          </span>
        </article>
      </div>
      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}

export function SettingsScreen() {
  const localization = useAppLocalization();
  const { t } = localization;
  const [status, setStatus] = useState<AppStatusResponse | null>(null);
  const [quietMode, setQuietMode] = useState(false);
  const [notificationsLoaded, setNotificationsLoaded] = useState(false);
  const [systemLoaded, setSystemLoaded] = useState(false);
  const [launchAtLogin, setLaunchAtLogin] = useState<SystemPreferencesResponse["launchAtLogin"]>({
    supported: false,
    enabled: false,
  });
  const [compatibility, setCompatibility] = useState<SystemPreferencesResponse["compatibility"]>({
    activeMode: "standard",
    selectedMode: "standard",
    restartRequired: false,
    activeFeatures: { quotaProbes: true, webSocketResponses: false },
  });
  const [detailedLogging, setDetailedLogging] = useState<
    SystemPreferencesResponse["detailedLogging"]
  >({ enabled: false, expiresAt: null });
  const [quotaPoolOverlay, setQuotaPoolOverlay] = useState<
    SystemPreferencesResponse["quotaPoolOverlay"]
  >({ enabled: true, restartRequired: false });
  const [manualUpgrade, setManualUpgrade] = useState<ManualUpgradeStatusResponse | null>(null);
  const [usageHistory, setUsageHistory] = useState<UsageHistoryStorage | null>(null);
  const [diagnosticsVisible, setDiagnosticsVisible] = useState(readDiagnosticsVisibility);
  const [usageHistoryLoading, setUsageHistoryLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<SettingsPendingAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const appStatusRequest = window.codexSwitcher.getAppStatus();
    const notificationRequest = window.codexSwitcher.getNotificationPreferences();
    const systemPreferencesRequest = window.codexSwitcher.getSystemPreferences();
    const upgradeRequest = window.codexSwitcher.getManualUpgradeStatus();
    const usageHistoryRequest = window.codexSwitcher.getUsageHistoryStatus();
    void appStatusRequest
      .then((response) => {
        if (active) setStatus(response);
      })
      .catch(() => {
        // The rest of this screen is safe static policy information.
      });
    void notificationRequest
      .then((response) => {
        if (active) {
          setQuietMode(response.quietMode);
          setNotificationsLoaded(true);
        }
      })
      .catch(() => {
        if (active) setError(t("renderer:settings.loadNotificationsError"));
      });
    void systemPreferencesRequest
      .then((response) => {
        if (active) {
          setLaunchAtLogin(response.launchAtLogin);
          setCompatibility(response.compatibility);
          setDetailedLogging(response.detailedLogging);
          setQuotaPoolOverlay(response.quotaPoolOverlay);
          setSystemLoaded(true);
        }
      })
      .catch(() => {
        if (active) setError(t("renderer:settings.loadSystemError"));
      });
    void upgradeRequest
      .then((response) => {
        if (active) setManualUpgrade(response);
      })
      .catch(() => {
        if (active) setUpgradeError(t("renderer:settings.loadUpgradeError"));
      });
    void usageHistoryRequest
      .then((response) => {
        if (active) setUsageHistory(response.storage);
      })
      .catch(() => {
        if (active) setError(t("renderer:settings.loadUsageHistoryError"));
      })
      .finally(() => {
        if (active) setUsageHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  const updateQuietMode = (enabled: boolean) => {
    setPendingAction("quiet-mode");
    setError(null);
    void window.codexSwitcher
      .setNotificationQuietMode(enabled)
      .then((response) => setQuietMode(response.quietMode))
      .catch(() => setError(t("renderer:settings.updateNotificationsError")))
      .finally(() => setPendingAction(null));
  };

  const updateLaunchAtLogin = (enabled: boolean) => {
    setPendingAction("launch-at-login");
    setError(null);
    void window.codexSwitcher
      .setLaunchAtLogin(enabled)
      .then((response) => {
        setLaunchAtLogin(response.launchAtLogin);
        setCompatibility(response.compatibility);
      })
      .catch(() => setError(t("renderer:settings.updateLoginError")))
      .finally(() => setPendingAction(null));
  };

  const updateCompatibilityMode = (mode: "standard" | "compatibility") => {
    setPendingAction("compatibility");
    setError(null);
    void window.codexSwitcher
      .setCompatibilityMode(mode)
      .then((response) => {
        setLaunchAtLogin(response.launchAtLogin);
        setCompatibility(response.compatibility);
      })
      .catch(() => setError(t("renderer:settings.updateCompatibilityError")))
      .finally(() => setPendingAction(null));
  };

  const updateDetailedLogging = (enabled: boolean) => {
    setPendingAction("detailed-logging");
    setError(null);
    void window.codexSwitcher
      .setDetailedLogging(enabled)
      .then((response) => setDetailedLogging(response.detailedLogging))
      .catch(() => setError(t("renderer:settings.updateDetailedLoggingError")))
      .finally(() => setPendingAction(null));
  };

  const updateQuotaPoolOverlay = (enabled: boolean) => {
    setPendingAction("quota-pool-overlay");
    setError(null);
    void window.codexSwitcher
      .setQuotaPoolOverlay(enabled)
      .then((response) => setQuotaPoolOverlay(response.quotaPoolOverlay))
      .catch(() => setError(t("renderer:settings.updateQuotaPoolOverlayError")))
      .finally(() => setPendingAction(null));
  };

  const checkManualUpgrade = () => {
    setPendingAction("check-upgrade");
    setUpgradeError(null);
    void window.codexSwitcher
      .checkManualUpgrade()
      .then(setManualUpgrade)
      .catch(() => setUpgradeError(t("renderer:settings.checkUpgradeError")))
      .finally(() => setPendingAction(null));
  };

  const openManualUpgradePage = () => {
    setPendingAction("open-upgrade");
    setUpgradeError(null);
    void window.codexSwitcher
      .openManualUpgradePage()
      .catch(() => setUpgradeError(t("renderer:settings.openUpgradeError")))
      .finally(() => setPendingAction(null));
  };

  const updateUsageHistoryBudget = (budgetBytes: UsageHistoryBudgetBytes) => {
    setPendingAction("usage-history-budget");
    setError(null);
    void window.codexSwitcher
      .setUsageHistoryBudget(budgetBytes)
      .then((response) => setUsageHistory(response.storage))
      .catch(() => setError(t("renderer:settings.updateUsageHistoryError")))
      .finally(() => setPendingAction(null));
  };

  return (
    <SettingsPanel
      error={error}
      upgradeError={upgradeError}
      diagnosticsVisibilityForced={DIAGNOSTICS_VISIBILITY_FORCED}
      diagnosticsVisible={diagnosticsVisible}
      detailedLogging={detailedLogging}
      compatibility={compatibility}
      launchAtLogin={launchAtLogin}
      usageHistoryLoading={usageHistoryLoading}
      manualUpgrade={manualUpgrade}
      onCheckManualUpgrade={checkManualUpgrade}
      onDiagnosticsVisibilityChange={(visible) => {
        writeDiagnosticsVisibility(visible);
        setDiagnosticsVisible(visible);
      }}
      {...(systemLoaded
        ? {
            onDetailedLoggingChange: updateDetailedLogging,
            onCompatibilityModeChange: updateCompatibilityMode,
            onLaunchAtLoginChange: updateLaunchAtLogin,
            onQuotaPoolOverlayChange: updateQuotaPoolOverlay,
          }
        : {})}
      onLanguagePreferenceChange={(preference) => {
        setPendingAction("language");
        setError(null);
        void localization
          .setPreference(preference)
          .catch(() => setError(t("renderer:settings.updateLanguageError")))
          .finally(() => setPendingAction(null));
      }}
      onOpenManualUpgradePage={openManualUpgradePage}
      {...(notificationsLoaded ? { onQuietModeChange: updateQuietMode } : {})}
      pendingAction={pendingAction}
      quietMode={quietMode}
      quotaPoolOverlay={quotaPoolOverlay}
      status={status}
      usageHistory={usageHistory}
      onUsageHistoryBudgetChange={updateUsageHistoryBudget}
    />
  );
}
