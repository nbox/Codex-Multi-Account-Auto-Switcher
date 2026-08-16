import { effectiveQuotaRemainingPercent } from "@codex-switcher/core";
import type { AccountDto } from "@codex-switcher/shared-ipc";

export const OVERVIEW_ACCOUNT_SORT_VALUES = [
  "added-desc",
  "added-asc",
  "quota-desc",
  "name-asc",
] as const;

export type OverviewAccountSort = (typeof OVERVIEW_ACCOUNT_SORT_VALUES)[number];

export const DEFAULT_OVERVIEW_ACCOUNT_SORT: OverviewAccountSort = "added-desc";

export function isOverviewAccountSort(value: string | null): value is OverviewAccountSort {
  return OVERVIEW_ACCOUNT_SORT_VALUES.some((candidate) => candidate === value);
}

function timestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareByNewest(left: AccountDto, right: AccountDto): number {
  return timestamp(right.createdAt) - timestamp(left.createdAt) || left.id.localeCompare(right.id);
}

export function sortOverviewAccounts(
  accounts: readonly AccountDto[],
  sort: OverviewAccountSort,
  locale: string,
): readonly AccountDto[] {
  return [...accounts].sort((left, right) => {
    if (sort === "added-asc") {
      return (
        timestamp(left.createdAt) - timestamp(right.createdAt) || left.id.localeCompare(right.id)
      );
    }
    if (sort === "quota-desc") {
      const leftRemaining = effectiveQuotaRemainingPercent(left.quota?.windows) ?? -1;
      const rightRemaining = effectiveQuotaRemainingPercent(right.quota?.windows) ?? -1;
      return rightRemaining - leftRemaining || compareByNewest(left, right);
    }
    if (sort === "name-asc") {
      const leftName = left.displayName ?? left.email;
      const rightName = right.displayName ?? right.email;
      return (
        leftName.localeCompare(rightName, locale, { sensitivity: "base" }) ||
        compareByNewest(left, right)
      );
    }
    return compareByNewest(left, right);
  });
}
