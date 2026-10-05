import { useEffect, useRef, useState } from "react";

import type { AccountTokenUsageResponse, UsageSummaryResponse } from "@codex-switcher/shared-ipc";
import { formatDateTime, formatNumber } from "@codex-switcher/localization";

import { ActivityIndicator, LoadingState } from "../../components/activity-indicator.js";
import { formatCompactAccountId } from "../accounts/format-account-id.js";
import { useAppLocalization } from "../../localization.js";
import { APP_SUMMARY_CHANGED_EVENT } from "../../app-summary-events.js";

export interface UsagePanelProps {
  readonly summary: UsageSummaryResponse | null;
  readonly error: string | null;
  readonly loading?: boolean;
  readonly accountTokenUsage?: AccountTokenUsageResponse | null;
  readonly accountTokenUsageError?: string | null;
  readonly accountTokenUsageLoading?: boolean;
  readonly onRetryAccountTokenUsage?: () => void;
  readonly range?: UsageRange;
  readonly onRangeChange?: (range: UsageRange) => void;
  readonly customStart?: string;
  readonly customEnd?: string;
  readonly onCustomStartChange?: (value: string) => void;
  readonly onCustomEndChange?: (value: string) => void;
  readonly accountLabels?: Readonly<Record<string, string>>;
  readonly collectionPaused?: boolean;
  readonly clearingHistory?: boolean;
  readonly clearHistoryResult?: string | null;
  readonly onClearHistory?: () => void;
}

type UsageRange = "today" | "7d" | "30d" | "custom";

