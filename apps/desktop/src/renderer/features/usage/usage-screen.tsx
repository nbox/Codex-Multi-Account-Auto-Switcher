import { useEffect, useState } from "react";

import type { UsageSummaryResponse } from "@codex-switcher/shared-ipc";
import { formatNumber } from "@codex-switcher/localization";

import { formatCompactAccountId } from "../accounts/format-account-id.js";
import { useAppLocalization } from "../../localization.js";

export interface UsagePanelProps {
  readonly summary: UsageSummaryResponse | null;
  readonly error: string | null;
}

export function UsagePanel({ summary, error }: UsagePanelProps) {
  const { locale, t } = useAppLocalization();
  const number = (value: number) => formatNumber(locale.formatLocale, value);
  if (summary === null && error === null) {
    return (
      <section className="usage-panel usage-panel--loading">{t("renderer:usage.loading")}</section>
    );
  }

  return (
    <section className="usage-panel" aria-labelledby="usage-title">
      <div className="usage-intro">
        <div>
          <p className="section-kicker">{t("renderer:usage.history")}</p>
          <h2 id="usage-title">{t("renderer:usage.title")}</h2>
          <p>{t("renderer:usage.privacy")}</p>
        </div>
        <span className="usage-retention">{t("renderer:usage.retention")}</span>
      </div>

      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      {summary === null ? null : (
        <>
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
          </div>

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
                          <code>{formatCompactAccountId(account.accountId)}</code>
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
  const { t } = useAppLocalization();
  const [summary, setSummary] = useState<UsageSummaryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let queued = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const refresh = () => {
      if (!active) return;
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      void window.codexSwitcher
        .getUsageSummary()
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
          if (!active || !queued) return;
          queued = false;
          refresh();
        });
    };
    const scheduleRefresh = () => {
      if (!active || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, 100);
    };
    const unsubscribe = window.codexSwitcher.onUsageChanged(scheduleRefresh);
    refresh();
    return () => {
      active = false;
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [t]);

  return <UsagePanel error={error} summary={summary} />;
}
