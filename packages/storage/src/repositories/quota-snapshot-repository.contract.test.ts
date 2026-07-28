import { afterEach, describe, expect, it } from "vitest";

import { accountId, type AccountQuotaSnapshot, type QuotaWindow } from "@codex-switcher/core";

import {
  getConnection,
  openMetadataDatabase,
  type MetadataDatabase,
} from "../database/metadata-database.js";
import { SqliteQuotaSnapshotRepository } from "./sqlite-quota-snapshot-repository.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000051");
const databases = new Set<MetadataDatabase>();

async function open(): Promise<MetadataDatabase> {
  const database = await openMetadataDatabase(":memory:", {
    now: () => "2026-07-22T00:00:00.000Z",
  });
  databases.add(database);
  getConnection(database)
    .prepare(
      `INSERT INTO accounts
       (id, email, normalized_email, status, enabled, manually_pinned, created_at, updated_at, revision)
       VALUES (?, ?, ?, 'unknown', 1, 0, ?, ?, 0)`,
    )
    .run(
      ACCOUNT_ID,
      "quota@example.com",
      "quota@example.com",
      "2026-07-22T00:00:00.000Z",
      "2026-07-22T00:00:00.000Z",
    );
  return database;
}

function window(kind: QuotaWindow["kind"], resetsAt: string): QuotaWindow {
  return {
    kind,
    usedPercent: kind === "short" ? 20 : 40,
    remainingPercent: kind === "short" ? 80 : 60,
    resetsAt,
    observedAt: "2026-07-22T00:00:00.000Z",
    source: "response-headers",
    confidence: "exact",
  };
}

function snapshot(modelFamily = "codex"): AccountQuotaSnapshot {
  return {
    accountId: ACCOUNT_ID,
    modelFamily,
    windows: [
      window("short", "2026-07-22T05:00:00.000Z"),
      window("weekly", "2026-07-29T00:00:00.000Z"),
    ],
    resetCredits: {
      availableCount: 1,
      credits: [
        {
          id: "RateLimitResetCredit_fixture",
          resetType: "codex-rate-limits",
          status: "available",
          grantedAt: "2026-07-21T00:00:00.000Z",
          expiresAt: "2026-08-20T00:00:00.000Z",
        },
      ],
    },
    capturedAt: "2026-07-22T00:00:00.000Z",
    staleAfter: "2026-07-22T00:10:00.000Z",
  };
}

afterEach(() => {
  for (const database of databases) database.close();
  databases.clear();
});

describe("SqliteQuotaSnapshotRepository", () => {
  it("round-trips independent quota windows and selects the latest family snapshot", async () => {
    const database = await open();
    const repository = new SqliteQuotaSnapshotRepository(database);
    await repository.save(snapshot("codex"));
    await repository.save({
      ...snapshot("other"),
      capturedAt: "2026-07-22T00:01:00.000Z",
      staleAfter: "2026-07-22T00:11:00.000Z",
    });

    await expect(repository.latestForAccount(ACCOUNT_ID, "codex")).resolves.toEqual(
      snapshot("codex"),
    );
    await expect(repository.latestForAccount(ACCOUNT_ID, "other")).resolves.toMatchObject({
      modelFamily: "other",
      windows: [{ kind: "short" }, { kind: "weekly" }],
      resetCredits: { availableCount: 1 },
    });
    await expect(repository.latestForAccount(ACCOUNT_ID, "missing")).resolves.toBeNull();
  });

  it("rejects invalid snapshot metadata before writing", async () => {
    const database = await open();
    const repository = new SqliteQuotaSnapshotRepository(database);
    await expect(
      repository.save({ ...snapshot(), staleAfter: "2026-07-21T23:00:00.000Z" }),
    ).rejects.toThrow("Quota snapshot metadata is invalid");
    await expect(repository.latestForAccount(ACCOUNT_ID)).resolves.toBeNull();
  });

  it("persists only normalized quota fields even when an unsafe runtime object is supplied", async () => {
    const database = await open();
    const repository = new SqliteQuotaSnapshotRepository(database);
    const unsafeWindow = {
      ...window("short", "2026-07-22T05:00:00.000Z"),
      accessToken: "must-not-be-persisted",
      rawHeaders: { authorization: "must-not-be-persisted" },
    };
    await repository.save({ ...snapshot(), windows: [unsafeWindow] });
    const row = getConnection(database)
      .prepare("SELECT windows_json FROM quota_snapshots LIMIT 1")
      .get();
    expect(row?.["windows_json"]).not.toContain("must-not-be-persisted");
    await expect(repository.latestForAccount(ACCOUNT_ID)).resolves.toMatchObject({
      windows: [{ kind: "short" }],
    });
  });

  it("fails closed when stored window JSON is malformed", async () => {
    const database = await open();
    const connection = getConnection(database);
    connection
      .prepare(
        `INSERT INTO quota_snapshots (account_id, windows_json, captured_at, stale_after)
         VALUES (?, ?, ?, ?)`,
      )
      .run(ACCOUNT_ID, "{bad-json", "2026-07-22T00:00:00.000Z", "2026-07-22T00:10:00.000Z");
    const repository = new SqliteQuotaSnapshotRepository(database);
    await expect(repository.latestForAccount(ACCOUNT_ID)).rejects.toThrow(
      "Quota windows JSON is invalid",
    );
  });

  it("retains only a compact recent history for each account and model family", async () => {
    const database = await open();
    const repository = new SqliteQuotaSnapshotRepository(database);

    for (let index = 0; index < 12; index += 1) {
      await repository.save({
        ...snapshot("codex"),
        capturedAt: `2026-07-22T00:${index.toString().padStart(2, "0")}:00.000Z`,
        staleAfter: `2026-07-22T01:${index.toString().padStart(2, "0")}:00.000Z`,
      });
    }
    await repository.save(snapshot("other"));

    const rows = getConnection(database)
      .prepare(
        `SELECT model_family, captured_at
           FROM quota_snapshots
          ORDER BY model_family, captured_at`,
      )
      .all();
    const codexRows = rows.filter((row) => row["model_family"] === "codex");
    const otherRows = rows.filter((row) => row["model_family"] === "other");

    expect(codexRows).toHaveLength(
      SqliteQuotaSnapshotRepository.retainedSnapshotsPerAccountAndModel,
    );
    expect(codexRows.at(0)?.["captured_at"]).toBe("2026-07-22T00:04:00.000Z");
    expect(codexRows.at(-1)?.["captured_at"]).toBe("2026-07-22T00:11:00.000Z");
    expect(otherRows).toHaveLength(1);
  });
});
