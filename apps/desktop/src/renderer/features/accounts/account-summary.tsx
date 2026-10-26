import type { AccountDto, QuotaWindowDto } from "@codex-switcher/shared-ipc";
import { formatDateTime, formatNumber, type TranslationKey } from "@codex-switcher/localization";
import { ActivityIndicator } from "../../components/activity-indicator.js";
import { useAppLocalization } from "../../localization.js";
import { formatSubscriptionRemaining } from "../overview/subscription-format.js";
import {
  formatCompactQuotaWindowName,
  formatQuotaValue,
  formatResetCountdown,
  formatResetTime,
  isFiveHourQuotaWindow,
  isWeeklyQuotaWindow,
} from "../quota/quota-format.js";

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

export function compactQuotaWindows(account: AccountDto): readonly QuotaWindowDto[] {
  const windows = account.quota?.windows ?? [];
  const primary = primaryQuotaWindow(windows);
  const compact = [windows.find(isFiveHourQuotaWindow), windows.find(isWeeklyQuotaWindow)].filter(
    (window, index, values): window is QuotaWindowDto =>
      window !== undefined && values.indexOf(window) === index,
  );
  if (compact.length === 0 && primary !== undefined) compact.push(primary);
  return compact;
}

function resetDescription(
  window: QuotaWindowDto,
  translate: (key: TranslationKey, options?: Record<string, unknown>) => string,
  locale: string,
): string {
  if (window.resetsAt === null || !Number.isFinite(Date.parse(window.resetsAt))) {
    return translate("renderer:quota.resetUnknown");
  }
  return translate("renderer:quota.resetsDate", {
    value: formatDateTime(locale, new Date(window.resetsAt), {
      dateStyle: "long",
      timeStyle: "short",
    }),
  });
}

export function AccountQuotaWindows({
  account,
  className = "account-quota-summary__windows",
  now,
  showResets = false,
}: {
  readonly account: AccountDto;
  readonly className?: string;
  readonly now: Date;
  readonly showResets?: boolean;
}) {
  const { locale, t } = useAppLocalization();
  const windows = compactQuotaWindows(account);
  const quotaChecking =
    account.quotaRefresh?.state === "checking" || account.quotaRefresh?.state === "queued";
  const quotaAssessment = account.quota?.assessment;
  if (windows.length === 0) {
    return <span className="account-quota-summary__unknown">{t("renderer:quota.noData")}</span>;
  }
  return (
    <div className={className}>
      {windows.map((window, index) => {
        const percent = window.remainingPercent;
        const reset = isFiveHourQuotaWindow(window)
          ? formatResetCountdown(window.resetsAt, now, t, locale.formatLocale)
          : formatResetTime(window.resetsAt, now, t, locale.formatLocale);
        const description = resetDescription(window, t, locale.formatLocale);
        return (
          <div
            className="account-quota-summary__window overview-account-row__quota-window"
            title={description}
            key={`${window.kind}-${window.observedAt}-${index}`}
          >
            <div className="account-quota-summary__window-topline overview-account-row__quota-window-topline">
              <span className="overview-account-row__quota-window-label">
                <span>{formatCompactQuotaWindowName(window, t)}</span>
                {index === 0 ? (
                  <span aria-hidden="true" className="overview-account-row__quota-indicator">
                    {quotaChecking ? (
                      <ActivityIndicator />
                    ) : quotaAssessment !== undefined && quotaAssessment !== "fresh" ? (
                      <span
                        className={`overview-account-row__quota-dot overview-account-row__quota-dot--${quotaAssessment}`}
                      />
                    ) : null}
                  </span>
                ) : null}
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
            {percent === null || showResets ? (
              <span
                className="account-quota-summary__reset overview-account-row__quota-window-reset"
                title={description}
              >
                {reset}
              </span>
            ) : null}
            {percent === null ? null : (
              <div
                aria-label={t("renderer:quota.percentRemainingLabel", {
                  value: formatNumber(locale.formatLocale, percent, { maximumFractionDigits: 0 }),
                })}
                className="account-quota-summary__meter"
                role="img"
              >
                <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function AccountSelectionSummary({
  account,
  now,
}: {
  readonly account: AccountDto;
  readonly now: Date;
}) {
  const { locale, t } = useAppLocalization();
  const displayName = account.displayName?.trim();
  const hasDistinctName =
    displayName !== undefined &&
    displayName.length > 0 &&
    displayName.toLocaleLowerCase() !== account.email.toLocaleLowerCase();
  const accountPlan = planLabel(account.plan);
  const subscriptionRemaining = formatSubscriptionRemaining(
    account.subscriptionActiveUntil,
    now,
    t,
    locale.formatLocale,
  );
  const assessment = account.quota?.assessment;
  const status = account.enabled ? account.status : "disabled";
  return (
    <div className="account-selection-summary">
      <div className="account-selection-summary__identity">
        <div className="account-selection-summary__name-line">
          <strong title={hasDistinctName ? displayName : account.email}>
            {hasDistinctName ? displayName : account.email}
          </strong>
          <span className="account-plan-label">
            {accountPlan ??
              `${t("renderer:accounts.metadata.plan")}: ${t("renderer:accounts.metadata.unknown")}`}
          </span>
        </div>
        {hasDistinctName ? <span title={account.email}>{account.email}</span> : null}
      </div>
      <div className="account-selection-summary__state">
        <span className={`account-status account-status--${status}`}>
          {t(`renderer:accounts.status.${status}`)}
        </span>
        {subscriptionRemaining === undefined ? (
          <small>{t("renderer:accounts.metadata.subscriptionUnknown")}</small>
        ) : (
          <small>{subscriptionRemaining}</small>
        )}
        {assessment === undefined ? null : (
          <small>{t(`renderer:quota.assessment.${assessment}`)}</small>
        )}
        {account.issue === undefined ? null : (
          <small>{t(`renderer:accounts.issue.${account.issue.code}`)}</small>
        )}
      </div>
      <AccountQuotaWindows account={account} now={now} showResets />
    </div>
  );
}
