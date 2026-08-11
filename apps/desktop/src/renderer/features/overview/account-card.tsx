import type {
  AccountDto,
  IntegrationModeStatusResponse,
  RoutingStatusResponse,
} from "@codex-switcher/shared-ipc";

import { ActivityIndicator } from "../../components/activity-indicator.js";
import { formatCompactAccountId } from "../accounts/format-account-id.js";
import { QuotaCard } from "../quota/quota-card.js";
import { useAppLocalization } from "../../localization.js";

function isRoutingEligible(account: AccountDto): boolean {
  return account.enabled && (account.status === "ready" || account.status === "refreshing");
}

export function hasBlockingAccountIssue(account: AccountDto): boolean {
  return account.status === "reauth-required" || account.status === "error";
}

function canReauthenticate(account: AccountDto): boolean {
  return (
    account.issue === undefined ||
    account.issue.code === "credential-missing" ||
    account.issue.code === "refresh-rejected" ||
    account.issue.code === "authentication-rejected"
  );
}

export interface OverviewAccountCardProps {
  readonly account: AccountDto;
  readonly automaticConnected: boolean;
  readonly automaticMode: boolean;
  readonly busy: boolean;
  readonly integrationMode: IntegrationModeStatusResponse | null;
  readonly onCopyEmail: () => void;
  readonly onPin: () => void;
  readonly onReauthenticate: () => void;
  readonly onRefreshQuota: () => void;
  readonly onRemove: () => void;
  readonly onRemoveActive: () => void;
  readonly onResetQuota: () => void;
  readonly onTest: () => void;
  readonly onToggle: () => void;
  readonly onUseNative: () => void;
  readonly pending: string | null;
  readonly routing: RoutingStatusResponse | null;
}

