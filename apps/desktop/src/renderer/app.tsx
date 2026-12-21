import { useEffect, useRef, useState, type ReactNode } from "react";

import { effectiveQuotaRemainingPercent } from "@codex-switcher/core";

import { ActivityIndicator } from "./components/activity-indicator.js";
import { FindInPageBar } from "./components/find-in-page-bar.js";
import { UpdateAvailableDialog } from "./components/update-available-dialog.js";
import { RecoveryStatus } from "./components/recovery-status.js";
import { NativeSwitchGuardStatus } from "./components/native-switch-guard-banner.js";
import { navigationItems, readRouteFromHash, routeToHash, type AppRoute } from "./navigation.js";
import { OverviewScreen } from "./features/overview/overview-screen.js";
import { markSetupGuideSeen, readSetupGuideFirstLaunch } from "./features/overview/setup-guide.js";
import { IntegrationScreen } from "./features/integration/integration-screen.js";
import { UsageScreen } from "./features/usage/usage-screen.js";
import { DiagnosticsScreen } from "./features/diagnostics/diagnostics-screen.js";
import { SettingsScreen } from "./features/settings/settings-screen.js";
import { StorageScreen } from "./features/storage/storage-screen.js";
import { CodexVersionsScreen } from "./features/versions/codex-versions-screen.js";
import { APP_SUMMARY_CHANGED_EVENT } from "./app-summary-events.js";
import { useAppLocalization } from "./localization.js";
import {
  DIAGNOSTICS_VISIBILITY_CHANGED_EVENT,
  readDiagnosticsVisibility,
} from "./diagnostics-visibility.js";

function NavigationIcon({ route }: { route: AppRoute }): ReactNode {
  const paths: Record<AppRoute, ReactNode> = {
    dashboard: <path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z" />,
    usage: (
      <>
        <path d="M5 20V10m7 10V4m7 16v-7" />
        <path d="M3 20h18" />
      </>
    ),
    storage: (
      <>
        <path d="M4 7h16M9 7V4h6v3m-9 0 1 14h10l1-14" />
        <path d="M10 11v6m4-6v6" />
      </>
    ),
    integration: <path d="M8 12h8m-6-4 4 4-4 4M5 5v14m14-14v14" />,
    versions: (
      <>
        <path d="M12 3v12m-4-4 4 4 4-4" />
        <path d="M5 19h14" />
      </>
    ),
    diagnostics: (
      <>
        <path d="M4 18V6m16 12V6M8 8h8M8 12h8M8 16h5" />
        <circle cx="4" cy="4" r="1" />
        <circle cx="20" cy="4" r="1" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19 12a7 7 0 0 0-.1-1l2-1.6-2-3.4-2.4 1a8 8 0 0 0-1.7-1L14.5 3h-5l-.4 3a8 8 0 0 0-1.7 1L5 6 3 9.4 5.1 11a7 7 0 0 0 0 2L3 14.6 5 18l2.4-1a8 8 0 0 0 1.7 1l.4 3h5l.4-3a8 8 0 0 0 1.7-1l2.4 1 2-3.4-2.1-1.6a7 7 0 0 0 .1-1Z" />
      </>
    ),
  };

  return (
    <svg aria-hidden="true" className="navigation-icon" viewBox="0 0 24 24">
      {paths[route]}
    </svg>
  );
}

