import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getConnection, openMetadataDatabase, type MetadataDatabase } from "./metadata-database.js";

describe("file metadata database", () => {
  let root = "";
  const databases = new Set<MetadataDatabase>();

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-database-"));
  });

  afterEach(async () => {
    for (const database of databases) database.close();
    databases.clear();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("creates a private database and preserves committed metadata across reopen", async () => {
    const databasePath = path.join(root, "data", "metadata.sqlite3");
    const database = await openMetadataDatabase(databasePath, {
      now: () => "2026-07-21T00:00:00.000Z",
    });
    databases.add(database);
    getConnection(database)
      .prepare(
        `INSERT INTO accounts
          (id, email, normalized_email, status, enabled, manually_pinned, created_at, updated_at)
         VALUES (?, ?, ?, 'unknown', 1, 0, ?, ?)`,
      )
      .run(
        "018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e31",
        "alice@example.com",
        "alice@example.com",
        "2026-07-21T00:00:00.000Z",
        "2026-07-21T00:00:00.000Z",
      );
    database.close();

    const reopened = await openMetadataDatabase(databasePath);
    databases.add(reopened);
    expect(getConnection(reopened).prepare("SELECT COUNT(*) AS count FROM accounts").get()).toEqual(
      { count: 1 },
    );

    if (process.platform !== "win32") {
      expect((await lstat(path.dirname(databasePath))).mode & 0o777).toBe(0o700);
      expect((await lstat(databasePath)).mode & 0o777).toBe(0o600);
    }
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symbolic-link database without modifying its target",
    async () => {
      const victim = path.join(root, "victim");
      const databasePath = path.join(root, "metadata.sqlite3");
      await writeFile(victim, "do-not-touch", { mode: 0o600 });
      await symlink(victim, databasePath);

      await expect(openMetadataDatabase(databasePath)).rejects.toThrow("regular file");
      await expect(readFile(victim, "utf8")).resolves.toBe("do-not-touch");
    },
  );

  it("rejects a relative database path", async () => {
    await expect(openMetadataDatabase("metadata.sqlite3")).rejects.toThrow("absolute path");
  });
});