export function OverviewAccountCard({
  account,
  automaticConnected,
  automaticMode,
  busy,
  integrationMode,
  onCopyEmail,
  onPin,
  onReauthenticate,
  onRefreshQuota,
  onRemove,
  onRemoveActive,
  onResetQuota,
  onTest,
  onToggle,
  onUseNative,
  pending,
  routing,
}: OverviewAccountCardProps) {
  const { t } = useAppLocalization();
  const actionBusy = pending?.endsWith(account.id) ?? false;
  const nativeActive =
    integrationMode?.mode === "native-manual" && integrationMode.activeAccountId === account.id;
  const globallyPinned = automaticMode && routing?.globalPinAccountId === account.id;
  const automaticallyActive =
    automaticMode && routing?.globalPinAccountId === null && routing.activeAccountId === account.id;
  const resetAvailable =
    account.quota?.resetCredits?.availableCount !== undefined &&
    account.quota.resetCredits.availableCount > 0;
  const blockingIssue = hasBlockingAccountIssue(account);
  const technicalCode =
    account.issue?.providerCode ??
    account.issue?.code.toLocaleUpperCase("en-US").replaceAll("-", "_") ??
    (account.status === "reauth-required" ? "REAUTHENTICATION_REQUIRED" : "ACCOUNT_ERROR");

  const email = (primary = false) => (
    <button
      aria-busy={pending === `copy-email:${account.id}`}
      aria-label={t("renderer:accounts.copyEmail", { email: account.email })}
      className={`account-email-copy${primary ? " account-email-copy--primary" : ""}`}
      disabled={actionBusy || busy}
      onClick={onCopyEmail}
      title={t("renderer:accounts.copyEmail", { email: account.email })}
      type="button"
    >
      {account.email}
    </button>
  );

  if (blockingIssue) {
    return (
      <li className="overview-account-card overview-account-card--problem">
        <div className="overview-account-card__identity overview-account-card__problem-identity">
          <span className="account-avatar" aria-hidden="true">
            {account.email.slice(0, 1).toUpperCase()}
          </span>
          <div>
            {account.displayName === undefined ? email(true) : <h3>{account.displayName}</h3>}
            {account.displayName === undefined ? null : email()}
          </div>
        </div>
        <div className="overview-account-card__problem-detail">
          <strong>{t(`renderer:accounts.status.${account.status}`)}</strong>
          <p>{t(`renderer:accounts.issue.${account.issue?.code ?? "unknown"}`)}</p>
          <div className="overview-account-card__problem-codes">
            <code>{t("renderer:accounts.issueCode", { code: technicalCode })}</code>
            {account.issue?.httpStatus === undefined ? null : (
              <code>
                {t("renderer:accounts.issueHttpStatus", {
                  status: account.issue.httpStatus,
                })}
              </code>
            )}
          </div>
        </div>
        <div className="overview-account-card__problem-actions">
          <button
            aria-busy={pending === `quota:${account.id}`}
            className="button"
            disabled={actionBusy || busy || !account.enabled}
            onClick={onRefreshQuota}
            type="button"
          >
            {pending === `quota:${account.id}` ? <ActivityIndicator /> : null}
            {pending === `quota:${account.id}`
              ? t("renderer:accounts.checkingAccount")
              : t("renderer:accounts.checkAccount")}
          </button>
          {canReauthenticate(account) ? (
            <button
              aria-busy={pending === `authorization:${account.id}`}
              className="button"
              disabled={actionBusy || busy}
              onClick={onReauthenticate}
              type="button"
            >
              {pending === `authorization:${account.id}` ? <ActivityIndicator /> : null}
              {t("common:actions.reauthenticate")}
            </button>
          ) : null}
          <button
            aria-busy={pending === `remove:${account.id}`}
            className="button button--danger"
            disabled={actionBusy || busy}
            onClick={() => {
              if (nativeActive) onRemoveActive();
              else if (
                window.confirm(t("renderer:accounts.removeConfirm", { email: account.email }))
              )
                onRemove();
            }}
            type="button"
          >
            {pending === `remove:${account.id}` ? <ActivityIndicator /> : null}
            {t("common:actions.remove")}
          </button>
        </div>
      </li>
    );
  }

  return (
    <li className="overview-account-card">
      <header className="overview-account-card__header">
        <div className="overview-account-card__identity">
          <span className="account-avatar" aria-hidden="true">
            {account.email.slice(0, 1).toUpperCase()}
          </span>
          <div>
            {account.displayName === undefined ? (
              email(true)
            ) : (
              <h3 title={account.displayName}>{account.displayName}</h3>
            )}
            {account.displayName === undefined ? null : email()}
            <code title={account.id}>{formatCompactAccountId(account.id)}</code>
          </div>
        </div>
        <div className="overview-account-card__badges">
          <span className={`account-status account-status--${account.status}`}>
            {t(`renderer:accounts.status.${account.status}`)}
          </span>
          {globallyPinned || automaticallyActive || nativeActive ? (
            <span
              className={`account-routing-role${
                globallyPinned ? " account-routing-role--pinned" : ""
              }`}
            >
              {t(
                nativeActive
                  ? "renderer:integration.mode.inUse"
                  : globallyPinned
                    ? "renderer:accounts.routing.onlyAccount"
                    : "renderer:accounts.routing.activeAccount",
              )}
            </span>
          ) : null}
          <span className="overview-account-card__plan">
            {account.workspaceName ?? account.plan ?? t("renderer:accounts.workspaceUnknown")}
          </span>
        </div>
      </header>

      {account.issue === undefined ? null : (
        <div className="overview-account-card__transient-issue">
          <p>{t(`renderer:accounts.issue.${account.issue.code}`)}</p>
          <code>
            {t("renderer:accounts.issueCode", {
              code:
                account.issue.providerCode ??
                account.issue.code.toLocaleUpperCase("en-US").replaceAll("-", "_"),
            })}
          </code>
        </div>
      )}

      <QuotaCard compact embedded quota={account.quota} />

      <div className="overview-account-card__actions">
        {automaticConnected && routing !== null ? (
          <button
            aria-busy={pending === `routing:${account.id}`}
            className={`button${globallyPinned ? " button--primary" : ""}`}
            disabled={globallyPinned || actionBusy || busy || !isRoutingEligible(account)}
            onClick={onPin}
            type="button"
          >
            {pending === `routing:${account.id}` ? <ActivityIndicator /> : null}
            {pending === `routing:${account.id}`
              ? t("renderer:accounts.routing.pinning")
              : t(
                  globallyPinned
                    ? "renderer:accounts.routing.onlyAccount"
                    : "renderer:accounts.routing.useOnlyAccount",
                )}
          </button>
        ) : null}
        {integrationMode?.mode === "native-manual" ? (
          <button
            aria-busy={pending === `native:${account.id}`}
            className={`button${nativeActive ? " button--primary" : ""}`}
            disabled={
              nativeActive || actionBusy || busy || !account.enabled || !integrationMode.available
            }
            onClick={onUseNative}
            type="button"
          >
            {pending === `native:${account.id}` ? <ActivityIndicator /> : null}
            {pending === `native:${account.id}`
              ? t("renderer:integration.mode.switching")
              : t(
                  nativeActive
                    ? "renderer:integration.mode.inUse"
                    : "renderer:integration.mode.useAndRestart",
                )}
          </button>
        ) : null}
        {resetAvailable ? (
          <button
            aria-busy={pending === `reset:${account.id}`}
            className="button button--reset"
            disabled={actionBusy || busy}
            onClick={() => {
              if (
                window.confirm(
                  t("renderer:accounts.resetQuotaConfirm", {
                    email: account.email,
                  }),
                )
              ) {
                onResetQuota();
              }
            }}
            type="button"
          >
            {pending === `reset:${account.id}` ? <ActivityIndicator /> : null}
            {t("common:actions.useQuotaReset")}
          </button>
        ) : null}
        <button
          aria-busy={pending === `quota:${account.id}`}
          className="button"
          disabled={actionBusy || busy || !account.enabled}
          onClick={onRefreshQuota}
          type="button"
        >
          {pending === `quota:${account.id}` ? <ActivityIndicator /> : null}
          {pending === `quota:${account.id}`
            ? t("common:actions.refreshingQuota")
            : t("common:actions.refreshQuota")}
        </button>
        <details className="account-more-actions">
          <summary className="button">{t("renderer:accounts.moreActions")}</summary>
          <div className="account-more-actions__panel">
            {nativeActive ? (
              <p className="account-more-actions__note">
                {t("renderer:accounts.nativeActiveMutationHint")}
              </p>
            ) : null}
            <button
              aria-busy={pending === `test:${account.id}`}
              className="button"
              disabled={nativeActive || actionBusy || busy}
              onClick={onTest}
              type="button"
            >
              {pending === `test:${account.id}` ? <ActivityIndicator /> : null}
              {t("common:actions.test")}
            </button>
            <button
              aria-busy={pending === `authorization:${account.id}`}
              className="button"
              disabled={actionBusy || busy}
              onClick={onReauthenticate}
              type="button"
            >
              {pending === `authorization:${account.id}` ? <ActivityIndicator /> : null}
              {t("common:actions.reauthenticate")}
            </button>
            <button
              aria-busy={pending === `toggle:${account.id}`}
              className="button"
              disabled={nativeActive || actionBusy || busy}
              onClick={onToggle}
              type="button"
            >
              {pending === `toggle:${account.id}` ? <ActivityIndicator /> : null}
              {account.enabled ? t("common:actions.disable") : t("common:actions.enable")}
            </button>
            <button
              aria-busy={pending === `remove:${account.id}`}
              className="button button--danger"
              disabled={actionBusy || busy}
              onClick={() => {
                if (nativeActive) onRemoveActive();
                else if (
                  window.confirm(t("renderer:accounts.removeConfirm", { email: account.email }))
                )
                  onRemove();
              }}
              type="button"
            >
              {pending === `remove:${account.id}` ? <ActivityIndicator /> : null}
              {t("common:actions.remove")}
            </button>
          </div>
        </details>
      </div>
    </li>
  );
}
