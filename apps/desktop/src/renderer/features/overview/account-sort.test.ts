import { describe, expect, it } from "vitest";

import type { AccountDto } from "@codex-switcher/shared-ipc";

import {
  nextOverviewAccountSort,
  overviewAccountSortColumn,
  overviewAccountSortDirection,
  sortOverviewAccounts,
} from "./account-sort.js";

type QuotaWindowFixture = NonNullable<AccountDto["quota"]>["windows"][number];

function quotaWindow(
  kind: QuotaWindowFixture["kind"],
  remainingPercent: number,
  resetsAt: string | null,
  durationSeconds: number,
): QuotaWindowFixture {
  return {
    absolute: null,
    confidence: "exact",
    durationSeconds,
    kind,
    limitId: null,
    limitName: null,
    observedAt: "2026-08-01T00:00:00.000Z",
    remainingPercent,
    resetsAt,
    source: "upstream",
    state: remainingPercent === 0 ? "exhausted" : "available",
    usedPercent: 100 - remainingPercent,
  };
}

function withQuotaWindows(source: AccountDto, windows: QuotaWindowFixture[]): AccountDto {
  const quota = source.quota;
  if (quota === undefined) throw new Error("Reset sorting fixture must have quota data");
  return { ...source, quota: { ...quota, windows } };
}

