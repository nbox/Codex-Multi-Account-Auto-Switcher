import type { QuotaWindowDto } from "@codex-switcher/shared-ipc";
import { formatDateTime, formatNumber, type TranslationKey } from "@codex-switcher/localization";
import type { TOptions } from "i18next";

type Translate = (key: TranslationKey, options?: TOptions) => string;

export function formatQuotaValue(
  window: QuotaWindowDto,
  translate: Translate,
  formatLocale: string,
): string {
  if (window.remainingPercent !== null) {
    return translate("renderer:quota.percentRemaining", {
      value: formatNumber(formatLocale, window.remainingPercent, { maximumFractionDigits: 2 }),
    });
  }
  if (window.absolute !== null) {
    const capacity =
      window.absolute.capacity === undefined
        ? ""
        : ` / ${formatNumber(formatLocale, window.absolute.capacity, {
            maximumFractionDigits: 2,
          })}`;
    return `${formatNumber(formatLocale, window.absolute.remaining, {
      maximumFractionDigits: 2,
    })}${capacity} ${window.absolute.unit}`;
  }
  return translate("renderer:quota.capacityUnknown");
}

export function formatQuotaWindowName(window: QuotaWindowDto, translate: Translate): string {
  return (
    window.limitName ??
    (window.durationSeconds === 18_000
      ? translate("renderer:quota.window.fiveHour")
      : window.kind === "other" && window.durationSeconds === null
        ? translate("renderer:quota.window.unidentified")
        : translate(`renderer:quota.window.${window.kind}`))
  );
}

export function formatResetTime(
  resetAt: string | null,
  now: Date,
  translate: Translate,
  formatLocale: string,
): string {
  if (resetAt === null) return translate("renderer:quota.resetUnknown");
  const resetMs = Date.parse(resetAt);
  const nowMs = now.getTime();
  if (!Number.isFinite(resetMs) || !Number.isFinite(nowMs)) {
    return translate("renderer:quota.resetUnknown");
  }
  const deltaMs = resetMs - nowMs;
  if (deltaMs <= 0) return translate("renderer:quota.resetDue");
  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 60) {
    return translate("renderer:quota.resetsMinutes", { count: Math.max(1, minutes) });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return translate("renderer:quota.resetsHours", { count: hours });
  return translate("renderer:quota.resetsDate", {
    value: formatDateTime(formatLocale, resetMs, {
      dateStyle: "medium",
      timeStyle: "short",
    }),
  });
}