export function PrimaryNavigation({
  activeRoute,
  diagnosticsVisible = true,
}: {
  activeRoute: AppRoute;
  diagnosticsVisible?: boolean;
}) {
  const { t } = useAppLocalization();
  const visibleItems = diagnosticsVisible
    ? navigationItems
    : navigationItems.filter(({ route }) => route !== "diagnostics");
  return (
    <nav aria-label={t("common:navigation.primary")}>
      <ul className="navigation-list">
        {visibleItems.map((item) => (
          <li key={item.route}>
            <a
              aria-current={activeRoute === item.route ? "page" : undefined}
              href={routeToHash(item.route)}
            >
              <NavigationIcon route={item.route} />
              <span>{t(`common:navigation.${item.route}`)}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function SidebarRouterStatus() {
  const { t } = useAppLocalization();
  const [online, setOnline] = useState<boolean | null>(null);
  const [accountCount, setAccountCount] = useState<number | null>(null);
  const [integrationMode, setIntegrationMode] = useState<
    "automatic-router" | "native-manual" | null
  >(null);
  const [activeAccount, setActiveAccount] = useState<{
    readonly label: string;
    readonly remainingPercent: number | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshRevision = 0;
    const refresh = () => {
      const revision = ++refreshRevision;
      void Promise.all([
        window.codexSwitcher.getAppStatus(),
        window.codexSwitcher.listAccounts(),
        window.codexSwitcher.getIntegrationMode(),
        window.codexSwitcher.getRoutingStatus(),
      ])
        .then(([status, accounts, mode, routing]) => {
          if (!active || revision !== refreshRevision) return;
          setOnline(status.router.state === "running");
          setAccountCount(accounts.accounts.length);
          setIntegrationMode(mode.mode);
          const activeAccountId =
            mode.mode === "native-manual"
              ? mode.activeAccountId
              : (routing.globalPinAccountId ?? routing.activeAccountId);
          const selected = accounts.accounts.find((account) => account.id === activeAccountId);
          setActiveAccount(
            selected === undefined
              ? null
              : {
                  label: selected.displayName ?? selected.email,
                  remainingPercent:
                    selected.quota?.assessment === "fresh"
                      ? effectiveQuotaRemainingPercent(selected.quota.windows)
                      : null,
                },
          );
        })
        .catch(() => {
          if (active && revision === refreshRevision) setOnline(false);
        })
        .finally(() => {
          if (active && revision === refreshRevision) setLoading(false);
        });
    };
    const scheduleRefresh = () => {
      if (!active || refreshTimer !== null) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refresh();
      }, 100);
    };
    refresh();
    const unsubscribeUsage = window.codexSwitcher.onUsageChanged(scheduleRefresh);
    window.addEventListener("focus", refresh);
    window.addEventListener(APP_SUMMARY_CHANGED_EVENT, refresh);
    return () => {
      active = false;
      refreshRevision += 1;
      unsubscribeUsage();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(APP_SUMMARY_CHANGED_EVENT, refresh);
    };
  }, []);

  return (
    <div aria-busy={loading} className="sidebar-status" role="status">
      {loading ? (
        <ActivityIndicator />
      ) : (
        <span
          className={`status-dot${online === true ? " status-dot--online" : ""}`}
          aria-hidden="true"
        />
      )}
      <span className="sidebar-status__content">
        <strong>
          {loading
            ? t("renderer:app.loadingSummary")
            : accountCount === null
              ? t("renderer:app.localService")
              : t("renderer:app.accountsCount", { count: accountCount })}
        </strong>
        <small>
          {loading
            ? t("common:status.notChecked")
            : integrationMode === null
              ? online
                ? t("common:status.online")
                : t("common:status.offline")
              : t(`renderer:app.integrationMode.${integrationMode}`)}
        </small>
        {activeAccount === null ? null : (
          <span className="sidebar-active-account" title={activeAccount.label}>
            <span className="sidebar-active-account__label">
              {t(
                integrationMode === "automatic-router"
                  ? "renderer:app.activeAccountLastSelected"
                  : "renderer:app.activeAccountNative",
              )}
            </span>
            <span className="sidebar-active-account__name">{activeAccount.label}</span>
            <span className="sidebar-active-account__quota">
              <strong>
                {activeAccount.remainingPercent === null
                  ? t("renderer:app.quotaUnavailable")
                  : `${Math.round(activeAccount.remainingPercent)}%`}
              </strong>
              <span
                aria-label={t("renderer:app.remainingQuota")}
                className="sidebar-active-account__meter"
                role="img"
              >
                <span
                  style={{
                    width: `${Math.max(0, Math.min(100, activeAccount.remainingPercent ?? 0))}%`,
                  }}
                />
              </span>
            </span>
          </span>
        )}
      </span>
    </div>
  );
}

export function App() {
  const { t } = useAppLocalization();
  const [activeRoute, setActiveRoute] = useState<AppRoute>(() =>
    readRouteFromHash(window.location.hash),
  );
  const [diagnosticsVisible, setDiagnosticsVisible] = useState(readDiagnosticsVisibility);
  const [manualUpgrade, setManualUpgrade] = useState<Awaited<
    ReturnType<typeof window.codexSwitcher.getManualUpgradeStatus>
  > | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  const [findInPageOpen, setFindInPageOpen] = useState(false);
  const [setupGuideFirstLaunch] = useState(readSetupGuideFirstLaunch);
  const [setupGuideExpanded, setSetupGuideExpanded] = useState(setupGuideFirstLaunch);
  const pageTitle = useRef<HTMLHeadingElement>(null);
  const previousRoute = useRef(activeRoute);
  const updatesDisabledRef = useRef(false);

  useEffect(() => {
    updatesDisabledRef.current = manualUpgrade?.updatesDisabled === true;
  }, [manualUpgrade?.updatesDisabled]);

  useEffect(() => {
    const handleHashChange = () => {
      setActiveRoute(readRouteFromHash(window.location.hash));
      setFindInPageOpen(false);
      void window.codexSwitcher.stopFindInPage();
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, []);

  useEffect(() => {
    const handleFindShortcut = (event: KeyboardEvent) => {
      if (event.key === "Escape" && findInPageOpen) {
        event.preventDefault();
        setFindInPageOpen(false);
        void window.codexSwitcher.stopFindInPage();
        return;
      }
      if (event.key.toLowerCase() !== "f" || (!event.metaKey && !event.ctrlKey) || event.altKey) {
        return;
      }
      if (manualUpgrade?.updateAvailable === true) return;
      event.preventDefault();
      setFindInPageOpen(true);
    };
    window.addEventListener("keydown", handleFindShortcut);
    return () => window.removeEventListener("keydown", handleFindShortcut);
  }, [findInPageOpen, manualUpgrade?.updateAvailable]);

  useEffect(() => {
    let active = true;
    let checking = false;
    const checkForUpdates = () => {
      if (!active || checking || updatesDisabledRef.current) return;
      checking = true;
      void window.codexSwitcher
        .checkManualUpgrade()
        .then((status) => {
          if (active) setManualUpgrade(status);
        })
        .catch(() => {
          // Update checks are best-effort and must not block startup.
        })
        .finally(() => {
          checking = false;
        });
    };
    checkForUpdates();
    const timer = window.setInterval(checkForUpdates, 60 * 60 * 1_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const saveUpdatePreferences = async (skipVersion: boolean, disableUpdates: boolean) => {
    if (manualUpgrade?.latestVersion === null || manualUpgrade?.latestVersion === undefined) return;
    const status = await window.codexSwitcher.setManualUpgradePreferences(
      manualUpgrade.latestVersion,
      skipVersion,
      disableUpdates,
    );
    setManualUpgrade(status);
    setDismissedUpdateVersion(manualUpgrade.latestVersion);
  };

  const downloadUpdate = async (skipVersion: boolean, disableUpdates: boolean) => {
    await saveUpdatePreferences(skipVersion, disableUpdates);
    await window.codexSwitcher.openManualUpgradeDownload();
  };

  useEffect(() => {
    const handleVisibilityChange = (event: Event) => {
      setDiagnosticsVisible((event as CustomEvent<boolean>).detail);
    };
    window.addEventListener(DIAGNOSTICS_VISIBILITY_CHANGED_EVENT, handleVisibilityChange);
    return () => {
      window.removeEventListener(DIAGNOSTICS_VISIBILITY_CHANGED_EVENT, handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (previousRoute.current !== activeRoute) pageTitle.current?.focus();
    previousRoute.current = activeRoute;
  }, [activeRoute]);

  useEffect(() => {
    if (activeRoute === "dashboard") markSetupGuideSeen();
  }, [activeRoute]);

  const screenKey: `renderer:app.screen.${AppRoute}` = `renderer:app.screen.${activeRoute}`;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        {t("renderer:app.skipToContent")}
      </a>
      <aside className="sidebar">
        <div className="brand" aria-label={t("common:brand.accessibleName")}>
          <span className="brand__mark" aria-hidden="true">
            C
          </span>
          <span>
            <strong>{t("common:brand.name")}</strong>
            <small>{t("common:brand.subtitle")}</small>
          </span>
        </div>

        <PrimaryNavigation activeRoute={activeRoute} diagnosticsVisible={diagnosticsVisible} />

        <SidebarRouterStatus />
      </aside>

      <main className="content" id="main-content" tabIndex={-1}>
        <h1 className="visually-hidden" ref={pageTitle} tabIndex={-1}>
          {t(`${screenKey}.title`)}
        </h1>

        <NativeSwitchGuardStatus integrationPage={activeRoute === "integration"} />
        <RecoveryStatus />

        {activeRoute === "dashboard" ? (
          <OverviewScreen
            onSetupGuideExpandedChange={setSetupGuideExpanded}
            setupGuideExpanded={setupGuideExpanded}
            setupGuideFirstLaunch={setupGuideFirstLaunch}
          />
        ) : activeRoute === "integration" ? (
          <IntegrationScreen />
        ) : activeRoute === "usage" ? (
          <UsageScreen />
        ) : activeRoute === "storage" ? (
          <StorageScreen />
        ) : activeRoute === "versions" ? (
          <CodexVersionsScreen />
        ) : activeRoute === "diagnostics" ? (
          <DiagnosticsScreen />
        ) : (
          <SettingsScreen />
        )}
      </main>
      {findInPageOpen ? <FindInPageBar onClose={() => setFindInPageOpen(false)} /> : null}
      {manualUpgrade?.updateAvailable === true &&
      manualUpgrade.latestVersion !== null &&
      manualUpgrade.downloadUrl !== null &&
      manualUpgrade.latestVersion !== dismissedUpdateVersion ? (
        <UpdateAvailableDialog
          onClose={() => setDismissedUpdateVersion(manualUpgrade.latestVersion)}
          onDownload={downloadUpdate}
          onPreferences={saveUpdatePreferences}
          status={manualUpgrade}
        />
      ) : null}
    </div>
  );
}
