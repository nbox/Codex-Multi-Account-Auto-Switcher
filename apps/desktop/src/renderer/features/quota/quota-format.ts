import type { QuotaWindowDto } from "@codex-switcher/shared-ipc";
import { formatDateTime, formatNumber, type TranslationKey } from "@codex-switcher/localization";
import type { TOptions } from "i18next";

type Translate = (key: TranslationKey, options?: TOptions) => string;

const FIVE_HOUR_SECONDS = 5 * 60 * 60;
const WEEK_SECONDS = 7 * 24 * 60 * 60;

export function isFiveHourQuotaWindow(
  window: Pick<QuotaWindowDto, "kind" | "durationSeconds">,
): boolean {
  return window.durationSeconds === FIVE_HOUR_SECONDS;
}

export function isWeeklyQuotaWindow(
  window: Pick<QuotaWindowDto, "kind" | "durationSeconds">,
): boolean {
  return window.kind === "weekly" || window.durationSeconds === WEEK_SECONDS;
}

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

/** Compact labels are intentionally independent from verbose details labels. */
export function formatCompactQuotaWindowName(window: QuotaWindowDto, translate: Translate): string {
  if (isFiveHourQuotaWindow(window)) return translate("renderer:quota.windowCompact.fiveHour");
  if (isWeeklyQuotaWindow(window)) return translate("renderer:quota.windowCompact.weekly");
  if (window.kind === "monthly") return translate("renderer:quota.windowCompact.monthly");
  if (window.kind === "short") return translate("renderer:quota.windowCompact.short");
  return window.limitName ?? translate("renderer:quota.windowCompact.other");
}

/** Stable period codes; an unidentified short window must never be labelled 5H. */
export function formatQuotaWindowCode(window: QuotaWindowDto, translate: Translate): string {
  if (isFiveHourQuotaWindow(window)) return "5H";
  if (isWeeklyQuotaWindow(window)) return "1W";
  if (window.kind === "monthly") return "1M";
  return formatCompactQuotaWindowName(window, translate);
}

/** Compact display only: reaching zero does not imply that upstream quota has refreshed. */
export function formatCompactResetCountdown(
  resetAt: string | null,
  now: Date,
  translate: Translate,
  formatLocale: string,
): string {
  const resetMs = resetAt === null ? Number.NaN : Date.parse(resetAt);
  const deltaMs = resetMs - now.getTime();
  if (!Number.isFinite(deltaMs)) return "—";
  if (deltaMs <= 0) return translate("renderer:quota.resetCompact.due");

  // Round up so that a future reset is never presented as already due.
  const totalMinutes = Math.ceil(deltaMs / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) {
    parts.push(
      translate("renderer:quota.resetCompact.days", { value: formatNumber(formatLocale, days) }),
    );
  }
  if (hours > 0) {
    parts.push(
      translate("renderer:quota.resetCompact.hours", { value: formatNumber(formatLocale, hours) }),
    );
  }
  if (minutes > 0) {
    parts.push(
      translate("renderer:quota.resetCompact.minutes", {
        value: formatNumber(formatLocale, minutes),
      }),
    );
  }
  return parts.join(" ");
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

/**
 * Formats a reset countdown with both hours and minutes when the reset is near.
 * This is used for the short (five-hour) window so that a value such as
 * "4 hr 35 min" does not lose meaningful precision.
 */
export function formatResetCountdown(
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
  const remainderMinutes = minutes % 60;
  if (hours < 48 && remainderMinutes > 0) {
    return translate("renderer:quota.resetsHoursMinutes", {
      hours,
      minutes: remainderMinutes,
    });
  }
  if (hours < 48) return translate("renderer:quota.resetsHours", { count: hours });
  return translate("renderer:quota.resetsDate", {
    value: formatDateTime(formatLocale, resetMs, {
      dateStyle: "medium",
      timeStyle: "short",
    }),
  });
}