function account(
  id: string,
  displayName: string,
  createdAt: string,
  remainingPercent?: number,
  resetsAt = "2026-09-01T00:00:00.000Z",
  subscriptionActiveUntil?: string,
): AccountDto {
  const availability = remainingPercent === 0 ? ("exhausted" as const) : ("available" as const);
  return {
    createdAt,
    displayName,
    email: `${displayName.toLowerCase()}@example.com`,
    enabled: true,
    id,
    ...(subscriptionActiveUntil === undefined ? {} : { subscriptionActiveUntil }),
    ...(remainingPercent === undefined
      ? {}
      : {
          quota: {
            assessment: "fresh" as const,
            availability,
            capturedAt: createdAt,
            resetCredits: null,
            staleAfter: "2026-09-01T00:00:00.000Z",
            windows: [
              {
                ...quotaWindow("weekly", remainingPercent, resetsAt, 604_800),
                observedAt: createdAt,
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
  it("selects a column default direction and toggles it on repeated clicks", () => {
    expect(nextOverviewAccountSort("added-desc", "name")).toBe("name-asc");
    expect(nextOverviewAccountSort("name-asc", "name")).toBe("name-desc");
    expect(nextOverviewAccountSort("name-desc", "quota")).toBe("quota-desc");
    expect(overviewAccountSortColumn("reset-asc")).toBe("reset");
    expect(overviewAccountSortDirection("reset-asc")).toBe("asc");
  });

  it("sorts by creation time in both directions", () => {
    expect(
      sortOverviewAccounts([OLDER, NEWER, UNKNOWN], "added-desc", "en").map(({ id }) => id),
    ).toEqual([UNKNOWN.id, NEWER.id, OLDER.id]);
    expect(
      sortOverviewAccounts([OLDER, NEWER, UNKNOWN], "added-asc", "en").map(({ id }) => id),
    ).toEqual([OLDER.id, NEWER.id, UNKNOWN.id]);
  });

  it("keeps unknown quota after known capacity and sorts names in both directions", () => {
    expect(
      sortOverviewAccounts([NEWER, UNKNOWN, OLDER], "quota-desc", "en").map(({ id }) => id),
    ).toEqual([OLDER.id, NEWER.id, UNKNOWN.id]);
    expect(
      sortOverviewAccounts([OLDER, UNKNOWN, NEWER], "name-asc", "en").map(({ id }) => id),
    ).toEqual([NEWER.id, UNKNOWN.id, OLDER.id]);
    expect(
      sortOverviewAccounts([OLDER, UNKNOWN, NEWER], "name-desc", "en").map(({ id }) => id),
    ).toEqual([OLDER.id, UNKNOWN.id, NEWER.id]);
  });

  it("sorts subscription end and the primary quota reset in both directions", () => {
    const readyLater = account(
      "44444444-4444-4444-8444-444444444444",
      "Later",
      "2026-08-04T00:00:00.000Z",
      50,
      "2026-09-03T00:00:00.000Z",
      "2026-10-03T00:00:00.000Z",
    );
    const coolingSooner: AccountDto = {
      ...account(
        "55555555-5555-4555-8555-555555555555",
        "Sooner",
        "2026-08-05T00:00:00.000Z",
        40,
        "2026-09-02T00:00:00.000Z",
        "2026-10-02T00:00:00.000Z",
      ),
      status: "cooldown",
    };
    expect(
      sortOverviewAccounts([readyLater, UNKNOWN, coolingSooner], "subscription-asc", "en").map(
        ({ id }) => id,
      ),
    ).toEqual([coolingSooner.id, readyLater.id, UNKNOWN.id]);
    expect(
      sortOverviewAccounts([coolingSooner, UNKNOWN, readyLater], "subscription-desc", "en").map(
        ({ id }) => id,
      ),
    ).toEqual([readyLater.id, coolingSooner.id, UNKNOWN.id]);
    expect(
      sortOverviewAccounts([readyLater, coolingSooner, UNKNOWN], "reset-asc", "en").map(
        ({ id }) => id,
      ),
    ).toEqual([coolingSooner.id, readyLater.id, UNKNOWN.id]);
    expect(
      sortOverviewAccounts([readyLater, coolingSooner, UNKNOWN], "reset-desc", "en").map(
        ({ id }) => id,
      ),
    ).toEqual([readyLater.id, coolingSooner.id, UNKNOWN.id]);
  });

  it("sorts reset dates by the visible five-hour reset when that window exists", () => {
    const firstShortReset = account(
      "66666666-6666-4666-8666-666666666666",
      "First short reset",
      "2026-08-06T00:00:00.000Z",
      20,
      "2026-09-03T00:00:00.000Z",
    );
    const secondShortReset = account(
      "77777777-7777-4777-8777-777777777777",
      "Second short reset",
      "2026-08-07T00:00:00.000Z",
      20,
      "2026-09-02T00:00:00.000Z",
    );
    const withWindows = (source: AccountDto, shortReset: string): AccountDto =>
      withQuotaWindows(source, [
        quotaWindow("weekly", 20, "2026-09-03T00:00:00.000Z", 604_800),
        quotaWindow("short", 80, shortReset, 18_000),
      ]);

    expect(
      sortOverviewAccounts(
        [
          withWindows(firstShortReset, "2026-08-30T00:00:00.000Z"),
          withWindows(secondShortReset, "2026-09-01T00:00:00.000Z"),
        ],
        "reset-asc",
        "en",
      ).map(({ id }) => id),
    ).toEqual([firstShortReset.id, secondShortReset.id]);
  });

  it("sorts a weekly-exhausted account by its weekly reset instead of the full five-hour window", () => {
    const weeklySooner = withQuotaWindows(
      account(
        "88888888-8888-4888-8888-888888888888",
        "Weekly sooner",
        "2026-08-08T00:00:00.000Z",
        0,
      ),
      [
        quotaWindow("short", 100, "2026-09-01T00:00:00.000Z", 18_000),
        quotaWindow("weekly", 0, "2026-09-02T00:00:00.000Z", 604_800),
      ],
    );
    const weeklyLater = withQuotaWindows(
      account(
        "99999999-9999-4999-8999-999999999999",
        "Weekly later",
        "2026-08-09T00:00:00.000Z",
        0,
      ),
      [
        quotaWindow("short", 100, "2026-08-31T00:00:00.000Z", 18_000),
        quotaWindow("weekly", 0, "2026-09-03T00:00:00.000Z", 604_800),
      ],
    );

    expect(
      sortOverviewAccounts([weeklyLater, weeklySooner], "reset-asc", "en").map(({ id }) => id),
    ).toEqual([weeklySooner.id, weeklyLater.id]);
    expect(
      sortOverviewAccounts([weeklySooner, weeklyLater], "reset-desc", "en").map(({ id }) => id),
    ).toEqual([weeklyLater.id, weeklySooner.id]);
  });

  it("uses the latest reset when more than one quota window is exhausted", () => {
    const availableSooner = withQuotaWindows(
      account(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "Available sooner",
        "2026-08-10T00:00:00.000Z",
        0,
      ),
      [
        quotaWindow("short", 0, "2026-09-01T00:00:00.000Z", 18_000),
        quotaWindow("weekly", 0, "2026-09-02T00:00:00.000Z", 604_800),
      ],
    );
    const availableLater = withQuotaWindows(
      account(
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        "Available later",
        "2026-08-11T00:00:00.000Z",
        0,
      ),
      [
        quotaWindow("short", 0, "2026-09-03T00:00:00.000Z", 18_000),
        quotaWindow("weekly", 0, "2026-09-01T00:00:00.000Z", 604_800),
      ],
    );

    expect(
      sortOverviewAccounts([availableLater, availableSooner], "reset-asc", "en").map(
        ({ id }) => id,
      ),
    ).toEqual([availableSooner.id, availableLater.id]);
  });

  it("keeps an unknown exhausted reset after known resets", () => {
    const known = account(
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      "Known reset",
      "2026-08-12T00:00:00.000Z",
      20,
      "2026-09-02T00:00:00.000Z",
    );
    const unknown = withQuotaWindows(
      account(
        "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        "Unknown reset",
        "2026-08-13T00:00:00.000Z",
        0,
      ),
      [quotaWindow("weekly", 0, null, 604_800)],
    );

    expect(sortOverviewAccounts([unknown, known], "reset-asc", "en").map(({ id }) => id)).toEqual([
      known.id,
      unknown.id,
    ]);
    expect(sortOverviewAccounts([unknown, known], "reset-desc", "en").map(({ id }) => id)).toEqual([
      known.id,
      unknown.id,
    ]);
  });

  it("ignores sub-minute reset jitter and uses the deterministic fallback", () => {
    const older = account(
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      "Older",
      "2026-08-14T00:00:00.000Z",
      20,
      "2026-09-02T00:00:05.000Z",
    );
    const newer = account(
      "ffffffff-ffff-4fff-8fff-ffffffffffff",
      "Newer",
      "2026-08-15T00:00:00.000Z",
      20,
      "2026-09-02T00:00:55.000Z",
    );

    expect(sortOverviewAccounts([older, newer], "reset-asc", "en").map(({ id }) => id)).toEqual([
      newer.id,
      older.id,
    ]);
  });
});
