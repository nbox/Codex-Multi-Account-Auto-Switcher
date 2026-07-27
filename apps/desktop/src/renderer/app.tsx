import { useEffect, useRef, useState, type ReactNode } from "react";

import type { AccountDto, AppStatusResponse } from "@codex-switcher/shared-ipc";
import { effectiveQuotaRemainingPercent } from "@codex-switcher/core";

import { navigationItems, readRouteFromHash, routeToHash, type AppRoute } from "./navigation.js";
import { AccountsScreen } from "./features/accounts/accounts-screen.js";
import { QuotaCard } from "./features/quota/quota-card.js";
import { IntegrationScreen } from "./features/integration/integration-screen.js";
import { UsageScreen } from "./features/usage/usage-screen.js";
import { DiagnosticsScreen } from "./features/diagnostics/diagnostics-screen.js";
import { SettingsScreen } from "./features/settings/settings-screen.js";
import { StorageScreen } from "./features/storage/storage-screen.js";
import { APP_SUMMARY_CHANGED_EVENT } from "./app-summary-events.js";
import { OnboardingPanel } from "./features/onboarding/onboarding-panel.js";
import { useAppLocalization } from "./localization.js";
import {
  DIAGNOSTICS_VISIBILITY_CHANGED_EVENT,
  readDiagnosticsVisibility,
} from "./diagnostics-visibility.js";

