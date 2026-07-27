import type { QuotaSummaryDto } from "@codex-switcher/shared-ipc";
import { formatNumber } from "@codex-switcher/localization";

import { formatQuotaValue, formatResetTime } from "./quota-format.js";
import { useAppLocalization } from "../../localization.js";

export function QuotaCard({
  quota,
  compact = false,
  embedded = false,
}: {
  readonly quota: QuotaSummaryDto | undefined;
  readonly compact?: boolean;
  readonly embedded?: boolean;
}) {
  const { locale, t } = useAppLocalization();
  const className = `quota-card${compact ? " quota-card--compact" : ""}${
    embedded ? " quota-card--embedded" : ""
  }`;
  if (quota === undefined) {
    return (
      <section className={`${className} quota-card--missing`}>
        <div className="quota-card__heading">
          <strong>{t("renderer:quota.title")}</strong>
          <span className="quota-state quota-state--unknown">{t("renderer:quota.noData")}</span>
        </div>
        <p>{t("renderer:quota.missingDescription")}</p>
      </section>
    );
  }

  return (
    <section className={className}>
      <div className="quota-card__heading">
        <strong>{t("renderer:quota.windows")}</strong>
        <div className="quota-card__heading-actions">
          {quota.resetCredits?.availableCount && quota.resetCredits.availableCount > 0 ? (
            <span className="quota-state quota-state--available">
              {t("renderer:quota.resetCredits", {
                count: quota.resetCredits.availableCount,
              })}
            </span>
          ) : null}
          <span className={`quota-state quota-state--${quota.assessment}`}>
            {t(`renderer:quota.assessment.${quota.assessment}`)}
          </span>
        </div>
      </div>
      {quota.windows.length === 0 ? (
        <p>{t("renderer:quota.noWindows")}</p>
      ) : (
        <ul className="quota-window-list">
          {quota.windows.map((window, index) => {
            const percent = window.remainingPercent;
            return (
              <li className="quota-window" key={`${window.kind}-${window.observedAt}-${index}`}>
                <div className="quota-window__topline">
                  <span>
                    {window.limitName ??
                      (window.durationSeconds === 18_000
                        ? t("renderer:quota.window.fiveHour")
                        : window.kind === "other" && window.durationSeconds === null
                          ? t("renderer:quota.window.unidentified")
                          : t(`renderer:quota.window.${window.kind}`))}
                  </span>
                  <span className={`quota-state quota-state--${window.state}`}>
                    {t(`renderer:quota.state.${window.state}`)}
                  </span>
                </div>
                <div className="quota-window__value">
                  <strong>{formatQuotaValue(window, t, locale.formatLocale)}</strong>
                  <span>
                    {formatResetTime(window.resetsAt, new Date(), t, locale.formatLocale)}
                  </span>
                </div>
                {percent === null ? null : (
                  <div
                    aria-label={t("renderer:quota.percentRemainingLabel", {
                      value: formatNumber(locale.formatLocale, percent, {
                        maximumFractionDigits: 0,
                      }),
                    })}
                    className="quota-meter"
                  >
                    <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
                  </div>
                )}
                <small>
                  {window.confidence === "exact"
                    ? t("common:status.observed")
                    : t("common:status.estimated")}{" "}
                  · {window.source}
                </small>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
