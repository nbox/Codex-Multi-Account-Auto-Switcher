import { effectiveQuotaRemainingPercent } from "@codex-switcher/core";
import type { AccountDto, QuotaWindowDto } from "@codex-switcher/shared-ipc";

import { isFiveHourQuotaWindow } from "../quota/quota-format.js";

export const OVERVIEW_ACCOUNT_SORT_COLUMNS = ["name", "status", "quota", "reset", "added"] as const;

export type OverviewAccountSortColumn = (typeof OVERVIEW_ACCOUNT_SORT_COLUMNS)[number];
export type OverviewAccountSortDirection = "asc" | "desc";
export type OverviewAccountSort = `${OverviewAccountSortColumn}-${OverviewAccountSortDirection}`;

export const DEFAULT_OVERVIEW_ACCOUNT_SORT: OverviewAccountSort = "added-desc";

const DEFAULT_DIRECTIONS: Record<OverviewAccountSortColumn, OverviewAccountSortDirection> = {
  added: "desc",
  name: "asc",
  quota: "desc",
  reset: "asc",
  status: "asc",
};

const STATUS_ORDER: Record<AccountDto["status"], number> = {
  ready: 0,
  refreshing: 1,
  unknown: 2,
  cooldown: 3,
  "quota-exhausted": 4,
  "reauth-required": 5,
  disabled: 6,
  error: 7,
};

export function isOverviewAccountSort(value: string | null): value is OverviewAccountSort {
  if (value === null) return false;
  const separator = value.lastIndexOf("-");
  const column = value.slice(0, separator);
  const direction = value.slice(separator + 1);
  return (
    OVERVIEW_ACCOUNT_SORT_COLUMNS.some((candidate) => candidate === column) &&
    (direction === "asc" || direction === "desc")
  );
}

export function overviewAccountSortColumn(sort: OverviewAccountSort): OverviewAccountSortColumn {
  return sort.slice(0, sort.lastIndexOf("-")) as OverviewAccountSortColumn;
}

export function overviewAccountSortDirection(
  sort: OverviewAccountSort,
): OverviewAccountSortDirection {
  return sort.endsWith("-asc") ? "asc" : "desc";
}

export function nextOverviewAccountSort(
  current: OverviewAccountSort,
  column: OverviewAccountSortColumn,
): OverviewAccountSort {
  const direction =
    overviewAccountSortColumn(current) === column
      ? overviewAccountSortDirection(current) === "asc"
        ? "desc"
        : "asc"
      : DEFAULT_DIRECTIONS[column];
  return `${column}-${direction}`;
}

function timestamp(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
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

function resetTimestamp(account: AccountDto): number | null {
  const windows = account.quota?.windows ?? [];
  const window = windows.find(isFiveHourQuotaWindow) ?? primaryQuotaWindow(windows);
  return timestamp(window?.resetsAt ?? null);
}

function compareKnownNumbers(
  left: number | null,
  right: number | null,
  direction: OverviewAccountSortDirection,
): number {
  if (left === null) return right === null ? 0 : 1;
  if (right === null) return -1;
  return direction === "asc" ? left - right : right - left;
}

function compareByNewest(left: AccountDto, right: AccountDto): number {
  return (
    compareKnownNumbers(timestamp(left.createdAt), timestamp(right.createdAt), "desc") ||
    left.id.localeCompare(right.id)
  );
}

export function sortOverviewAccounts(
  accounts: readonly AccountDto[],
  sort: OverviewAccountSort,
  locale: string,
): readonly AccountDto[] {
  const column = overviewAccountSortColumn(sort);
  const direction = overviewAccountSortDirection(sort);
  return [...accounts].sort((left, right) => {
    let comparison = 0;
    if (column === "added") {
      comparison = compareKnownNumbers(
        timestamp(left.createdAt),
        timestamp(right.createdAt),
        direction,
      );
    } else if (column === "quota") {
      comparison = compareKnownNumbers(
        effectiveQuotaRemainingPercent(left.quota?.windows),
        effectiveQuotaRemainingPercent(right.quota?.windows),
        direction,
      );
    } else if (column === "reset") {
      comparison = compareKnownNumbers(resetTimestamp(left), resetTimestamp(right), direction);
    } else if (column === "status") {
      comparison =
        direction === "asc"
          ? STATUS_ORDER[left.status] - STATUS_ORDER[right.status]
          : STATUS_ORDER[right.status] - STATUS_ORDER[left.status];
    } else {
      const leftName = left.displayName ?? left.email;
      const rightName = right.displayName ?? right.email;
      comparison = leftName.localeCompare(rightName, locale, { sensitivity: "base" });
      if (direction === "desc") comparison *= -1;
    }
    return comparison || compareByNewest(left, right);
  });
}