function NavigationIcon({ route }: { route: AppRoute }): ReactNode {
  const paths: Record<AppRoute, ReactNode> = {
    dashboard: <path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z" />,
    accounts: (
      <>
        <circle cx="9" cy="8" r="3" />
        <path d="M3.5 19a5.5 5.5 0 0 1 11 0M17 7v6m-3-3h6" />
      </>
    ),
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

function EmptyScreen({ route }: { route: Exclude<AppRoute, "dashboard"> }) {
  const { t } = useAppLocalization();

  return (
    <section className="empty-panel" aria-labelledby={`${route}-empty-title`}>
      <span className="empty-panel__mark" aria-hidden="true">
        <NavigationIcon route={route} />
      </span>
      <h2 id={`${route}-empty-title`}>{t(`renderer:app.screen.${route}.title`)}</h2>
      <p>{t(`renderer:app.screen.${route}.description`)}</p>
    </section>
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
                  remainingPercent: effectiveQuotaRemainingPercent(selected.quota?.windows),
                },
          );
        })
        .catch(() => {
          if (active && revision === refreshRevision) setOnline(false);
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
    <div className="sidebar-status" role="status">
      <span
        className={`status-dot${online === true ? " status-dot--online" : ""}`}
        aria-hidden="true"
      />
      <span className="sidebar-status__content">
        <strong>
          {accountCount === null
            ? t("renderer:app.localService")
            : t("renderer:app.accountsCount", { count: accountCount })}
        </strong>
        <small>
          {integrationMode === null
            ? online
              ? t("common:status.online")
              : t("common:status.offline")
            : t(`renderer:app.integrationMode.${integrationMode}`)}
        </small>
        {activeAccount === null ? null : (
          <span className="sidebar-active-account" title={activeAccount.label}>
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

function Dashboard() {
  const { t } = useAppLocalization();
  const [accounts, setAccounts] = useState<readonly AccountDto[]>([]);
  const [status, setStatus] = useState<AppStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([window.codexSwitcher.listAccounts(), window.codexSwitcher.getAppStatus()])
      .then(([accountResponse, statusResponse]) => {
        if (!active) return;
        setAccounts(accountResponse.accounts);
        setStatus(statusResponse);
      })
      .catch(() => {
        if (active) setError(t("renderer:dashboard.loadError"));
      });
    return () => {
      active = false;
    };
  }, [t]);

  const enabledCount = accounts.filter((account) => account.enabled).length;
  const quotaCount = accounts.filter((account) => account.quota !== undefined).length;
  const routerOnline = status?.router.state === "running";
  const routerLabel = routerOnline ? t("common:status.online") : t("common:status.offline");
  const routerDetail =
    status?.router.state === "running"
      ? t("renderer:dashboard.loopbackReady")
      : t("renderer:dashboard.waitingToStart");

  return (
    <div className="dashboard-grid">
      <section className="summary-grid" aria-label={t("renderer:dashboard.currentStatus")}>
        <article className="summary-card">
          <span className="summary-card__label">{t("renderer:dashboard.accounts")}</span>
          <strong>{accounts.length}</strong>
          <span className="summary-card__detail">
            {accounts.length === 0
              ? t("renderer:dashboard.noneConnected")
              : t("renderer:dashboard.enabledCount", { count: enabledCount })}
          </span>
        </article>
        <article className="summary-card">
          <span className="summary-card__label">{t("renderer:dashboard.localRouter")}</span>
          <strong className={`status-value status-value--${routerOnline ? "ready" : "idle"}`}>
            {routerLabel}
          </strong>
          <span className="summary-card__detail">{routerDetail}</span>
        </article>
        <article className="summary-card">
          <span className="summary-card__label">{t("renderer:dashboard.quotaData")}</span>
          <strong>{quotaCount}</strong>
          <span className="summary-card__detail">
            {quotaCount === 0
              ? t("renderer:dashboard.refreshRequired")
              : t("renderer:dashboard.accountCount", { count: accounts.length })}
          </span>
        </article>
      </section>

      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      <section className="dashboard-quota" aria-labelledby="dashboard-quota-title">
        <div>
          <p className="section-kicker">{t("renderer:dashboard.capacity")}</p>
          <h2 id="dashboard-quota-title">{t("renderer:dashboard.quotaOverview")}</h2>
          <p>{t("renderer:dashboard.quotaSeparation")}</p>
        </div>
        {accounts.length === 0 ? (
          <div className="dashboard-quota__empty">{t("renderer:dashboard.addForQuota")}</div>
        ) : (
          <div className="dashboard-quota__list">
            {accounts.map((account) => (
              <article className="dashboard-quota__account" key={account.id}>
                <div className="dashboard-quota__account-title">
                  <strong title={account.displayName ?? account.email}>
                    {account.displayName ?? account.email}
                  </strong>
                  <span>{t(`renderer:accounts.status.${account.status}`)}</span>
                </div>
                <QuotaCard compact quota={account.quota} />
              </article>
            ))}
          </div>
        )}
      </section>

      {accounts.length === 0 ? <OnboardingPanel /> : null}
      {accounts.length === 0 ? null : (
        <section className="getting-started" aria-labelledby="getting-started-title">
          <div>
            <p className="section-kicker">{t("renderer:dashboard.firstSetup")}</p>
            <h2 id="getting-started-title">{t("renderer:dashboard.readyTitle")}</h2>
            <p>{t("renderer:dashboard.readyDescription")}</p>
          </div>
          <ol className="setup-list">
            <li>
              <span>1</span>
              <div>
                <strong>{t("renderer:dashboard.stepAccountTitle")}</strong>
                <small>{t("renderer:dashboard.stepAccountDescription")}</small>
              </div>
            </li>
            <li>
              <span>2</span>
              <div>
                <strong>{t("renderer:dashboard.stepConnectTitle")}</strong>
                <small>{t("renderer:dashboard.stepConnectDescription")}</small>
              </div>
            </li>
          </ol>
        </section>
      )}
    </div>
  );
}

export function App() {
  const { t } = useAppLocalization();
  const [activeRoute, setActiveRoute] = useState<AppRoute>(() =>
    readRouteFromHash(window.location.hash),
  );
  const [diagnosticsVisible, setDiagnosticsVisible] = useState(readDiagnosticsVisibility);
  const pageTitle = useRef<HTMLHeadingElement>(null);
  const previousRoute = useRef(activeRoute);

  useEffect(() => {
    const handleHashChange = () => {
      setActiveRoute(readRouteFromHash(window.location.hash));
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, []);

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
        <header className="page-header">
          <div>
            <p className="eyebrow">{t(`${screenKey}.eyebrow`)}</p>
            <h1 ref={pageTitle} tabIndex={-1}>
              {t(`${screenKey}.title`)}
            </h1>
            <p className="page-description">{t(`${screenKey}.description`)}</p>
          </div>
        </header>

        {activeRoute === "dashboard" ? (
          <Dashboard />
        ) : activeRoute === "accounts" ? (
          <AccountsScreen />
        ) : activeRoute === "integration" ? (
          <IntegrationScreen />
        ) : activeRoute === "usage" ? (
          <UsageScreen />
        ) : activeRoute === "storage" ? (
          <StorageScreen />
        ) : activeRoute === "diagnostics" ? (
          <DiagnosticsScreen />
        ) : activeRoute === "settings" ? (
          <SettingsScreen />
        ) : (
          <EmptyScreen route={activeRoute} />
        )}
      </main>
    </div>
  );
}
