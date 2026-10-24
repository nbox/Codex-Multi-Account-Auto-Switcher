import { useRef, useState } from "react";

import { formatDateTime, formatNumber, type TranslationKey } from "@codex-switcher/localization";
import type {
  AccountDto,
  AccountInsightsResponse,
  AccountRoutingPriority,
  IntegrationModeStatusResponse,
  QuotaWindowDto,
  RoutingStatusResponse,
} from "@codex-switcher/shared-ipc";

import { ActivityIndicator } from "../../components/activity-indicator.js";
import { useAppLocalization } from "../../localization.js";
import { QuotaCard } from "../quota/quota-card.js";
import {
  formatQuotaValue,
  formatCompactQuotaWindowName,
  formatCompactResetCountdown,
  formatQuotaWindowCode,
  formatQuotaWindowName,
  formatResetCountdown,
  formatResetTime,
  isFiveHourQuotaWindow,
  isWeeklyQuotaWindow,
} from "../quota/quota-format.js";
import { formatSubscriptionRemaining } from "./subscription-format.js";

function isRoutingEligible(account: AccountDto): boolean {
  return account.enabled && (account.status === "ready" || account.status === "refreshing");
}

const ROUTING_PRIORITIES = [5, 4, 3, 2, 1] as const satisfies readonly AccountRoutingPriority[];
const ROUTING_PRIORITY_LABEL_KEYS: Record<AccountRoutingPriority, TranslationKey> = {
  1: "renderer:accounts.priority.level.1",
  2: "renderer:accounts.priority.level.2",
  3: "renderer:accounts.priority.level.3",
  4: "renderer:accounts.priority.level.4",
  5: "renderer:accounts.priority.level.5",
};

export function hasBlockingAccountIssue(account: AccountDto): boolean {
  return account.status === "reauth-required" || account.status === "error";
}

export function isImportedCredentialAccount(account: AccountDto): boolean {
  return account.credentialSource !== undefined;
}

function canReauthenticate(account: AccountDto): boolean {
  return (
    account.issue === undefined ||
    account.issue.code === "credential-missing" ||
    account.issue.code === "refresh-rejected" ||
    account.issue.code === "authentication-rejected"
  );
}

export function planLabel(plan: string | undefined): string | undefined {
  const normalized = plan?.trim();
  if (normalized === undefined || normalized.length === 0) return undefined;
  return normalized
    .split(/[\s_-]+/u)
    .filter((part) => part.length > 0)
    .map((part) => `${part.slice(0, 1).toLocaleUpperCase("en-US")}${part.slice(1)}`)
    .join(" ");
}

function primaryQuotaWindow(windows: readonly QuotaWindowDto[]): QuotaWindowDto | undefined {
  let primary: QuotaWindowDto | undefined;
  for (const window of windows) {
    if (window.remainingPercent === null) continue;
    if (
      primary === undefined ||
      primary.remainingPercent === null ||
      window.remainingPercent < primary.remainingPercent
    ) {
      primary = window;
    }
  }
  return primary ?? windows[0];
}

type AccountInsightsState =
  | { readonly state: "idle" }
  | { readonly state: "loading" }
  | { readonly state: "failed" }
  | { readonly state: "ready"; readonly value: AccountInsightsResponse };

