import { useCallback, useEffect, useState } from "react";

import type {
  AccountDto,
  AppStatusResponse,
  RoutingStatusResponse,
} from "@codex-switcher/shared-ipc";
import type { TranslationKey } from "@codex-switcher/localization";

import { formatCompactAccountId } from "../accounts/format-account-id.js";
import { useAppLocalization } from "../../localization.js";

export function isManuallyEligible(account: AccountDto): boolean {
  return account.enabled && (account.status === "ready" || account.status === "refreshing");
}

export function accountAvailabilityLabel(
  account: AccountDto,
  translate: (key: TranslationKey) => string,
): string {
  if (isManuallyEligible(account)) return translate("renderer:routing.availability.eligible");
  if (account.status === "ready" || account.status === "refreshing") {
    return translate(
      account.enabled
        ? "renderer:routing.availability.unavailable"
        : "renderer:routing.availability.disabled",
    );
  }
  return translate(`renderer:routing.availability.${account.status}`);
}

export interface RoutingPanelProps {
  readonly accounts: readonly AccountDto[];
  readonly appStatus: AppStatusResponse;
  readonly routing: RoutingStatusResponse;
  readonly pending: string | null;
  readonly error: string | null;
  readonly message: string | null;
  readonly onAutomatic: () => void;
  readonly onStrategy: (strategy: RoutingStatusResponse["automaticStrategy"]) => void;
  readonly onPin: (accountId: string) => void;
}

