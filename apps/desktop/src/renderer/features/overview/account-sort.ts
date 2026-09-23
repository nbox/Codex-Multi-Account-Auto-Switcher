import { effectiveQuotaRemainingPercent } from "@codex-switcher/core";
import type { AccountDto, QuotaWindowDto } from "@codex-switcher/shared-ipc";

import { isFiveHourQuotaWindow } from "../quota/quota-format.js";

export const OVERVIEW_ACCOUNT_SORT_COLUMNS = [
  "name",
  "subscription",
  "quota",
  "reset",
  "added",
] as const;

export type OverviewAccountSortColumn = (typeof OVERVIEW_ACCOUNT_SORT_COLUMNS)[number];
export type OverviewAccountSortDirection = "asc" | "desc";
export type OverviewAccountSort = `${OverviewAccountSortColumn}-${OverviewAccountSortDirection}`;

export const DEFAULT_OVERVIEW_ACCOUNT_SORT: OverviewAccountSort = "added-desc";

const DEFAULT_DIRECTIONS: Record<OverviewAccountSortColumn, OverviewAccountSortDirection> = {
  added: "desc",
  name: "asc",
  quota: "desc",
  reset: "asc",
  subscription: "asc",
};

// Reset countdowns are displayed in whole minutes. Ignore hidden second-level
// jitter so background quota refreshes do not reshuffle visually equal rows.
const RESET_SORT_PRECISION_MS = 60_000;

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

function resetSortTimestamp(value: string | null): number | null {
  const parsed = timestamp(value);
  return parsed === null
    ? null
    : Math.floor(parsed / RESET_SORT_PRECISION_MS) * RESET_SORT_PRECISION_MS;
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

  // An account constrained by an exhausted window cannot become usable until
  // every exhausted constraint has reset. Prefer that effective availability
  // time over a shorter rolling window that may still show full capacity.
  const exhaustedWindows = windows.filter((window) => window.state === "exhausted");
  if (exhaustedWindows.length > 0) {
    let availableAt: number | null = null;
    for (const window of exhaustedWindows) {
      const resetAt = resetSortTimestamp(window.resetsAt);
      if (resetAt === null) return null;
      availableAt = availableAt === null ? resetAt : Math.max(availableAt, resetAt);
    }
    return availableAt;
  }

  const window = windows.find(isFiveHourQuotaWindow) ?? primaryQuotaWindow(windows);
  return resetSortTimestamp(window?.resetsAt ?? null);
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
    } else if (column === "subscription") {
      comparison = compareKnownNumbers(
        timestamp(left.subscriptionActiveUntil ?? null),
        timestamp(right.subscriptionActiveUntil ?? null),
        direction,
      );
    } else {
      const leftName = left.displayName ?? left.email;
      const rightName = right.displayName ?? right.email;
      comparison = leftName.localeCompare(rightName, locale, { sensitivity: "base" });
      if (direction === "desc") comparison *= -1;
    }
    return comparison || compareByNewest(left, right);
  });
}
