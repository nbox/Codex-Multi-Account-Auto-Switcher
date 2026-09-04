import { formatNumber, type LocalizationTranslator } from "@codex-switcher/localization";

/** Whole days and remaining hours; a partial final hour must not look expired. */
export function formatSubscriptionRemaining(
  activeUntil: string | undefined,
  now: Date,
  translate: LocalizationTranslator,
  formatLocale: string,
): string | undefined {
  const deltaMs =
    (activeUntil === undefined ? Number.NaN : Date.parse(activeUntil)) - now.getTime();
  if (!Number.isFinite(deltaMs)) return undefined;
  if (deltaMs > 0 && deltaMs < 3_600_000) {
    return translate("renderer:accounts.metadata.lessThanHourLeft");
  }
  const totalHours = Math.floor(Math.max(0, deltaMs) / 3_600_000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return days > 0
    ? translate("renderer:accounts.metadata.daysHoursLeft", {
        days: formatNumber(formatLocale, days),
        hours: formatNumber(formatLocale, hours),
      })
    : translate("renderer:accounts.metadata.hoursLeft", {
        hours: formatNumber(formatLocale, hours),
      });
}
