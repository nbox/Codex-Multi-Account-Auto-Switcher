import { useEffect, useState } from "react";

import type {
  AppStatusResponse,
  ManualUpgradeStatusResponse,
  SystemPreferencesResponse,
} from "@codex-switcher/shared-ipc";
import type { LocalePreference } from "@codex-switcher/localization";
import { useAppLocalization } from "../../localization.js";
import {
  DIAGNOSTICS_VISIBILITY_FORCED,
  readDiagnosticsVisibility,
  writeDiagnosticsVisibility,
} from "../../diagnostics-visibility.js";

export interface SettingsPanelProps {
  readonly status: AppStatusResponse | null;
  readonly quietMode?: boolean;
  readonly diagnosticsVisible?: boolean;
  readonly diagnosticsVisibilityForced?: boolean;
  readonly launchAtLogin?: SystemPreferencesResponse["launchAtLogin"];
  readonly compatibility?: SystemPreferencesResponse["compatibility"];
  readonly manualUpgrade?: ManualUpgradeStatusResponse | null;
  readonly pending?: boolean;
  readonly error?: string | null;
  readonly onQuietModeChange?: (enabled: boolean) => void;
  readonly onDiagnosticsVisibilityChange?: (visible: boolean) => void;
  readonly onLaunchAtLoginChange?: (enabled: boolean) => void;
  readonly onCompatibilityModeChange?: (mode: "standard" | "compatibility") => void;
  readonly onCheckManualUpgrade?: () => void;
  readonly onOpenManualUpgradePage?: () => void;
  readonly onLanguagePreferenceChange?: (preference: LocalePreference) => void;
}

export function SettingsPanel({
  status,
  quietMode = false,
  diagnosticsVisible = false,
  diagnosticsVisibilityForced = false,
  launchAtLogin = { supported: false, enabled: false },
  compatibility = {
    activeMode: "standard",
    selectedMode: "standard",
    restartRequired: false,
    activeFeatures: { quotaProbes: true, webSocketResponses: true },
  },
  manualUpgrade = null,
  pending = false,
  error = null,
  onQuietModeChange,
  onDiagnosticsVisibilityChange,
  onLaunchAtLoginChange,
  onCompatibilityModeChange,
  onCheckManualUpgrade,
  onOpenManualUpgradePage,
  onLanguagePreferenceChange,
}: SettingsPanelProps) {
  const { locale, t } = useAppLocalization();
  return (
    <section className="settings-panel" aria-labelledby="settings-title">
      <div className="settings-intro">
        <p className="section-kicker">{t("renderer:settings.kicker")}</p>
        <h2 id="settings-title">{t("renderer:settings.title")}</h2>
        <p>{t("renderer:settings.description")}</p>
      </div>
      <div className="settings-list">
        <article className="settings-row">
          <div>
            <strong>{t("common:language.label")}</strong>
            <span>{t("common:language.description")}</span>
          </div>
          <label className="settings-mode">
            <span>{t("common:language.label")}</span>
            <select
              aria-label={t("common:language.label")}
              disabled={pending || onLanguagePreferenceChange === undefined}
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
              {locale.supported.find(({ locale: item }) => item === locale.resolved)?.label ??
                locale.resolved}
            </span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.launchTitle")}</strong>
            <span>{t("renderer:settings.launchDescription")}</span>
          </div>
          <label className="settings-toggle">
            <input
              checked={launchAtLogin.enabled}
              disabled={pending || !launchAtLogin.supported || onLaunchAtLoginChange === undefined}
              onChange={(event) => onLaunchAtLoginChange?.(event.target.checked)}
              type="checkbox"
            />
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
          <label className="settings-mode">
            <span>{t("renderer:settings.mode")}</span>
            <select
              aria-label={t("renderer:settings.modeLabel")}
              disabled={pending || onCompatibilityModeChange === undefined}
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
              {compatibility.activeFeatures.webSocketResponses
                ? t("renderer:settings.httpWebSocket")
                : t("renderer:settings.httpOnly")}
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
                pending ||
                diagnosticsVisibilityForced ||
                onDiagnosticsVisibilityChange === undefined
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
          <label className="settings-toggle">
            <input
              checked={quietMode}
              disabled={pending || onQuietModeChange === undefined}
              onChange={(event) => onQuietModeChange?.(event.target.checked)}
              type="checkbox"
            />
            <span>{quietMode ? t("common:status.quiet") : t("common:status.enabled")}</span>
          </label>
        </article>
        <article className="settings-row">
          <div>
            <strong>{t("renderer:settings.updatesTitle")}</strong>
            <span>
              {manualUpgrade?.updateAvailable === true
                ? t("renderer:settings.updateAvailable", {
                    version: manualUpgrade.latestVersion,
                  })
                : t("renderer:settings.updateManual")}
            </span>
          </div>
          <span className="settings-actions">
            <button
              className="button"
              disabled={
                pending || manualUpgrade?.supported !== true || onCheckManualUpgrade === undefined
              }
              onClick={onCheckManualUpgrade}
              type="button"
            >
              {t("common:actions.check")}
            </button>
            <button
              className="button"
              disabled={
                pending ||
                manualUpgrade?.supported !== true ||
                onOpenManualUpgradePage === undefined
              }
              onClick={onOpenManualUpgradePage}
              type="button"
            >
              {t("common:actions.releasePage")}
            </button>
            <span className="settings-value">
              {manualUpgrade?.supported === true
                ? t("common:status.manual")
                : t("common:status.notConfigured")}
            </span>
          </span>
        </article>
      </div>
      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}
      <div className="settings-note" role="note">
        {t("renderer:settings.privacy")}
      </div>
    </section>
  );
}

