import { describe, expect, it } from "vitest";

import type { AccountDto } from "@codex-switcher/shared-ipc";

import { sortOverviewAccounts } from "./account-sort.js";

function account(
  id: string,
  displayName: string,
  createdAt: string,
  remainingPercent?: number,
): AccountDto {
  return {
    createdAt,
    displayName,
    email: `${displayName.toLowerCase()}@example.com`,
    enabled: true,
    id,
    ...(remainingPercent === undefined
      ? {}
      : {
          quota: {
            assessment: "fresh" as const,
            availability: "available" as const,
            capturedAt: createdAt,
            resetCredits: null,
            staleAfter: "2026-09-01T00:00:00.000Z",
            windows: [
              {
                absolute: null,
                confidence: "exact" as const,
                durationSeconds: 604_800,
                kind: "weekly" as const,
                observedAt: createdAt,
                remainingPercent,
                resetsAt: "2026-09-01T00:00:00.000Z",
                source: "upstream" as const,
                state: "available" as const,
                usedPercent: 100 - remainingPercent,
              },
            ],
          },
        }),
    status: "ready",
    updatedAt: createdAt,
  };
}

const OLDER = account(
  "11111111-1111-4111-8111-111111111111",
  "Zulu",
  "2026-08-01T00:00:00.000Z",
  80,
);
const NEWER = account(
  "22222222-2222-4222-8222-222222222222",
  "Alpha",
  "2026-08-02T00:00:00.000Z",
  20,
);
const UNKNOWN = account("33333333-3333-4333-8333-333333333333", "Beta", "2026-08-03T00:00:00.000Z");

describe("sortOverviewAccounts", () => {
  it("sorts by creation time in both directions", () => {
    expect(
      sortOverviewAccounts([OLDER, NEWER, UNKNOWN], "added-desc", "en").map(({ id }) => id),
    ).toEqual([UNKNOWN.id, NEWER.id, OLDER.id]);
    expect(
      sortOverviewAccounts([OLDER, NEWER, UNKNOWN], "added-asc", "en").map(({ id }) => id),
    ).toEqual([OLDER.id, NEWER.id, UNKNOWN.id]);
  });

  it("keeps unknown quota after known capacity and supports localized names", () => {
    expect(
      sortOverviewAccounts([NEWER, UNKNOWN, OLDER], "quota-desc", "en").map(({ id }) => id),
    ).toEqual([OLDER.id, NEWER.id, UNKNOWN.id]);
    expect(
      sortOverviewAccounts([OLDER, UNKNOWN, NEWER], "name-asc", "en").map(({ id }) => id),
    ).toEqual([NEWER.id, UNKNOWN.id, OLDER.id]);
  });
});
