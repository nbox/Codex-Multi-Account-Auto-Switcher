import { accountId, type AutomaticRoutingPolicy } from "@codex-switcher/core";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { getConnection, openMetadataDatabase, type MetadataDatabase } from "./metadata-database.js";
import { SqliteAccountRepository } from "../repositories/sqlite-account-repository.js";
import { SqliteAutomaticRoutingPolicyRepository } from "../repositories/sqlite-automatic-routing-policy-repository.js";

const NOW = "2026-10-23T00:00:00.000Z";
const databases = new Set<MetadataDatabase>();
const directories: string[] = [];
const IDS = Array.from({ length: 96 }, (_, index) =>
  accountId(`00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`),
);
const POLICY: AutomaticRoutingPolicy = {
  strategy: "quota-aware",
  activeAccountId: IDS[0]!,
  roundRobinCursorAccountId: IDS[95]!,
  accountPoolMode: "custom",
  customAccountIds: IDS.slice(0, 80),
  requireModelCompatibility: true,
  retryTransientErrors: true,
  retryCapacityErrors: true,
  maxRetryAttempts: 5_000,
  maxRetryAttemptsPerAccount: 10,
  recoveryTimeoutMs: 28_800_000,
  retryIntervalMs: 15_000,
  updatedAt: NOW,
};

async function open(file: string, targetVersion?: number): Promise<MetadataDatabase> {
  const database = await openMetadataDatabase(file, {
    now: () => NOW,
    ...(targetVersion === undefined ? {} : { targetVersion }),
  });
  databases.add(database);
  return database;
}

function close(database: MetadataDatabase): void {
  database.close();
  databases.delete(database);
}

async function seed(database: MetadataDatabase): Promise<void> {
  const repository = new SqliteAccountRepository(database);
  for (const [index, id] of IDS.entries()) {
    const email = `rollback-${index}@example.com`;
    const enabled = index === 0 || index % 11 !== 0;
    await repository.create({
      id,
      email,
      normalizedEmail: email,
      displayName: `Synthetic account ${index}`,
      status: enabled ? "ready" : "disabled",
      enabled,
      manuallyPinned: index === 0,
      routingPriority: index % 2 === 0 ? 2 : 5,
      plan: index % 2 === 0 ? "free" : "plus",
      createdAt: NOW,
      updatedAt: NOW,
    });
  }
  await new SqliteAutomaticRoutingPolicyRepository(database).save(POLICY);
}

async function snapshot(database: MetadataDatabase) {
  return {
    accounts: await new SqliteAccountRepository(database).list(),
    policy: await new SqliteAutomaticRoutingPolicyRepository(database).get(),
  };
}

afterEach(async () => {
  for (const database of databases) database.close();
  databases.clear();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("historical rollback data compatibility", () => {
  it("upgrades a closed schema17 copy without changing 96 account records or routing settings", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "rollback-schema17-"));
    directories.push(directory);
    const originalPath = path.join(directory, "original.sqlite");
    const copyPath = path.join(directory, "copy.sqlite");
    const original = await open(originalPath, 17);
    await seed(original);
    const before = await snapshot(original);
    close(original);
    await copyFile(originalPath, copyPath);

    const candidate = await open(copyPath);
    expect(candidate.schemaVersion).toBe(20);
    expect(await snapshot(candidate)).toEqual(before);
    expect(before.accounts).toHaveLength(96);
    expect(
      getConnection(candidate)
        .prepare("SELECT COUNT(*) AS count FROM continuation_deny_fences")
        .get(),
    ).toMatchObject({ count: 0 });
    const unchangedSource = await open(originalPath, 17);
    expect(unchangedSource.schemaVersion).toBe(17);
    expect(await snapshot(unchangedSource)).toEqual(before);
  });

  it("reopens a closed schema18 copy and preserves nonempty fences, accounts, settings and migration history", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "rollback-schema18-"));
    directories.push(directory);
    const originalPath = path.join(directory, "original.sqlite");
    const copyPath = path.join(directory, "copy.sqlite");
    const original = await open(originalPath, 18);
    await seed(original);
    const connection = getConnection(original);
    const fence = {
      scope_hash: "a".repeat(64),
      runtime_epoch: "00000000-0000-4000-8000-000000000001",
      created_at_ms: 1_792_713_600_000,
    };
    connection
      .prepare("INSERT INTO continuation_deny_fences VALUES (?, ?, ?)")
      .run(fence.scope_hash, fence.runtime_epoch, fence.created_at_ms);
    const history = connection.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    const before = await snapshot(original);
    close(original);
    await copyFile(originalPath, copyPath);

    const candidate = await open(copyPath, 18);
    expect(candidate.schemaVersion).toBe(18);
    expect(await snapshot(candidate)).toEqual(before);
    expect(
      getConnection(candidate).prepare("SELECT * FROM continuation_deny_fences").all(),
    ).toEqual([fence]);
    expect(
      getConnection(candidate).prepare("SELECT * FROM schema_migrations ORDER BY version").all(),
    ).toEqual(history);
    let downgradeError: unknown;
    try {
      candidate.migrateTo(17);
    } catch (error) {
      downgradeError = error;
    }
    expect(downgradeError).toMatchObject({
      code: "MIGRATION_FAILED",
      cause: { message: "Cannot downgrade while continuation deny fences exist" },
    });
    expect(candidate.schemaVersion).toBe(18);
    expect(
      getConnection(candidate).prepare("SELECT * FROM continuation_deny_fences").all(),
    ).toEqual([fence]);
    expect(await snapshot(candidate)).toEqual(before);
  });
});