export function RoutingPanel({
  accounts,
  appStatus,
  routing,
  pending,
  error,
  message,
  onAutomatic,
  onStrategy,
  onPin,
}: RoutingPanelProps) {
  const { t } = useAppLocalization();
  const pinnedAccount = accounts.find((account) => account.id === routing.globalPinAccountId);
  const pinUnavailable = pinnedAccount !== undefined && !isManuallyEligible(pinnedAccount);
  const automaticPoolExhausted =
    routing.mode === "automatic" && accounts.length > 0 && !accounts.some(isManuallyEligible);
  const routerAddress =
    appStatus.router.port === null
      ? t("renderer:routing.notListening")
      : `${appStatus.router.host}:${appStatus.router.port}`;

  return (
    <section className="routing-panel" aria-labelledby="routing-mode-title">
      <div className="routing-summary-grid">
        <article className="routing-summary-card">
          <span>{t("renderer:routing.localRouter")}</span>
          <strong>
            {appStatus.router.state === "running"
              ? t("common:status.online")
              : t("common:status.offline")}
          </strong>
          <small>{routerAddress}</small>
        </article>
        <article className="routing-summary-card">
          <span>{t("renderer:routing.currentMode")}</span>
          <strong>
            {routing.mode === "automatic"
              ? t("renderer:routing.automatic")
              : t("renderer:routing.manualPin")}
          </strong>
          <small>
            {routing.globalPinAccountId === null
              ? t("renderer:routing.eligibleSelected")
              : (pinnedAccount?.email ?? formatCompactAccountId(routing.globalPinAccountId))}
          </small>
        </article>
        <article className="routing-summary-card">
          <span>{t("renderer:routing.unavailablePin")}</span>
          <strong>{t("renderer:routing.failHard")}</strong>
          <small>{t("renderer:routing.noFallback")}</small>
        </article>
      </div>

      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}
      {message === null ? null : (
        <div className="notice notice--success" role="status">
          {message}
        </div>
      )}
      {pinUnavailable ? (
        <div className="notice notice--error" role="alert">
          {t("renderer:routing.pinUnavailable")}
        </div>
      ) : null}
      {automaticPoolExhausted ? (
        <div className="notice notice--error" role="alert">
          {t("renderer:routing.poolExhausted")}
        </div>
      ) : null}

      <div className="routing-mode-grid">
        <article
          className={`routing-mode-card${routing.mode === "automatic" ? " routing-mode-card--active" : ""}`}
        >
          <div>
            <p className="section-kicker">{t("renderer:routing.default")}</p>
            <h2 id="routing-mode-title">{t("renderer:routing.automaticTitle")}</h2>
            <p>{t("renderer:routing.automaticDescription")}</p>
          </div>
          <button
            className="button button--primary"
            disabled={pending !== null || routing.mode === "automatic"}
            onClick={onAutomatic}
            type="button"
          >
            {routing.mode === "automatic"
              ? t("common:status.active")
              : t("common:actions.useAutomatic")}
          </button>
          <label className="field">
            <span>{t("renderer:routing.strategyLabel")}</span>
            <select
              disabled={pending !== null}
              onChange={(event) =>
                onStrategy(event.target.value as RoutingStatusResponse["automaticStrategy"])
              }
              value={routing.automaticStrategy}
            >
              <option value="active-first">{t("renderer:routing.strategy.activeFirst")}</option>
              <option value="quota-aware">{t("renderer:routing.strategy.quotaAware")}</option>
              <option value="round-robin">{t("renderer:routing.strategy.roundRobin")}</option>
            </select>
            <small>{t(`renderer:routing.strategyDescription.${routing.automaticStrategy}`)}</small>
          </label>
        </article>

        <article className="routing-mode-card">
          <div>
            <p className="section-kicker">{t("renderer:routing.perLaunch")}</p>
            <h2>{t("renderer:routing.oneRunTitle")}</h2>
            <p>{t("renderer:routing.oneRunDescription")}</p>
          </div>
          <span className="routing-scope-badge">{t("renderer:routing.cliScope")}</span>
        </article>
      </div>

      <section className="routing-accounts" aria-labelledby="routing-accounts-title">
        <div>
          <p className="section-kicker">{t("renderer:routing.globalPin")}</p>
          <h2 id="routing-accounts-title">{t("renderer:routing.chooseAccount")}</h2>
          <p>{t("renderer:routing.chooseDescription")}</p>
        </div>
        {accounts.length === 0 ? (
          <div className="routing-accounts__empty">{t("renderer:routing.addBeforeManual")}</div>
        ) : (
          <ul className="routing-account-list">
            {accounts.map((account) => {
              const selected = routing.globalPinAccountId === account.id;
              const eligible = isManuallyEligible(account);
              return (
                <li
                  className={`routing-account${selected ? " routing-account--selected" : ""}`}
                  key={account.id}
                >
                  <div>
                    <strong>{account.displayName ?? account.email}</strong>
                    <span>
                      {account.displayName === undefined
                        ? formatCompactAccountId(account.id)
                        : account.email}
                    </span>
                  </div>
                  <span
                    className={`routing-eligibility routing-eligibility--${eligible ? "ready" : "blocked"}`}
                  >
                    {accountAvailabilityLabel(account, t)}
                  </span>
                  <button
                    className="button"
                    disabled={!eligible || pending !== null || selected}
                    onClick={() => onPin(account.id)}
                    type="button"
                  >
                    {selected
                      ? t("common:actions.pinned")
                      : pending === account.id
                        ? t("common:status.saving")
                        : t("common:actions.pinGlobally")}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}

export function RoutingScreen() {
  const { t } = useAppLocalization();
  const [accounts, setAccounts] = useState<readonly AccountDto[]>([]);
  const [appStatus, setAppStatus] = useState<AppStatusResponse | null>(null);
  const [routing, setRouting] = useState<RoutingStatusResponse | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(
    () =>
      Promise.all([
        window.codexSwitcher.listAccounts(),
        window.codexSwitcher.getAppStatus(),
        window.codexSwitcher.getRoutingStatus(),
      ]),
    [],
  );

  useEffect(() => {
    let active = true;
    void load()
      .then(([accountResponse, statusResponse, routingResponse]) => {
        if (!active) return;
        setAccounts(accountResponse.accounts);
        setAppStatus(statusResponse);
        setRouting(routingResponse);
      })
      .catch(() => {
        if (active) setError(t("renderer:routing.loadError"));
      });
    return () => {
      active = false;
    };
  }, [load, t]);

  const mutate = async (key: string, operation: () => Promise<RoutingStatusResponse>) => {
    setPending(key);
    setError(null);
    setMessage(null);
    try {
      setRouting(await operation());
      setMessage(
        key === "automatic"
          ? t("renderer:routing.automaticEnabled")
          : t("renderer:routing.pinUpdated"),
      );
    } catch {
      setError(t("renderer:routing.loadError"));
    } finally {
      setPending(null);
    }
  };

  if (appStatus === null || routing === null) {
    return (
      <section className="routing-panel routing-panel--loading">
        {error ?? t("renderer:routing.loading")}
      </section>
    );
  }

  return (
    <RoutingPanel
      accounts={accounts}
      appStatus={appStatus}
      error={error}
      message={message}
      onAutomatic={() => void mutate("automatic", () => window.codexSwitcher.clearGlobalPin())}
      onStrategy={(strategy) =>
        void mutate("strategy", () => window.codexSwitcher.setAutomaticRoutingStrategy(strategy))
      }
      onPin={(accountId) =>
        void mutate(accountId, () => window.codexSwitcher.setGlobalPin(accountId))
      }
      pending={pending}
      routing={routing}
    />
  );
}