function localDate(date: Date): string {
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function datesForRange(range: Exclude<UsageRange, "custom">, now = new Date()) {
  const start = new Date(now);
  if (range === "today") start.setHours(0, 0, 0, 0);
  else start.setDate(start.getDate() - (range === "7d" ? 7 : 30));
  return { start: localDate(start), end: localDate(now) };
}

function usageInterval(
  range: UsageRange,
  customStart?: string,
  customEnd?: string,
  now = new Date(),
): {
  readonly startAt: string;
  readonly endAt: string;
} {
  const end = new Date(now.getTime() + 1_000);
  const start = new Date(now);
  if (range === "custom" && customStart !== undefined && customEnd !== undefined) {
    const selectedStart = new Date(`${customStart}T00:00:00`);
    const selectedEnd = new Date(`${customEnd}T00:00:00`);
    selectedEnd.setDate(selectedEnd.getDate() + 1);
    return { startAt: selectedStart.toISOString(), endAt: selectedEnd.toISOString() };
  }
  if (range === "today") start.setHours(0, 0, 0, 0);
  else start.setDate(start.getDate() - (range === "7d" ? 7 : 30));
  return { startAt: start.toISOString(), endAt: end.toISOString() };
}

export function UsagePanel({
  summary,
  error,
  loading = false,
  accountTokenUsage = null,
  accountTokenUsageError = null,
  accountTokenUsageLoading = false,
  onRetryAccountTokenUsage,
  range = "7d",
  onRangeChange = () => undefined,
  customStart,
  customEnd,
  onCustomStartChange = () => undefined,
  onCustomEndChange = () => undefined,
  accountLabels = {},
  collectionPaused = false,
  clearingHistory = false,
  clearHistoryResult = null,
  onClearHistory,
}: UsagePanelProps) {
  const { locale, t } = useAppLocalization();
  const number = (value: number) => formatNumber(locale.formatLocale, value);
  const nullableNumber = (value: number | null) =>
    value === null ? t("renderer:usage.accountTokensNotReported") : number(value);
  const accountName = (accountId: string) =>
    accountLabels[accountId] ?? <code>{formatCompactAccountId(accountId)}</code>;
  const maximumAccountDay = Math.max(
    ...(accountTokenUsage?.days.map(({ tokens }) => tokens) ?? []),
    1,
  );

  return (
    <section
      aria-busy={loading || accountTokenUsageLoading}
      className="usage-panel"
      aria-labelledby="usage-title"
    >
      <div className="usage-intro">
        <div>
          <p className="section-kicker">{t("renderer:usage.history")}</p>
          <h2 id="usage-title">{t("renderer:usage.title")}</h2>
          <p>{t("renderer:usage.privacy")}</p>
        </div>
        <div className="usage-range" role="group" aria-label={t("renderer:usage.period")}>
          {(["today", "7d", "30d", "custom"] as const).map((value) => (
            <button
              className={`button${range === value ? " button--primary" : ""}`}
              key={value}
              onClick={() => onRangeChange(value)}
              type="button"
            >
              {t(`renderer:usage.range.${value}`)}
            </button>
          ))}
          <div className="usage-date-range">
            <label>
              <span>{t("renderer:usage.fromDate")}</span>
              <input
                max={customEnd}
                onChange={(event) => onCustomStartChange(event.target.value)}
                type="date"
                value={customStart}
              />
            </label>
            <label>
              <span>{t("renderer:usage.toDate")}</span>
              <input
                min={customStart}
                onChange={(event) => onCustomEndChange(event.target.value)}
                type="date"
                value={customEnd}
              />
            </label>
          </div>
        </div>
      </div>

      <section className="usage-chart usage-account-tokens" aria-labelledby="account-tokens-title">
        <div className="usage-section-heading">
          <div>
            <p className="section-kicker">{t("renderer:usage.accountTokensKicker")}</p>
            <h2 id="account-tokens-title">{t("renderer:usage.accountTokensTitle")}</h2>
            <p>{t("renderer:usage.accountTokensDescription")}</p>
          </div>
          {accountTokenUsage === null ? null : (
            <span className="usage-section-heading__meta">
              {t("renderer:usage.accountTokensFetchedAt", {
                date: formatDateTime(locale.formatLocale, Date.parse(accountTokenUsage.fetchedAt), {
                  dateStyle: "medium",
                  timeStyle: "short",
                }),
              })}
            </span>
          )}
        </div>

        {accountTokenUsageLoading && accountTokenUsage === null ? (
          <LoadingState>{t("renderer:usage.accountTokensLoading")}</LoadingState>
        ) : null}
        {accountTokenUsageLoading && accountTokenUsage !== null ? (
          <LoadingState className="usage-refresh-state" compact>
            {t("renderer:usage.accountTokensRefreshing")}
          </LoadingState>
        ) : null}
        {accountTokenUsageError === null ? null : (
          <div className="notice notice--error usage-account-tokens__error" role="alert">
            <span>{accountTokenUsageError}</span>
            {onRetryAccountTokenUsage === undefined ? null : (
              <button
                className="button"
                disabled={accountTokenUsageLoading}
                onClick={onRetryAccountTokenUsage}
                type="button"
              >
                {t("renderer:usage.accountTokensRetry")}
              </button>
            )}
          </div>
        )}

        {accountTokenUsage === null ? null : (
          <>
            {accountTokenUsage.unavailableAccountCount === 0 ? null : (
              <div className="notice notice--warning" role="status">
                <span>
                  {t("renderer:usage.accountTokensPartial", {
                    available: number(accountTokenUsage.availableAccountCount),
                    total: number(accountTokenUsage.accountCount),
                  })}
                  {accountTokenUsage.accounts.some(
                    (account) => account.status === "unavailable" && account.reason === "timeout",
                  )
                    ? ` ${t("renderer:usage.accountTokensTimeout")}`
                    : null}
                </span>
                {onRetryAccountTokenUsage === undefined ? null : (
                  <button
                    className="button"
                    disabled={accountTokenUsageLoading}
                    onClick={onRetryAccountTokenUsage}
                    type="button"
                  >
                    {t("renderer:usage.accountTokensRetry")}
                  </button>
                )}
              </div>
            )}
            <div
              className="usage-summary-grid usage-summary-grid--account-tokens"
              aria-label={t("renderer:usage.accountTokensSummary")}
            >
              <article className="summary-card">
                <span className="summary-card__label">
                  {t("renderer:usage.accountTokensSelectedPeriod")}
                </span>
                <strong>{nullableNumber(accountTokenUsage.periodTokens)}</strong>
                <span className="summary-card__detail">
                  {t("renderer:usage.accountTokensPeriodCoverage", {
                    covered: number(accountTokenUsage.periodCoverageCount),
                    total: number(accountTokenUsage.accountCount),
                  })}
                </span>
              </article>
              <article className="summary-card">
                <span className="summary-card__label">
                  {t("renderer:usage.accountTokensLifetime")}
                </span>
                <strong>{nullableNumber(accountTokenUsage.lifetimeTokens)}</strong>
                <span className="summary-card__detail">
                  {t("renderer:usage.accountTokensLifetimeCoverage", {
                    covered: number(accountTokenUsage.lifetimeCoverageCount),
                    total: number(accountTokenUsage.accountCount),
                  })}
                </span>
              </article>
              <article className="summary-card">
                <span className="summary-card__label">
                  {t("renderer:usage.accountTokensAccounts")}
                </span>
                <strong>
                  {number(accountTokenUsage.availableAccountCount)} /{" "}
                  {number(accountTokenUsage.accountCount)}
                </strong>
                <span className="summary-card__detail">
                  {t("renderer:usage.accountTokensAccountsDetail")}
                </span>
              </article>
            </div>

            <div>
              <h3 className="usage-subheading">{t("renderer:usage.accountTokensChart")}</h3>
              {accountTokenUsage.days.length === 0 ? (
                <div className="usage-empty">{t("renderer:usage.accountTokensChartEmpty")}</div>
              ) : (
                <div
                  className="usage-chart__bars"
                  role="img"
                  aria-label={t("renderer:usage.accountTokensByDay")}
                >
                  {accountTokenUsage.days.map((day) => (
                    <div
                      className="usage-chart__bar"
                      key={day.date}
                      title={t("renderer:usage.accountTokensDayTitle", {
                        date: day.date,
                        tokens: number(day.tokens),
                      })}
                    >
                      <span
                        style={{
                          height: `${Math.max(8, Math.round((day.tokens / maximumAccountDay) * 100))}%`,
                        }}
                      />
                      <small>{day.date.slice(5)}</small>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {accountTokenUsage.accounts.length === 0 ? (
              <div className="usage-empty">{t("renderer:usage.accountTokensNoAccounts")}</div>
            ) : (
              <div className="usage-table-wrap">
                <table className="usage-table">
                  <caption>{t("renderer:usage.accountTokensByAccount")}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("renderer:usage.account")}</th>
                      <th scope="col">{t("renderer:usage.accountTokensSelectedPeriod")}</th>
                      <th scope="col">{t("renderer:usage.accountTokensLifetime")}</th>
                      <th scope="col">{t("renderer:usage.accountTokensPeakDay")}</th>
                      <th scope="col">{t("renderer:usage.accountTokensUpdated")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accountTokenUsage.accounts.map((account) => (
                      <tr key={account.accountId}>
                        <th scope="row">{accountName(account.accountId)}</th>
                        {account.status === "unavailable" ? (
                          <td colSpan={4}>{t("renderer:usage.accountTokensUnavailable")}</td>
                        ) : (
                          <>
                            <td>{nullableNumber(account.periodTokens)}</td>
                            <td>{nullableNumber(account.lifetimeTokens)}</td>
                            <td>{nullableNumber(account.peakDailyTokens)}</td>
                            <td>
                              {account.statsAsOf === null && account.generatedAt === null
                                ? t("renderer:usage.accountTokensNotReported")
                                : formatDateTime(
                                    locale.formatLocale,
                                    Date.parse(account.statsAsOf ?? account.generatedAt ?? ""),
                                    { dateStyle: "medium", timeStyle: "short" },
                                  )}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {collectionPaused ? (
        <div className="notice notice--warning usage-collection-notice" role="status">
          <strong>{t("renderer:usage.collectionPausedTitle")}</strong>
          <span>{t("renderer:usage.collectionPausedDescription")}</span>
        </div>
      ) : null}

      <div className="usage-refresh-slot">
        {loading && summary !== null ? (
          <LoadingState className="usage-refresh-state" compact>
            {t("renderer:usage.refreshing")}
          </LoadingState>
        ) : null}
      </div>

      {summary === null && error === null ? (
        <LoadingState>{t("renderer:usage.loading")}</LoadingState>
      ) : null}

      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      {summary === null ? null : (
        <>
          <section className="usage-history-storage" aria-labelledby="usage-storage-title">
            <div className="usage-history-storage__header">
              <div>
                <p className="section-kicker">{t("renderer:usage.storageKicker")}</p>
                <h2 id="usage-storage-title">{t("renderer:usage.storageTitle")}</h2>
                <p>
                  {t("renderer:usage.storageUsed", {
                    used: formatNumber(
                      locale.formatLocale,
                      summary.storage.usedBytes / 1024 / 1024,
                      { maximumFractionDigits: 1 },
                    ),
                    limit: formatNumber(
                      locale.formatLocale,
                      summary.storage.budgetBytes / 1024 / 1024,
                    ),
                  })}
                </p>
                <p>
                  {summary.storage.oldestRetainedAt === null
                    ? t("renderer:usage.storageEmpty")
                    : t("renderer:usage.storageOldest", {
                        date: formatDateTime(
                          locale.formatLocale,
                          Date.parse(summary.storage.oldestRetainedAt),
                          { dateStyle: "medium", timeStyle: "short" },
                        ),
                      })}
                </p>
              </div>
              <button
                aria-busy={clearingHistory}
                className="button button--danger"
                disabled={
                  clearingHistory ||
                  onClearHistory === undefined ||
                  (summary.storage.eventCount === 0 && summary.storage.tokenRecordCount === 0)
                }
                onClick={onClearHistory}
                type="button"
              >
                {clearingHistory ? <ActivityIndicator /> : null}
                {clearingHistory
                  ? t("renderer:usage.clearingHistory")
                  : t("renderer:usage.clearHistory")}
              </button>
            </div>
            <progress
              aria-label={t("renderer:usage.storageProgress")}
              max={summary.storage.budgetBytes}
              value={Math.min(summary.storage.usedBytes, summary.storage.budgetBytes)}
            />
            <p className="usage-history-storage__note">{t("renderer:usage.storageDescription")}</p>
            {clearHistoryResult === null ? null : (
              <p className="notice notice--success" role="status">
                {clearHistoryResult}
              </p>
            )}
          </section>
          <div className="usage-summary-grid" aria-label={t("renderer:usage.summary")}>
            <article className="summary-card">
              <span className="summary-card__label">{t("renderer:usage.requests")}</span>
              <strong>{number(summary.requestCount)}</strong>
              <span className="summary-card__detail">
                {t("renderer:usage.eventsObserved", {
                  count: summary.observedEventCount,
                  formattedCount: number(summary.observedEventCount),
                })}
              </span>
            </article>
            <article className="summary-card">
              <span className="summary-card__label">{t("renderer:usage.completed")}</span>
              <strong className="status-value status-value--ready">
                {number(summary.completedCount)}
              </strong>
              <span className="summary-card__detail">{t("renderer:usage.completedDetail")}</span>
            </article>
            <article className="summary-card">
              <span className="summary-card__label">{t("renderer:usage.failed")}</span>
              <strong
                className={
                  summary.failedCount === 0
                    ? "status-value status-value--ready"
                    : "status-value status-value--warning"
                }
              >
                {number(summary.failedCount)}
              </strong>
              <span className="summary-card__detail">{t("renderer:usage.failedDetail")}</span>
            </article>
            <article className="summary-card">
              <span className="summary-card__label">{t("renderer:usage.switched")}</span>
              <strong>{number(summary.switchedRequestCount)}</strong>
              <span className="summary-card__detail">{t("renderer:usage.switchedDetail")}</span>
            </article>
            <article className="summary-card">
              <span className="summary-card__label">
                {t("renderer:usage.activeAccountSwitches")}
              </span>
              <strong>{number(summary.activeAccountSwitchCount)}</strong>
              <span className="summary-card__detail">
                {t("renderer:usage.activeAccountSwitchesDetail")}
              </span>
            </article>
          </div>

          <section className="usage-chart" aria-labelledby="token-usage-title">
            <div>
              <p className="section-kicker">{t("renderer:usage.tokens")}</p>
              <h2 id="token-usage-title">{t("renderer:usage.tokenTitle")}</h2>
              <p>{t("renderer:usage.tokenCoverage")}</p>
            </div>
            <div className="usage-summary-grid">
              <article className="summary-card">
                <span className="summary-card__label">{t("renderer:usage.inputTokens")}</span>
                <strong>{number(summary.tokenUsage?.totals.inputTokens ?? 0)}</strong>
                <span className="summary-card__detail">
                  {t("renderer:usage.cachedTokens", {
                    count: summary.tokenUsage?.totals.cachedInputTokens ?? 0,
                    formattedCount: number(summary.tokenUsage?.totals.cachedInputTokens ?? 0),
                  })}
                </span>
              </article>
              <article className="summary-card">
                <span className="summary-card__label">{t("renderer:usage.outputTokens")}</span>
                <strong>{number(summary.tokenUsage?.totals.outputTokens ?? 0)}</strong>
                <span className="summary-card__detail">
                  {t("renderer:usage.reasoningTokens", {
                    count: summary.tokenUsage?.totals.reasoningOutputTokens ?? 0,
                    formattedCount: number(summary.tokenUsage?.totals.reasoningOutputTokens ?? 0),
                  })}
                </span>
              </article>
              <article className="summary-card">
                <span className="summary-card__label">{t("renderer:usage.totalTokens")}</span>
                <strong>{number(summary.tokenUsage?.totals.totalTokens ?? 0)}</strong>
                <span className="summary-card__detail">
                  {t("renderer:usage.responsesCount", {
                    count: summary.tokenUsage?.totals.responseCount ?? 0,
                    formattedCount: number(summary.tokenUsage?.totals.responseCount ?? 0),
                  })}
                </span>
              </article>
            </div>
            {summary.tokenUsage.accounts.length === 0 ? null : (
              <div className="usage-table-wrap">
                <table className="usage-table">
                  <caption>{t("renderer:usage.tokenByAccount")}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("renderer:usage.account")}</th>
                      <th scope="col">{t("renderer:usage.inputTokens")}</th>
                      <th scope="col">{t("renderer:usage.outputTokens")}</th>
                      <th scope="col">{t("renderer:usage.totalTokens")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.tokenUsage.accounts.map((account) => (
                      <tr key={account.accountId}>
                        <th scope="row">
                          {accountLabels[account.accountId] ?? (
                            <code>{formatCompactAccountId(account.accountId)}</code>
                          )}
                        </th>
                        <td>{number(account.inputTokens)}</td>
                        <td>{number(account.outputTokens)}</td>
                        <td>{number(account.totalTokens)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="usage-token-breakdowns">
              {summary.tokenUsage.models.length === 0 ? null : (
                <div className="usage-table-wrap">
                  <table className="usage-table">
                    <caption>{t("renderer:usage.tokenByModel")}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("renderer:usage.model")}</th>
                        <th scope="col">{t("renderer:usage.inputTokens")}</th>
                        <th scope="col">{t("renderer:usage.outputTokens")}</th>
                        <th scope="col">{t("renderer:usage.totalTokens")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.tokenUsage.models.map((model) => (
                        <tr key={model.model}>
                          <th scope="row">
                            <code>{model.model}</code>
                          </th>
                          <td>{number(model.inputTokens)}</td>
                          <td>{number(model.outputTokens)}</td>
                          <td>{number(model.totalTokens)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {summary.tokenUsage.days.length === 0 ? null : (
                <div className="usage-table-wrap">
                  <table className="usage-table">
                    <caption>{t("renderer:usage.tokenByDay")}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("renderer:usage.date")}</th>
                        <th scope="col">{t("renderer:usage.inputTokens")}</th>
                        <th scope="col">{t("renderer:usage.outputTokens")}</th>
                        <th scope="col">{t("renderer:usage.totalTokens")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.tokenUsage.days.map((day) => (
                        <tr key={day.date}>
                          <th scope="row">{day.date}</th>
                          <td>{number(day.inputTokens)}</td>
                          <td>{number(day.outputTokens)}</td>
                          <td>{number(day.totalTokens)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          <section className="usage-chart" aria-labelledby="usage-chart-title">
            <div>
              <p className="section-kicker">{t("renderer:usage.trend")}</p>
              <h2 id="usage-chart-title">{t("renderer:usage.chartTitle")}</h2>
              <p>{t("renderer:usage.chartDescription")}</p>
            </div>
            {summary.timeline.length === 0 ? (
              <div className="usage-empty">{t("renderer:usage.chartEmpty")}</div>
            ) : (
              <div
                className="usage-chart__bars"
                role="img"
                aria-label={t("renderer:usage.requestsByDay")}
              >
                {summary.timeline.map((point) => {
                  const maximum = Math.max(
                    ...summary.timeline.map(({ requestCount }) => requestCount),
                  );
                  const height = Math.max(8, Math.round((point.requestCount / maximum) * 100));
                  return (
                    <div
                      className="usage-chart__bar"
                      key={point.date}
                      title={t("renderer:usage.dayTitle", {
                        date: point.date,
                        count: point.requestCount,
                        formattedCount: number(point.requestCount),
                      })}
                    >
                      <span style={{ height: `${height}%` }} />
                      <small>{point.date.slice(5)}</small>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="usage-accounts" aria-labelledby="usage-accounts-title">
            <div>
              <p className="section-kicker">{t("renderer:usage.byAccount")}</p>
              <h2 id="usage-accounts-title">{t("renderer:usage.accountActivity")}</h2>
            </div>
            {summary.accounts.length === 0 ? (
              <div className="usage-empty">{t("renderer:usage.noEvents")}</div>
            ) : (
              <div className="usage-table-wrap">
                <table className="usage-table">
                  <thead>
                    <tr>
                      <th scope="col">{t("renderer:usage.account")}</th>
                      <th scope="col">{t("renderer:usage.requests")}</th>
                      <th scope="col">{t("renderer:usage.completed")}</th>
                      <th scope="col">{t("renderer:usage.failed")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.accounts.map((account) => (
                      <tr key={account.accountId}>
                        <th scope="row">
                          {accountLabels[account.accountId] ?? (
                            <code>{formatCompactAccountId(account.accountId)}</code>
                          )}
                        </th>
                        <td>{number(account.requestCount)}</td>
                        <td>{number(account.completedCount)}</td>
                        <td>{number(account.failedCount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}

export function UsageScreen() {
  const localization = useAppLocalization();
  const { t } = localization;
  const [summary, setSummary] = useState<UsageSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accountTokenUsage, setAccountTokenUsage] = useState<AccountTokenUsageResponse | null>(
    null,
  );
  const [accountTokenUsageLoading, setAccountTokenUsageLoading] = useState(true);
  const [accountTokenUsageError, setAccountTokenUsageError] = useState<string | null>(null);
  const [accountLabels, setAccountLabels] = useState<Readonly<Record<string, string>>>({});
  const [range, setRange] = useState<UsageRange>("7d");
  const [customStart, setCustomStart] = useState(() => {
    return datesForRange("7d").start;
  });
  const [customEnd, setCustomEnd] = useState(() => localDate(new Date()));
  const [collectionPaused, setCollectionPaused] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [clearHistoryResult, setClearHistoryResult] = useState<string | null>(null);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [accountTokenUsageRefreshRevision, setAccountTokenUsageRefreshRevision] = useState(0);
  const bypassAccountTokenUsageCache = useRef(false);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let queued = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastRefreshAt = 0;

    const refresh = () => {
      if (!active) return;
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      lastRefreshAt = Date.now();
      setLoading(true);
      const interval = usageInterval(range, customStart, customEnd);
      void window.codexSwitcher
        .getUsageSummary(interval.startAt, interval.endAt)
        .then((response) => {
          if (!active) return;
          setSummary(response);
          setError(null);
        })
        .catch(() => {
          if (active) setError(t("renderer:usage.loadError"));
        })
        .finally(() => {
          inFlight = false;
          if (!active) return;
          lastRefreshAt = Date.now();
          if (queued) {
            queued = false;
            scheduleRefresh();
          }
          setLoading(false);
        });
    };
    const scheduleRefresh = () => {
      if (!active) return;
      if (inFlight) {
        queued = true;
        return;
      }
      if (timer !== null) return;
      timer = setTimeout(
        () => {
          timer = null;
          refresh();
        },
        Math.max(100, 2_000 - (Date.now() - lastRefreshAt)),
      );
    };
    const unsubscribe = window.codexSwitcher.onUsageChanged(scheduleRefresh);
    refresh();
    return () => {
      active = false;
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [customEnd, customStart, range, refreshRevision, t]);

  useEffect(() => {
    let active = true;
    let settled = false;
    const timeout = setTimeout(() => {
      if (!active || settled) return;
      settled = true;
      setAccountTokenUsageLoading(false);
      setAccountTokenUsageError(t("renderer:usage.accountTokensTimeout"));
    }, 20_000);
    const refresh = () => {
      const bypassCache = bypassAccountTokenUsageCache.current;
      bypassAccountTokenUsageCache.current = false;
      setAccountTokenUsageLoading(true);
      setAccountTokenUsageError(null);
      setAccountTokenUsage((current) =>
        current?.startDate === customStart && current.endDate === customEnd ? current : null,
      );
      void window.codexSwitcher
        .getAccountTokenUsage(customStart, customEnd, bypassCache)
        .then((response) => {
          if (!active || settled) return;
          setAccountTokenUsage(response);
          setAccountTokenUsageError(null);
        })
        .catch(() => {
          if (active && !settled)
            setAccountTokenUsageError(t("renderer:usage.accountTokensLoadError"));
        })
        .finally(() => {
          clearTimeout(timeout);
          if (active && !settled) setAccountTokenUsageLoading(false);
          settled = true;
        });
    };
    refresh();
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [accountTokenUsageRefreshRevision, customEnd, customStart, t]);

  useEffect(() => {
    let active = true;
    void window.codexSwitcher
      .listAccounts()
      .then((response) => {
        if (!active) return;
        setAccountLabels(
          Object.fromEntries(
            response.accounts.map((account) => [account.id, account.displayName ?? account.email]),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const refreshMode = () => {
      void window.codexSwitcher
        .getIntegrationMode()
        .then((response) => {
          if (active) setCollectionPaused(response.mode === "native-manual");
        })
        .catch(() => undefined);
    };
    refreshMode();
    window.addEventListener(APP_SUMMARY_CHANGED_EVENT, refreshMode);
    return () => {
      active = false;
      window.removeEventListener(APP_SUMMARY_CHANGED_EVENT, refreshMode);
    };
  }, []);

  const updateRange = (next: UsageRange) => {
    setRange(next);
    if (next === "custom") return;
    const dates = datesForRange(next);
    setCustomStart(dates.start);
    setCustomEnd(dates.end);
  };

  const clearHistory = () => {
    if (!window.confirm(t("renderer:usage.clearHistoryConfirm"))) return;
    setClearingHistory(true);
    setClearHistoryResult(null);
    setError(null);
    void window.codexSwitcher
      .clearUsageHistory()
      .then((response) => {
        setClearHistoryResult(
          t("renderer:usage.clearHistorySuccess", {
            requests: formatNumber(localization.locale.formatLocale, response.deletedRequestCount),
          }),
        );
        setRefreshRevision((value) => value + 1);
      })
      .catch(() => setError(t("renderer:usage.clearHistoryError")))
      .finally(() => setClearingHistory(false));
  };

  const retryAccountTokenUsage = () => {
    bypassAccountTokenUsageCache.current = true;
    setAccountTokenUsageRefreshRevision((value) => value + 1);
  };

  return (
    <UsagePanel
      accountLabels={accountLabels}
      accountTokenUsage={accountTokenUsage}
      accountTokenUsageError={accountTokenUsageError}
      accountTokenUsageLoading={accountTokenUsageLoading}
      collectionPaused={collectionPaused}
      clearingHistory={clearingHistory}
      clearHistoryResult={clearHistoryResult}
      customEnd={customEnd}
      customStart={customStart}
      error={error}
      loading={loading}
      onCustomEndChange={(value) => {
        setRange("custom");
        setCustomEnd(value);
      }}
      onCustomStartChange={(value) => {
        setRange("custom");
        setCustomStart(value);
      }}
      onRetryAccountTokenUsage={retryAccountTokenUsage}
      onRangeChange={updateRange}
      onClearHistory={clearHistory}
      range={range}
      summary={summary}
    />
  );
}
