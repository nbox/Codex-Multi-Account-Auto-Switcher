import { link, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  cleanStaleCatalog,
  measureCodexProfile,
  staleCatalogSelection,
} from "./profile-disk-usage.js";

describe("Codex profile usage", () => {
  it("counts independent categories and only deletes approved unchanged catalog entries", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "switcher-profile-usage-"));
    try {
      const catalog = path.join(root, "cache", "remote_plugin_catalog");
      await mkdir(catalog, { recursive: true });
      await mkdir(path.join(root, "sessions"));
      const history = path.join(root, "sessions", "chat.jsonl.zst");
      await writeFile(history, Buffer.alloc(8_192, 1));
      await writeFile(path.join(root, "thread_history.sqlite-wal"), Buffer.alloc(4_096, 1));
      const cleanable = path.join(catalog, "1234567890abcdef.json");
      const changed = path.join(catalog, "2345678901abcdef.json");
      const newEntry = path.join(catalog, "3456789012abcdef.json");
      const now = Date.now();
      const old = new Date(now - 8 * 24 * 60 * 60_000);
      for (const file of [cleanable, changed]) {
        await writeFile(file, "{}");
        await utimes(file, old, old);
      }
      await link(history, path.join(catalog, "4567890123abcdef.json"));
      if (process.platform !== "win32") {
        await symlink(history, path.join(catalog, "5678901234abcdef.json"));
      }
      const usage = await measureCodexProfile(root);
      expect(usage.historyBytes + usage.cacheBytes).toBeGreaterThanOrEqual(8_192);
      expect(usage.databaseBytes).toBeGreaterThanOrEqual(4_096);
      expect(usage.totalBytes).toBe(
        usage.historyBytes +
          usage.databaseBytes +
          usage.cacheBytes +
          usage.worktreeBytes +
          usage.otherBytes,
      );
      const approved = await staleCatalogSelection(root, now);
      expect(approved.map((entry) => entry.name).sort()).toEqual([
        path.basename(cleanable),
        path.basename(changed),
      ]);
      await writeFile(changed, '{"updated":true}');
      await writeFile(newEntry, "{}");
      await utimes(newEntry, old, old);
      const result = await cleanStaleCatalog(root, approved, now);
      expect(result.cacheDeletedBytes).toBeGreaterThan(0);
      expect(result.cacheFailedCount).toBe(1);
      await expect(readFile(cleanable)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(changed, "utf8")).resolves.toBe('{"updated":true}');
      await expect(readFile(newEntry, "utf8")).resolves.toBe("{}");
      await expect(readFile(history)).resolves.toHaveLength(8_192);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