export function SettingsScreen() {
  const localization = useAppLocalization();
  const { t } = localization;
  const [status, setStatus] = useState<AppStatusResponse | null>(null);
  const [quietMode, setQuietMode] = useState(false);
  const [launchAtLogin, setLaunchAtLogin] = useState<SystemPreferencesResponse["launchAtLogin"]>({
    supported: false,
    enabled: false,
  });
  const [compatibility, setCompatibility] = useState<SystemPreferencesResponse["compatibility"]>({
    activeMode: "standard",
    selectedMode: "standard",
    restartRequired: false,
    activeFeatures: { quotaProbes: true, webSocketResponses: true },
  });
  const [manualUpgrade, setManualUpgrade] = useState<ManualUpgradeStatusResponse | null>(null);
  const [diagnosticsVisible, setDiagnosticsVisible] = useState(readDiagnosticsVisibility);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void window.codexSwitcher
      .getAppStatus()
      .then((response) => {
        if (active) setStatus(response);
      })
      .catch(() => {
        // The rest of this screen is safe static policy information.
      });
    void window.codexSwitcher
      .getNotificationPreferences()
      .then((response) => {
        if (active) setQuietMode(response.quietMode);
      })
      .catch(() => {
        if (active) setError(t("renderer:settings.loadNotificationsError"));
      });
    void window.codexSwitcher
      .getSystemPreferences()
      .then((response) => {
        if (active) {
          setLaunchAtLogin(response.launchAtLogin);
          setCompatibility(response.compatibility);
        }
      })
      .catch(() => {
        if (active) setError(t("renderer:settings.loadSystemError"));
      });
    void window.codexSwitcher
      .getManualUpgradeStatus()
      .then((response) => {
        if (active) setManualUpgrade(response);
      })
      .catch(() => {
        if (active) setError(t("renderer:settings.loadUpgradeError"));
      });
    return () => {
      active = false;
    };
  }, [t]);

  const updateQuietMode = (enabled: boolean) => {
    setPending(true);
    setError(null);
    void window.codexSwitcher
      .setNotificationQuietMode(enabled)
      .then((response) => setQuietMode(response.quietMode))
      .catch(() => setError(t("renderer:settings.updateNotificationsError")))
      .finally(() => setPending(false));
  };

  const updateLaunchAtLogin = (enabled: boolean) => {
    setPending(true);
    setError(null);
    void window.codexSwitcher
      .setLaunchAtLogin(enabled)
      .then((response) => {
        setLaunchAtLogin(response.launchAtLogin);
        setCompatibility(response.compatibility);
      })
      .catch(() => setError(t("renderer:settings.updateLoginError")))
      .finally(() => setPending(false));
  };

  const updateCompatibilityMode = (mode: "standard" | "compatibility") => {
    setPending(true);
    setError(null);
    void window.codexSwitcher
      .setCompatibilityMode(mode)
      .then((response) => {
        setLaunchAtLogin(response.launchAtLogin);
        setCompatibility(response.compatibility);
      })
      .catch(() => setError(t("renderer:settings.updateCompatibilityError")))
      .finally(() => setPending(false));
  };

  const checkManualUpgrade = () => {
    setPending(true);
    setError(null);
    void window.codexSwitcher
      .checkManualUpgrade()
      .then(setManualUpgrade)
      .catch(() => setError(t("renderer:settings.checkUpgradeError")))
      .finally(() => setPending(false));
  };

  const openManualUpgradePage = () => {
    setPending(true);
    setError(null);
    void window.codexSwitcher
      .openManualUpgradePage()
      .catch(() => setError(t("renderer:settings.openUpgradeError")))
      .finally(() => setPending(false));
  };

  return (
    <SettingsPanel
      error={error}
      diagnosticsVisibilityForced={DIAGNOSTICS_VISIBILITY_FORCED}
      diagnosticsVisible={diagnosticsVisible}
      compatibility={compatibility}
      launchAtLogin={launchAtLogin}
      manualUpgrade={manualUpgrade}
      onCheckManualUpgrade={checkManualUpgrade}
      onDiagnosticsVisibilityChange={(visible) => {
        writeDiagnosticsVisibility(visible);
        setDiagnosticsVisible(visible);
      }}
      onCompatibilityModeChange={updateCompatibilityMode}
      onLaunchAtLoginChange={updateLaunchAtLogin}
      onLanguagePreferenceChange={(preference) => {
        setPending(true);
        setError(null);
        void localization
          .setPreference(preference)
          .catch(() => setError(t("renderer:settings.updateLanguageError")))
          .finally(() => setPending(false));
      }}
      onOpenManualUpgradePage={openManualUpgradePage}
      onQuietModeChange={updateQuietMode}
      pending={pending}
      quietMode={quietMode}
      status={status}
    />
  );
}