function AccountInsightsMetadata({
  formatTimestamp,
  insights,
}: {
  readonly formatTimestamp: (value: string) => string;
  readonly insights: AccountInsightsState;
}) {
  const { locale, t } = useAppLocalization();
  if (insights.state === "idle") return null;
  if (insights.state === "loading") {
    return (
      <span className="account-name-details__insights-state">
        {t("renderer:accounts.insights.loading")}
      </span>
    );
  }
  if (insights.state === "failed") {
    return (
      <span className="account-name-details__insights-state account-name-details__insights-state--failed">
        {t("renderer:accounts.insights.unavailable")}
      </span>
    );
  }
  const booleanLabel = (value: boolean) =>
    t(value ? "renderer:accounts.metadata.yes" : "renderer:accounts.metadata.no");
  const access = insights.value.access;
  const profile = insights.value.profile;
  const rows = [
    { label: t("renderer:accounts.insights.accountRole"), value: access?.role },
    { label: t("renderer:accounts.insights.structure"), value: access?.structure },
    { label: t("renderer:accounts.insights.residency"), value: access?.residencyRegion },
    {
      label: t("renderer:accounts.insights.sessionAccess"),
      value:
        access?.canAccessWithSession === undefined
          ? undefined
          : booleanLabel(access.canAccessWithSession),
    },
    {
      label: t("renderer:accounts.insights.deactivated"),
      value: access?.deactivated === undefined ? undefined : booleanLabel(access.deactivated),
    },
    {
      label: t("renderer:accounts.insights.accountSwitching"),
      value:
        access?.accountSwitchingEnabled === undefined
          ? undefined
          : booleanLabel(access.accountSwitchingEnabled),
    },
    {
      label: t("renderer:accounts.insights.zeroDataRetention"),
      value:
        access?.zeroDataRetention === undefined
          ? undefined
          : booleanLabel(access.zeroDataRetention),
    },
    {
      label: t("renderer:accounts.insights.internal"),
      value: access?.internal === undefined ? undefined : booleanLabel(access.internal),
    },
    {
      label: t("renderer:accounts.insights.fedRamp"),
      value: access?.fedRamp === undefined ? undefined : booleanLabel(access.fedRamp),
    },
    { label: t("renderer:accounts.insights.username"), value: profile?.username },
    { label: t("renderer:accounts.insights.profileName"), value: profile?.displayName },
    {
      label: t("renderer:accounts.insights.lifetimeTokens"),
      value:
        profile?.lifetimeTokens === undefined
          ? undefined
          : formatNumber(locale.formatLocale, profile.lifetimeTokens),
    },
    {
      label: t("renderer:accounts.insights.peakDailyTokens"),
      value:
        profile?.peakDailyTokens === undefined
          ? undefined
          : formatNumber(locale.formatLocale, profile.peakDailyTokens),
    },
    {
      label: t("renderer:accounts.insights.currentStreak"),
      value:
        profile?.currentStreakDays === undefined
          ? undefined
          : formatNumber(locale.formatLocale, profile.currentStreakDays),
    },
    {
      label: t("renderer:accounts.insights.longestStreak"),
      value:
        profile?.longestStreakDays === undefined
          ? undefined
          : formatNumber(locale.formatLocale, profile.longestStreakDays),
    },
    {
      label: t("renderer:accounts.insights.totalThreads"),
      value:
        profile?.totalThreads === undefined
          ? undefined
          : formatNumber(locale.formatLocale, profile.totalThreads),
    },
    {
      label: t("renderer:accounts.insights.longestTurn"),
      value:
        profile?.longestRunningTurnSeconds === undefined
          ? undefined
          : t("renderer:accounts.insights.seconds", {
              value: formatNumber(locale.formatLocale, profile.longestRunningTurnSeconds),
            }),
    },
    {
      label: t("renderer:accounts.insights.fastMode"),
      value:
        profile?.fastModeUsagePercent === undefined
          ? undefined
          : formatNumber(locale.formatLocale, profile.fastModeUsagePercent / 100, {
              maximumFractionDigits: 1,
              style: "percent",
            }),
    },
    {
      label: t("renderer:accounts.insights.totalSkills"),
      value:
        profile?.totalSkillsUsed === undefined
          ? undefined
          : formatNumber(locale.formatLocale, profile.totalSkillsUsed),
    },
    {
      label: t("renderer:accounts.insights.uniqueSkills"),
      value:
        profile?.uniqueSkillsUsed === undefined
          ? undefined
          : formatNumber(locale.formatLocale, profile.uniqueSkillsUsed),
    },
    {
      label: t("renderer:accounts.insights.reasoning"),
      value:
        profile?.reasoningEffort === undefined
          ? undefined
          : profile.reasoningEffortPercent === undefined
            ? profile.reasoningEffort
            : `${profile.reasoningEffort} · ${formatNumber(
                locale.formatLocale,
                profile.reasoningEffortPercent / 100,
                { maximumFractionDigits: 1, style: "percent" },
              )}`,
    },
    {
      label: t("renderer:accounts.insights.topInvocations"),
      value: profile?.topInvocations
        ?.map((item) => `${item.name} (${formatNumber(locale.formatLocale, item.count)})`)
        .join(", "),
    },
    {
      label: t("renderer:accounts.insights.profileUpdated"),
      value:
        profile?.statsAsOf === undefined
          ? profile?.generatedAt === undefined
            ? undefined
            : formatTimestamp(profile.generatedAt)
          : formatTimestamp(profile.statsAsOf),
    },
  ].filter((item): item is { label: string; value: string } => item.value !== undefined);
  if (rows.length === 0) {
    return (
      <span className="account-name-details__insights-state">
        {t("renderer:accounts.insights.noData")}
      </span>
    );
  }
  return (
    <>
      <strong className="account-name-details__insights-title">
        {t("renderer:accounts.insights.title")}
      </strong>
      <dl>
        {rows.map((item) => (
          <div key={item.label}>
            <dt>{item.label}</dt>
            <dd>{item.value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

type AccountActionIconName =
  | "check"
  | "details"
  | "more"
  | "pin"
  | "reauthenticate"
  | "refresh"
  | "remove"
  | "reset"
  | "rotate"
  | "switch";

function AccountActionIcon({ name }: { readonly name: AccountActionIconName }) {
  const paths: Record<AccountActionIconName, string> = {
    check: "M4 12.5 9 17l11-11",
    details: "M12 11v6m0-10h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    pin: "m9 4 6 6m-8.5.5 7 7M14 3l7 7-4 1-5 5-1 4-7-7 4-1 5-5 1-4Z",
    reauthenticate: "M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7",
    refresh: "M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7",
    remove: "M4 7h16m-10 4v6m4-6v6M9 7l1-3h4l1 3m-9 0 1 14h10l1-14",
    reset:
      "M12 3v4m0 10v4m9-9h-4M7 12H3m15.36-6.36-2.83 2.83M8.47 15.53l-2.83 2.83m12.72 0-2.83-2.83M8.47 8.47 5.64 5.64",
    rotate: "M20 7h-7m7 0-3-3m3 3-3 3M4 17h7m-7 0 3 3m-3-3 3-3",
    switch: "M7 7h12l-3-3m1 13H5l3 3",
  };
  return (
    <svg aria-hidden="true" className="account-action-icon" viewBox="0 0 24 24">
      <path d={paths[name]} />
    </svg>
  );
}

function AccountIconButton({
  active = false,
  badgeCount,
  danger = false,
  disabled,
  icon,
  label,
  onClick,
  pending = false,
  reset = false,
}: {
  readonly active?: boolean;
  readonly badgeCount?: number;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly icon: AccountActionIconName;
  readonly label: string;
  readonly onClick: () => void;
  readonly pending?: boolean;
  readonly reset?: boolean;
}) {
  const className = `account-action-button${active ? " account-action-button--active" : ""}${
    danger ? " account-action-button--danger" : ""
  }${reset ? " account-action-button--reset" : ""}`;
  return (
    <span className="account-action-tooltip">
      <button
        aria-busy={pending}
        aria-label={label}
        className={className}
        disabled={disabled}
        onClick={onClick}
        type="button"
      >
        {pending ? <ActivityIndicator /> : <AccountActionIcon name={icon} />}
      </button>
      {badgeCount !== undefined && badgeCount > 1 ? (
        <span aria-hidden="true" className="account-action-button__badge">
          {badgeCount > 99 ? "99+" : badgeCount}
        </span>
      ) : null}
      <span aria-hidden="true" className="account-action-tooltip__content">
        {label}
      </span>
    </span>
  );
}

export interface OverviewAccountRowProps {
  readonly account: AccountDto;
  readonly automaticConnected: boolean;
  readonly automaticMode: boolean;
  readonly busy: boolean;
  readonly integrationMode: IntegrationModeStatusResponse | null;
  readonly now: Date;
  readonly onCopyEmail: () => void;
  readonly onLoadInsights: () => Promise<AccountInsightsResponse>;
  readonly onPin: () => void;
  readonly onPriority: (priority: AccountRoutingPriority) => void;
  readonly onReauthenticate: () => void;
  readonly onRefreshQuota: () => void;
  readonly onRotateTokens?: () => void;
  readonly onRemove: () => void;
  readonly onRemoveActive: () => void;
  readonly onResetQuota: () => void;
  readonly onTest: () => void;
  readonly onToggle: () => void;
  readonly onUseNative: () => void;
  readonly pending: string | null;
  readonly routing: RoutingStatusResponse | null;
}

export function OverviewAccountRow({
  account,
  automaticConnected,
  automaticMode,
  busy,
  integrationMode,
  now,
  onCopyEmail,
  onLoadInsights,
  onPin,
  onPriority,
  onReauthenticate,
  onRefreshQuota,
  onRotateTokens,
  onRemove,
  onRemoveActive,
  onResetQuota,
  onTest,
  onToggle,
  onUseNative,
  pending,
  routing,
}: OverviewAccountRowProps) {
  const { locale, t } = useAppLocalization();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [quotaDetailsOpen, setQuotaDetailsOpen] = useState(false);
  const [insights, setInsights] = useState<
    | { readonly state: "idle" | "loading" | "failed" }
    | { readonly state: "ready"; readonly value: AccountInsightsResponse }
  >({ state: "idle" });
  const moreActionsRef = useRef<HTMLDetailsElement>(null);
  const resetDetailsRef = useRef<HTMLDetailsElement>(null);
  const actionBusy = pending?.endsWith(account.id) ?? false;
  const nativeActive = integrationMode?.activeAccountId === account.id;
  const globallyPinned = automaticMode && routing?.globalPinAccountId === account.id;
  const automaticallyActive =
    automaticMode && routing?.globalPinAccountId === null && routing.activeAccountId === account.id;
  const rowActive = nativeActive || globallyPinned || automaticallyActive;
  const importedCredential = isImportedCredentialAccount(account);
  const credentialSourceLabel = !importedCredential
    ? undefined
    : account.credentialSource === "codex-auth-file"
      ? t("renderer:accounts.imported.sourceCodex")
      : t("renderer:accounts.imported.sourceSub2Api");
  const resetCreditCount = account.quota?.resetCredits?.availableCount ?? 0;
  const resetAvailable = resetCreditCount > 0;
  const resetCreditDates = (
    account.quota?.resetCredits?.availableExpirations ??
    (account.quota?.resetCredits?.nextExpiresAt === null ||
    account.quota?.resetCredits?.nextExpiresAt === undefined
      ? []
      : [account.quota.resetCredits.nextExpiresAt])
  )
    .slice(0, resetCreditCount)
    .toSorted((left, right) =>
      left === null ? 1 : right === null ? -1 : left.localeCompare(right),
    );
  const resetCreditsWithoutDates = Math.max(0, resetCreditCount - resetCreditDates.length);
  const urgentResetCredit = resetCreditDates.some((value) => {
    if (value === null) return false;
    const untilExpiry = Date.parse(value) - now.getTime();
    return untilExpiry > 0 && untilExpiry <= 24 * 60 * 60 * 1_000;
  });
  const resetExpiryContent = (
    <>
      <strong>{t("renderer:quota.resetCredits", { count: resetCreditCount })}</strong>
      <ol className="account-action-tooltip__expiry-list">
        {resetCreditDates.map((value, index) => (
          <li key={`${value ?? "unknown"}-${index}`}>
            {value === null
              ? t("renderer:quota.resetCreditExpiryUnknown")
              : t("renderer:quota.resetCreditExpires", {
                  date: formatDateTime(locale.formatLocale, new Date(value), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                })}
          </li>
        ))}
      </ol>
      {resetCreditsWithoutDates > 0 ? (
        <span>
          {resetCreditCount === 1
            ? t("renderer:quota.resetCreditExpiryUnknown")
            : t("renderer:quota.resetCreditMoreWithoutDates", {
                count: resetCreditsWithoutDates,
              })}
        </span>
      ) : null}
    </>
  );
  const blockingIssue = hasBlockingAccountIssue(account);
  const technicalCode =
    account.issue?.providerCode ??
    account.issue?.code.toLocaleUpperCase("en-US").replaceAll("-", "_") ??
    (account.status === "reauth-required" ? "REAUTHENTICATION_REQUIRED" : "ACCOUNT_ERROR");
  const quotaWindows = account.quota?.windows ?? [];
  const quotaWindow = primaryQuotaWindow(quotaWindows);
  const fiveHourQuotaWindow = quotaWindows.find(isFiveHourQuotaWindow);
  const weeklyQuotaWindow = quotaWindows.find(isWeeklyQuotaWindow);
  const compactQuotaWindows = [fiveHourQuotaWindow, weeklyQuotaWindow].filter(
    (window, index, windows): window is QuotaWindowDto => {
      return window !== undefined && windows.indexOf(window) === index;
    },
  );
  if (compactQuotaWindows.length === 0 && quotaWindow !== undefined) {
    compactQuotaWindows.push(quotaWindow);
  }
  const createdAt = new Date(account.createdAt);
  const createdAtShort = formatDateTime(locale.formatLocale, createdAt, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const createdAtFull = formatDateTime(locale.formatLocale, createdAt, {
    dateStyle: "long",
    timeStyle: "short",
  });
  const formatTimestamp = (value: string) =>
    Number.isFinite(Date.parse(value))
      ? formatDateTime(locale.formatLocale, new Date(value), {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : t("renderer:accounts.metadata.unknown");
  const closeActions = () => moreActionsRef.current?.removeAttribute("open");
  const accountPlan = planLabel(account.plan);
  const subscriptionActiveUntil =
    account.subscriptionActiveUntil === undefined
      ? undefined
      : formatTimestamp(account.subscriptionActiveUntil);
  const subscriptionRemaining = formatSubscriptionRemaining(
    account.subscriptionActiveUntil,
    now,
    t,
    locale.formatLocale,
  );
  const accountMetadata = [
    { label: t("renderer:accounts.metadata.email"), value: account.email },
    { label: t("renderer:accounts.metadata.plan"), value: accountPlan },
    {
      label: t("renderer:accounts.metadata.subscriptionStarted"),
      value:
        account.subscriptionStartedAt === undefined
          ? undefined
          : formatTimestamp(account.subscriptionStartedAt),
    },
    {
      label: t("renderer:accounts.metadata.subscriptionActiveUntil"),
      value: subscriptionActiveUntil,
    },
    {
      label: t("renderer:accounts.metadata.subscriptionChecked"),
      value:
        account.subscriptionLastCheckedAt === undefined
          ? undefined
          : formatTimestamp(account.subscriptionLastCheckedAt),
    },
    { label: t("renderer:accounts.metadata.workspace"), value: account.workspaceName },
    { label: t("renderer:accounts.metadata.workspaceRole"), value: account.workspaceRole },
    { label: t("renderer:accounts.metadata.authProvider"), value: account.authProvider },
    {
      label: t("renderer:accounts.metadata.emailVerified"),
      value:
        account.emailVerified === undefined
          ? undefined
          : t(
              account.emailVerified
                ? "renderer:accounts.metadata.yes"
                : "renderer:accounts.metadata.no",
            ),
    },
    {
      label: t("renderer:accounts.metadata.mfaRequired"),
      value:
        account.mfaRequired === undefined
          ? undefined
          : t(
              account.mfaRequired
                ? "renderer:accounts.metadata.yes"
                : "renderer:accounts.metadata.no",
            ),
    },
    { label: t("renderer:accounts.table.added"), value: createdAtFull },
    { label: t("renderer:accounts.table.updated"), value: formatTimestamp(account.updatedAt) },
    {
      label: t("renderer:accounts.table.lastAuthenticated"),
      value:
        account.lastAuthenticatedAt === undefined
          ? undefined
          : formatTimestamp(account.lastAuthenticatedAt),
    },
    {
      label: t("renderer:accounts.table.lastSuccessfulRequest"),
      value:
        account.lastSuccessfulRequestAt === undefined
          ? undefined
          : formatTimestamp(account.lastSuccessfulRequestAt),
    },
    { label: t("renderer:accounts.table.accountId"), value: account.id },
    { label: t("renderer:accounts.table.workspaceId"), value: account.workspaceId },
  ].filter((item): item is { label: string; value: string } => item.value !== undefined);
  const accountMetadataId = `account-metadata-${account.id}`;
  const routingPriority = account.routingPriority ?? 3;
  const priorityPending = pending === `priority:${account.id}`;
  const priorityDescription = t("renderer:accounts.priority.description");
  const priorityControl = (
    <label
      className={`account-routing-priority account-routing-priority--${routingPriority}`}
      title={`${t("renderer:accounts.priority.label")}: ${priorityDescription}`}
    >
      <select
        aria-label={t("renderer:accounts.priority.ariaLabel", { email: account.email })}
        disabled={actionBusy || busy}
        onChange={(event) =>
          onPriority(Number(event.currentTarget.value) as AccountRoutingPriority)
        }
        value={routingPriority}
      >
        {ROUTING_PRIORITIES.map((priority) => (
          <option key={priority} value={priority}>
            {`P${priority} · ${t(ROUTING_PRIORITY_LABEL_KEYS[priority])}`}
          </option>
        ))}
      </select>
      {priorityPending ? <ActivityIndicator /> : null}
    </label>
  );
  const loadInsights = () => {
    if (insights.state !== "idle") return;
    setInsights({ state: "loading" });
    void onLoadInsights().then(
      (value) => setInsights({ state: "ready", value }),
      () => setInsights({ state: "failed" }),
    );
  };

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

  const identity = (
    <div className="overview-account-row__identity">
      <span className="account-avatar" aria-hidden="true">
        {account.email.slice(0, 1).toUpperCase()}
      </span>
      <div className="overview-account-row__identity-copy">
        <div
          aria-describedby={accountMetadataId}
          className="account-name-details"
          onFocus={loadInsights}
          onPointerEnter={loadInsights}
          tabIndex={0}
        >
          <div className="account-name-details__line">
            {account.displayName === undefined ? email(true) : <h3>{account.displayName}</h3>}
            {accountPlan === undefined ? null : (
              <span className="account-plan-label">{accountPlan}</span>
            )}
          </div>
          <div className="account-name-details__tooltip" id={accountMetadataId} role="tooltip">
            <strong>{t("renderer:accounts.metadata.title")}</strong>
            <dl>
              {accountMetadata.map((item) => (
                <div key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
            </dl>
            <AccountInsightsMetadata formatTimestamp={formatTimestamp} insights={insights} />
          </div>
        </div>
        {account.displayName === undefined ? null : email()}
        <span className="overview-account-row__added-inline" title={createdAtFull}>
          {t("renderer:accounts.table.addedOn", { date: createdAtShort })}
        </span>
        {credentialSourceLabel === undefined ? null : (
          <span className="overview-account-row__credential-source">{credentialSourceLabel}</span>
        )}
        {priorityControl}
      </div>
    </div>
  );

  const removeAccount = () => {
    if (nativeActive) onRemoveActive();
    else if (window.confirm(t("renderer:accounts.removeConfirm", { email: account.email }))) {
      onRemove();
    }
  };

  if (blockingIssue) {
    return (
      <li
        className={`overview-account-row overview-account-row--problem${
          importedCredential ? " overview-account-row--credential-import" : ""
        }`}
        data-account-id={account.id}
      >
        {identity}
        <div className="overview-account-row__problem-detail">
          <strong>{t(`renderer:accounts.status.${account.status}`)}</strong>
          <p>{t(`renderer:accounts.issue.${account.issue?.code ?? "unknown"}`)}</p>
          <div className="overview-account-row__problem-codes">
            <code>{t("renderer:accounts.issueCode", { code: technicalCode })}</code>
            {account.issue?.httpStatus === undefined ? null : (
              <code>
                {t("renderer:accounts.issueHttpStatus", { status: account.issue.httpStatus })}
              </code>
            )}
          </div>
        </div>
        <div className="overview-account-row__actions">
          {importedCredential ? (
            <AccountIconButton
              disabled={actionBusy || busy || onRotateTokens === undefined}
              icon="rotate"
              label={
                pending === `rotate:${account.id}`
                  ? t("renderer:accounts.tokenRotationInProgress")
                  : t("renderer:accounts.rotateTokens")
              }
              onClick={() => onRotateTokens?.()}
              pending={pending === `rotate:${account.id}`}
            />
          ) : null}
          <AccountIconButton
            disabled={actionBusy || busy || !account.enabled}
            icon="check"
            label={
              pending === `quota:${account.id}`
                ? t("renderer:accounts.checkingAccount")
                : t("renderer:accounts.checkAccount")
            }
            onClick={onRefreshQuota}
            pending={pending === `quota:${account.id}`}
          />
          {canReauthenticate(account) ? (
            <AccountIconButton
              disabled={actionBusy || busy}
              icon="reauthenticate"
              label={t("common:actions.reauthenticate")}
              onClick={onReauthenticate}
              pending={pending === `authorization:${account.id}`}
            />
          ) : null}
          <AccountIconButton
            danger
            disabled={actionBusy || busy}
            icon="remove"
            label={t("common:actions.remove")}
            onClick={removeAccount}
            pending={pending === `remove:${account.id}`}
          />
        </div>
      </li>
    );
  }

  const quotaValue =
    quotaWindow === undefined
      ? t("renderer:quota.noData")
      : quotaWindow.remainingPercent === null
        ? formatQuotaValue(quotaWindow, t, locale.formatLocale)
        : formatNumber(locale.formatLocale, quotaWindow.remainingPercent / 100, {
            maximumFractionDigits: 0,
            style: "percent",
          });
  const resetDescription = (window: QuotaWindowDto) => {
    const fullTime =
      window.resetsAt === null || !Number.isFinite(Date.parse(window.resetsAt))
        ? t("renderer:quota.resetUnknown")
        : t("renderer:quota.resetsDate", {
            value: formatDateTime(locale.formatLocale, new Date(window.resetsAt), {
              dateStyle: "long",
              timeStyle: "short",
            }),
          });
    return `${formatQuotaWindowName(window, t)} · ${fullTime}`;
  };
  const detailsId = `account-details-${account.id}`;
  const quotaDetailsId = `account-quota-${account.id}`;
  const hasQuotaDetails = account.quota !== undefined || account.quotaRefresh !== undefined;
  const quotaRefreshLabel =
    account.quotaRefresh === undefined || account.quotaRefresh.state === "idle"
      ? undefined
      : t(
          account.quotaRefresh.state === "checking"
            ? "renderer:quota.refreshChecking"
            : account.quotaRefresh.state === "queued"
              ? "renderer:quota.refreshQueued"
              : "renderer:quota.refreshPaused",
        );
  const quotaChecking =
    account.quotaRefresh?.state === "checking" || account.quotaRefresh?.state === "queued";
  const quotaAssessment = account.quota?.assessment;
  const quotaIndicator = (
    <span aria-hidden="true" className="overview-account-row__quota-indicator">
      {quotaChecking ? (
        <ActivityIndicator />
      ) : quotaAssessment !== undefined && quotaAssessment !== "fresh" ? (
        <span
          className={`overview-account-row__quota-dot overview-account-row__quota-dot--${quotaAssessment}`}
        />
      ) : null}
    </span>
  );

  return (
    <li
      className={`overview-account-row${
        importedCredential ? " overview-account-row--credential-import" : ""
      }${rowActive ? " overview-account-row--active" : ""}`}
      data-account-id={account.id}
      title={
        globallyPinned
          ? t("renderer:accounts.routing.onlyAccount")
          : rowActive
            ? t("renderer:integration.mode.inUse")
            : undefined
      }
    >
      <div className="overview-account-row__main">
        {identity}
        <div className="overview-account-row__state">
          <div>
            <span className={`account-status account-status--${account.status}`}>
              {t(`renderer:accounts.status.${account.status}`)}
            </span>
            {globallyPinned ? (
              <span className="account-routing-role account-routing-role--pinned">
                {t("renderer:accounts.routing.onlyAccount")}
              </span>
            ) : null}
          </div>
          {subscriptionRemaining === undefined ? (
            <small>{t("renderer:accounts.metadata.subscriptionUnknown")}</small>
          ) : (
            <time
              className="overview-account-row__subscription"
              dateTime={account.subscriptionActiveUntil}
              title={t("renderer:accounts.metadata.activeUntil", {
                date: subscriptionActiveUntil,
              })}
            >
              {subscriptionRemaining}
            </time>
          )}
        </div>
        <div
          aria-describedby={hasQuotaDetails ? quotaDetailsId : undefined}
          aria-label={t("renderer:quota.title")}
          className="overview-account-row__quota"
          onBlur={() => setQuotaDetailsOpen(false)}
          onFocus={() => setQuotaDetailsOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setQuotaDetailsOpen(false);
          }}
          onMouseEnter={() => setQuotaDetailsOpen(true)}
          onMouseLeave={() => setQuotaDetailsOpen(false)}
          role="group"
          tabIndex={hasQuotaDetails ? 0 : undefined}
        >
          {quotaWindow === undefined ? (
            <div className="overview-account-row__quota-value">
              <strong>{quotaValue}</strong>
              {quotaIndicator}
            </div>
          ) : null}
          <span className="visually-hidden" role="status">
            {quotaRefreshLabel}
          </span>
          {hasQuotaDetails ? (
            <div
              className="overview-account-row__quota-tooltip"
              hidden={!quotaDetailsOpen}
              id={quotaDetailsId}
              role="tooltip"
            >
              {quotaAssessment === undefined ? null : (
                <span>{t(`renderer:quota.assessment.${quotaAssessment}`)}</span>
              )}
              <span>
                {account.quota === undefined
                  ? t("renderer:quota.lastObservedUnknown")
                  : t("renderer:quota.lastObserved", {
                      date: formatTimestamp(account.quota.capturedAt),
                    })}
              </span>
              {quotaRefreshLabel === undefined ? null : <span>{quotaRefreshLabel}</span>}
              {account.quotaRefresh === undefined ? null : (
                <span>
                  {account.quotaRefresh.nextCheckNotBefore !== null &&
                  new Date(account.quotaRefresh.nextCheckNotBefore).getTime() > now.getTime()
                    ? t("renderer:quota.nextCheckNotBefore", {
                        date: formatTimestamp(account.quotaRefresh.nextCheckNotBefore),
                      })
                    : t("renderer:quota.nextCheckUnknown")}
                </span>
              )}
            </div>
          ) : null}
          {compactQuotaWindows.length === 0 ? null : (
            <div className="overview-account-row__quota-windows">
              {compactQuotaWindows.map((window, index) => {
                const percent = window.remainingPercent;
                const windowName = formatCompactQuotaWindowName(window, t);
                const reset = isFiveHourQuotaWindow(window)
                  ? formatResetCountdown(window.resetsAt, now, t, locale.formatLocale)
                  : formatResetTime(window.resetsAt, now, t, locale.formatLocale);
                const resetFull = resetDescription(window);
                return (
                  <div
                    className="overview-account-row__quota-window"
                    key={`${window.kind}-${window.observedAt}-${index}`}
                    title={resetFull}
                  >
                    <div className="overview-account-row__quota-window-topline">
                      <span className="overview-account-row__quota-window-label">
                        <span>{windowName}</span>
                        {index === 0 ? quotaIndicator : null}
                      </span>
                      <strong title={formatQuotaValue(window, t, locale.formatLocale)}>
                        {percent === null
                          ? formatQuotaValue(window, t, locale.formatLocale)
                          : formatNumber(locale.formatLocale, percent / 100, {
                              maximumFractionDigits: 0,
                              style: "percent",
                            })}
                      </strong>
                    </div>
                    {percent === null ? (
                      <span className="overview-account-row__quota-window-reset" title={resetFull}>
                        {reset}
                      </span>
                    ) : (
                      <div
                        aria-label={t("renderer:quota.percentRemainingLabel", {
                          value: formatNumber(locale.formatLocale, percent, {
                            maximumFractionDigits: 0,
                          }),
                        })}
                        className="overview-account-row__quota-meter"
                      >
                        <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="overview-account-row__reset">
          {compactQuotaWindows.length === 0 ? (
            <span
              aria-label={t("renderer:quota.resetUnknown")}
              title={t("renderer:quota.resetUnknown")}
            >
              —
            </span>
          ) : (
            compactQuotaWindows.map((window, index) => {
              const description = resetDescription(window);
              return (
                <span
                  aria-label={description}
                  className="overview-account-row__reset-window"
                  key={`${window.kind}-${index}`}
                  role="group"
                  tabIndex={0}
                >
                  <span className="overview-account-row__reset-code" aria-hidden="true">
                    {formatQuotaWindowCode(window, t)}
                  </span>
                  <span className="overview-account-row__reset-countdown">
                    {formatCompactResetCountdown(window.resetsAt, now, t, locale.formatLocale)}
                  </span>
                  <span aria-hidden="true" className="overview-account-row__reset-tooltip">
                    {description}
                  </span>
                </span>
              );
            })
          )}
        </div>
        <time
          className="overview-account-row__added"
          dateTime={account.createdAt}
          title={createdAtFull}
        >
          {createdAtShort}
        </time>
        <div className="overview-account-row__actions">
          {automaticConnected && routing !== null ? (
            <AccountIconButton
              active={globallyPinned}
              disabled={globallyPinned || actionBusy || busy || !isRoutingEligible(account)}
              icon="pin"
              label={
                pending === `routing:${account.id}`
                  ? t("renderer:accounts.routing.pinning")
                  : t(
                      globallyPinned
                        ? "renderer:accounts.routing.onlyAccount"
                        : "renderer:accounts.routing.useOnlyAccount",
                    )
              }
              onClick={onPin}
              pending={pending === `routing:${account.id}`}
            />
          ) : null}
          {integrationMode?.mode === "native-manual" ? (
            <AccountIconButton
              active={nativeActive}
              disabled={
                nativeActive || actionBusy || busy || !account.enabled || !integrationMode.available
              }
              icon="switch"
              label={
                pending === `native:${account.id}`
                  ? t("renderer:integration.mode.switching")
                  : t(
                      nativeActive
                        ? "renderer:integration.mode.inUse"
                        : "renderer:integration.mode.useAndRestart",
                    )
              }
              onClick={onUseNative}
              pending={pending === `native:${account.id}`}
            />
          ) : null}
          {resetAvailable ? (
            <details
              className="account-reset-expiries"
              ref={resetDetailsRef}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !event.currentTarget.open) return;
                event.preventDefault();
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }}
            >
              <summary
                aria-label={t("renderer:quota.resetCredits", { count: resetCreditCount })}
                aria-busy={pending === `reset:${account.id}`}
                className="account-action-button account-action-button--reset account-reset-expiries__trigger"
              >
                {pending === `reset:${account.id}` ? (
                  <ActivityIndicator />
                ) : (
                  <AccountActionIcon name="reset" />
                )}
                {resetCreditCount > 1 ? (
                  <span aria-hidden="true" className="account-action-button__badge">
                    {resetCreditCount > 99 ? "99+" : resetCreditCount}
                  </span>
                ) : null}
                {urgentResetCredit ? (
                  <span aria-hidden="true" className="account-action-button__urgent">
                    🔥
                  </span>
                ) : null}
              </summary>
              <div
                className="account-action-tooltip__content account-action-tooltip__content--reset account-reset-expiries__panel"
                tabIndex={0}
              >
                {resetExpiryContent}
                <button
                  className="button button--reset account-reset-expiries__use"
                  disabled={actionBusy || busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        t("renderer:accounts.resetQuotaConfirm", { email: account.email }),
                      )
                    ) {
                      resetDetailsRef.current?.removeAttribute("open");
                      onResetQuota();
                    }
                  }}
                  type="button"
                >
                  {t("common:actions.useQuotaReset")}
                </button>
              </div>
            </details>
          ) : null}
          {importedCredential ? (
            <AccountIconButton
              disabled={actionBusy || busy || onRotateTokens === undefined}
              icon="rotate"
              label={
                pending === `rotate:${account.id}`
                  ? t("renderer:accounts.tokenRotationInProgress")
                  : t("renderer:accounts.rotateTokens")
              }
              onClick={() => onRotateTokens?.()}
              pending={pending === `rotate:${account.id}`}
            />
          ) : null}
          <AccountIconButton
            disabled={actionBusy || busy || !account.enabled}
            icon="refresh"
            label={
              pending === `quota:${account.id}`
                ? t("common:actions.refreshingQuota")
                : t("common:actions.refreshQuota")
            }
            onClick={onRefreshQuota}
            pending={pending === `quota:${account.id}`}
          />
          <details className="account-more-actions" ref={moreActionsRef}>
            <summary
              aria-label={t("renderer:accounts.moreActions")}
              className="account-action-button"
              role="button"
              title={t("renderer:accounts.moreActions")}
            >
              <AccountActionIcon name="more" />
            </summary>
            <div className="account-more-actions__panel">
              {nativeActive ? (
                <p className="account-more-actions__note">
                  {t("renderer:accounts.nativeActiveMutationHint")}
                </p>
              ) : null}
              <button
                aria-controls={detailsId}
                aria-expanded={detailsOpen}
                className="button"
                onClick={() => {
                  setDetailsOpen((open) => !open);
                  closeActions();
                }}
                type="button"
              >
                {t(
                  detailsOpen
                    ? "renderer:accounts.table.hideDetails"
                    : "renderer:accounts.table.showDetails",
                )}
              </button>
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
                onClick={removeAccount}
                type="button"
              >
                {pending === `remove:${account.id}` ? <ActivityIndicator /> : null}
                {t("common:actions.remove")}
              </button>
            </div>
          </details>
        </div>
      </div>

      {account.issue === undefined ? null : (
        <div className="overview-account-row__notice">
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

      {detailsOpen ? (
        <div className="overview-account-row__details" id={detailsId}>
          <QuotaCard compact embedded quota={account.quota} />
          <dl className="overview-account-row__metadata">
            <div>
              <dt>{t("renderer:accounts.table.accountId")}</dt>
              <dd>
                <code title={account.id}>{account.id}</code>
              </dd>
            </div>
            <div>
              <dt>{t("renderer:accounts.table.added")}</dt>
              <dd>{createdAtFull}</dd>
            </div>
            <div>
              <dt>{t("renderer:accounts.table.updated")}</dt>
              <dd>{formatTimestamp(account.updatedAt)}</dd>
            </div>
            {account.lastAuthenticatedAt === undefined ? null : (
              <div>
                <dt>{t("renderer:accounts.table.lastAuthenticated")}</dt>
                <dd>{formatTimestamp(account.lastAuthenticatedAt)}</dd>
              </div>
            )}
            {account.lastSuccessfulRequestAt === undefined ? null : (
              <div>
                <dt>{t("renderer:accounts.table.lastSuccessfulRequest")}</dt>
                <dd>{formatTimestamp(account.lastSuccessfulRequestAt)}</dd>
              </div>
            )}
            {account.workspaceId === undefined ? null : (
              <div>
                <dt>{t("renderer:accounts.table.workspaceId")}</dt>
                <dd>
                  <code title={account.workspaceId}>{account.workspaceId}</code>
                </dd>
              </div>
            )}
          </dl>
        </div>
      ) : null}
    </li>
  );
}
