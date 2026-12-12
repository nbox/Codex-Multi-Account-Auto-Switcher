import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConfigurationMutationLeaseManager } from "../binding/mutation-lease.js";
import {
  CodexSessionRetagError,
  CodexSessionRetagService,
  type CodexSessionProvider,
  type CodexSessionSqliteAdapter,
} from "./provider-retag.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((root) =>
        import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })),
      ),
  );
});

async function fixtureRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "codex-session-retag-"));
  roots.push(root);
  return path.join(root, ".codex");
}

function leaseManager(): Pick<ConfigurationMutationLeaseManager, "acquire"> {
  return {
    acquire: () =>
      Promise.resolve({
        metadata: {},
        assertOwned: () => Promise.resolve(),
        release: () => Promise.resolve(),
      } as never),
  };
}

class MemorySqliteAdapter implements CodexSessionSqliteAdapter {
  readonly providers = new Map<string, CodexSessionProvider[]>();
  countCalls = 0;
  failUpdate = false;
  integrity = true;

  public countProviderRows(databasePath: string, provider: CodexSessionProvider): Promise<number> {
    this.countCalls += 1;
    return Promise.resolve(
      (this.providers.get(databasePath) ?? []).filter((value) => value === provider).length,
    );
  }

  public updateProviderRows(
    databasePath: string,
    sourceProvider: CodexSessionProvider,
    targetProvider: CodexSessionProvider,
  ): Promise<number> {
    if (this.failUpdate) return Promise.reject(new Error("injected SQLite failure"));
    const providers = this.providers.get(databasePath) ?? [];
    let changes = 0;
    this.providers.set(
      databasePath,
      providers.map((provider) => {
        if (provider !== sourceProvider) return provider;
        changes += 1;
        return targetProvider;
      }),
    );
    return Promise.resolve(changes);
  }

  public integrityCheck(): Promise<boolean> {
    return Promise.resolve(this.integrity);
  }
}

async function writeSession(
  codexHome: string,
  records: readonly Record<string, unknown>[],
): Promise<string> {
  const sessionPath = path.join(codexHome, "sessions", "2026", "session.jsonl");
  await mkdir(path.dirname(sessionPath), { recursive: true });
  await writeFile(
    sessionPath,
    records.map((record) => `${JSON.stringify(record)}\n`).join(""),
    "utf8",
  );
  return sessionPath;
}

function service(
  codexHome: string,
  sqlite?: CodexSessionSqliteAdapter,
  identity: {
    readonly now?: () => Date;
    readonly randomId?: () => string;
    readonly statusCacheTtlMs?: number;
    readonly availableStorageBytes?: (target: string) => Promise<number>;
    readonly retryFileOperation?: <T>(operation: () => Promise<T>) => Promise<T>;
    readonly leaseManager?: Pick<ConfigurationMutationLeaseManager, "acquire">;
  } = {},
): CodexSessionRetagService {
  let generatedId = 111;
  return new CodexSessionRetagService({
    codexHome,
    platform: process.platform,
    leaseManager: identity.leaseManager ?? leaseManager(),
    ...(sqlite === undefined ? {} : { sqlite }),
    now: identity.now ?? (() => new Date("2026-07-24T06:00:00.000Z")),
    randomId:
      identity.randomId ??
      (() => `00000000-0000-4000-8000-${String(generatedId++).padStart(12, "0")}`),
    ...(identity.availableStorageBytes === undefined
      ? {}
      : { availableStorageBytes: identity.availableStorageBytes }),
    ...(identity.statusCacheTtlMs === undefined
      ? {}
      : { statusCacheTtlMs: identity.statusCacheTtlMs }),
    ...(identity.retryFileOperation === undefined
      ? {}
      : { retryFileOperation: identity.retryFileOperation }),
  });
}

describe("CodexSessionRetagService", () => {
  it("moves only the selected indexed chat, preserves unrelated history, and rejects unsafe paths", async () => {
    const root = path.dirname(await fixtureRoot());
    const canonicalHome = path.join(root, "actual", ".codex");
    const directory = path.join(canonicalHome, "sessions", "2026");
    await mkdir(directory, { recursive: true });
    const alias = path.join(root, "alias");
    if (process.platform !== "win32") await symlink(path.dirname(canonicalHome), alias, "dir");
    const codexHome = process.platform === "win32" ? canonicalHome : path.join(alias, ".codex");
    const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    const files = ids.map((id) => path.join(directory, `rollout-2026-01-01T00-00-00-${id}.jsonl`));
    const userRecord =
      '{"type":"response_item","payload":{"role":"user","content":"keep this exact line"}}\n';
    const originals = ids.map(
      (id) =>
        `{"type":"session_meta","payload":{"id":"${id}","model_provider":"openai"}}\n${userRecord}`,
    );
    await Promise.all(files.map((file, i) => writeFile(file, originals[i]!)));
    const sqlitePath = path.join(canonicalHome, "state_5.sqlite");
    const database = new DatabaseSync(sqlitePath);
    database.exec(
      "CREATE TABLE threads (id TEXT PRIMARY KEY, model_provider TEXT NOT NULL, rollout_path TEXT NOT NULL)",
    );
    for (let i = 0; i < ids.length; i++)
      database
        .prepare("INSERT INTO threads VALUES (?, 'openai', ?)")
        .run(ids[i]!, await realpath(files[i]!));
    database.close();
    let availableBytes = 0;
    const service = new CodexSessionRetagService({
      codexHome,
      leaseManager: leaseManager(),
      availableStorageBytes: () => Promise.resolve(availableBytes),
    });
    const threadId = ids[0]!;
    if (process.platform !== "win32") {
      const aliasedHome = path.join(root, "linked-codex-home");
      await symlink(canonicalHome, aliasedHome, "dir");
      await expect(
        new CodexSessionRetagService({
          codexHome: aliasedHome,
          leaseManager: leaseManager(),
        }).apply({ confirmed: true, codexClosed: true, threadId }),
      ).rejects.toMatchObject({ code: "invalid-path" });
    }
    const preview = await service.preview("openai", "codex-switcher", threadId);
    expect(preview).toMatchObject({ jsonlFilesScanned: 1, sqliteRowsMatched: 1 });
    await expect(
      service.apply({ confirmed: true, codexClosed: true, threadId }),
    ).rejects.toMatchObject({ causeCode: "insufficient-storage" });
    expect(await readFile(files[0]!, "utf8")).toBe(originals[0]);
    expect((await service.statusNonBlocking()).backupAvailable).toBe(false);
    availableBytes = Number.MAX_SAFE_INTEGER;

    const failingDatabase = new DatabaseSync(sqlitePath);
    try {
      failingDatabase.exec(`CREATE TRIGGER reject_provider_update
        BEFORE UPDATE OF model_provider ON threads
        BEGIN SELECT RAISE(ABORT, 'test write failure'); END`);
    } finally {
      failingDatabase.close();
    }
    await expect(
      service.apply({ confirmed: true, codexClosed: true, threadId }),
    ).rejects.toMatchObject({ stage: "write-sqlite" });
    expect(await Promise.all(files.map((file) => readFile(file, "utf8")))).toEqual(originals);
    expect(await service.statusNonBlocking()).toMatchObject({
      repairRequired: false,
      backupAvailable: false,
    });
    const restoredDatabase = new DatabaseSync(sqlitePath);
    try {
      restoredDatabase.exec("DROP TRIGGER reject_provider_update");
    } finally {
      restoredDatabase.close();
    }

    await expect(
      service.apply({ confirmed: true, codexClosed: true, threadId }),
    ).resolves.toMatchObject({
      changed: true,
      jsonlFilesUpdated: 1,
      sqliteRowsUpdated: 1,
      backupId: null,
    });
    expect(await readFile(files[0]!, "utf8")).toBe(
      originals[0]!.replace('"model_provider":"openai"', '"model_provider":"codex-switcher"'),
    );
    expect(await readFile(files[1]!, "utf8")).toBe(originals[1]);
    const verified = new DatabaseSync(sqlitePath);
    try {
      expect(
        verified.prepare("SELECT model_provider AS provider FROM threads ORDER BY id").all(),
      ).toEqual([{ provider: "codex-switcher" }, { provider: "openai" }]);
      verified.prepare("UPDATE threads SET rollout_path = ? WHERE id = ?").run(files[0]!, ids[1]!);
    } finally {
      verified.close();
    }
    await expect(
      service.apply({ confirmed: true, codexClosed: true, threadId: ids[1]! }),
    ).rejects.toMatchObject({ code: "invalid-path" });
    expect(await readFile(files[1]!, "utf8")).toBe(originals[1]);
  });

  it("previews JSONL and SQLite counts without creating a backup or journal", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [
      { type: "session_meta", payload: { id: "thread-1", model_provider: "openai" } },
      { type: "turn_context", payload: { model_provider: "openai" } },
    ]);
    const databasePath = path.join(codexHome, "state_5.sqlite");
    await writeFile(databasePath, "fixture");
    const sqlite = new MemorySqliteAdapter();
    sqlite.providers.set(databasePath, ["openai", "codex-switcher"]);

    const preview = await service(codexHome, sqlite).preview("openai", "codex-switcher");

    expect(preview).toMatchObject({
      jsonlFilesScanned: 1,
      jsonlFilesMatched: 1,
      jsonlRecordsMatched: 1,
      sqliteDatabasesScanned: 1,
      sqliteDatabasesMatched: 1,
      sqliteRowsMatched: 1,
      methods: ["jsonl", "sqlite"],
    });
    await expect(
      stat(path.join(codexHome, "backups", "codex-switcher", "provider-retag")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("routes mutating file operations through the bounded retry boundary", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [
      { type: "session_meta", payload: { id: "thread-1", model_provider: "openai" } },
    ]);
    let retryCalls = 0;
    const retryFileOperation = async <T>(operation: () => Promise<T>): Promise<T> => {
      retryCalls += 1;
      return operation();
    };

    await expect(
      service(codexHome, undefined, { retryFileOperation }).apply({
        confirmed: true,
        codexClosed: true,
      }),
    ).resolves.toMatchObject({ changed: true, jsonlFilesUpdated: 1 });
    expect(retryCalls).toBeGreaterThanOrEqual(4);
  });

  it("streams session files larger than the former whole-file memory bound", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = path.join(codexHome, "sessions", "2026", "large-session.jsonl");
    await mkdir(path.dirname(sessionPath), { recursive: true });
    const handle = await open(sessionPath, "w");
    const padding = Buffer.alloc(33 * 1024 * 1024, 0x78);
    try {
      await handle.write(Buffer.from('{"model_provider":"openai","padding":"'));
      await handle.write(padding);
      await handle.write(Buffer.from('"}\n{"padding":"'));
      await handle.write(padding);
      await handle.write(Buffer.from('"}\n'));
    } finally {
      await handle.close();
    }
    expect((await stat(sessionPath)).size).toBeGreaterThan(64 * 1024 * 1024);

    await expect(service(codexHome).preview("openai", "codex-switcher")).resolves.toMatchObject({
      jsonlFilesScanned: 1,
      jsonlFilesMatched: 1,
      jsonlRecordsMatched: 1,
    });
  });

  it("coalesces concurrent aggregate status scans", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [
      { type: "session_meta", payload: { model_provider: "openai" } },
    ]);
    const databasePath = path.join(codexHome, "state_5.sqlite");
    await writeFile(databasePath, "fixture");
    const sqlite = new MemorySqliteAdapter();
    sqlite.providers.set(databasePath, ["openai", "codex-switcher"]);
    const retag = service(codexHome, sqlite);

    const [first, second] = await Promise.all([retag.status(), retag.status()]);

    expect(first).toEqual(second);
    expect(sqlite.countCalls).toBe(2);
  });

  it("reuses an unchanged metadata fingerprint beyond the TTL and invalidates after mutation", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [
      { type: "session_meta", payload: { model_provider: "openai" } },
    ]);
    const databasePath = path.join(codexHome, "state_5.sqlite");
    await writeFile(databasePath, "fixture");
    const sqlite = new MemorySqliteAdapter();
    sqlite.providers.set(databasePath, ["openai", "codex-switcher"]);
    let currentTimeMs = Date.parse("2026-07-24T06:00:00.000Z");
    const retag = service(codexHome, sqlite, {
      now: () => new Date(currentTimeMs),
      statusCacheTtlMs: 30_000,
    });

    await retag.status();
    await retag.status();
    expect(sqlite.countCalls).toBe(2);

    currentTimeMs += 30_001;
    await retag.status();
    expect(sqlite.countCalls).toBe(2);

    await retag.apply({ confirmed: true, codexClosed: true });
    const mutationCount = sqlite.countCalls;
    await retag.status();
    expect(sqlite.countCalls).toBe(mutationCount + 2);
  });

  it("invalidates the inventory cache for changed, added and removed files", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { type: "session_meta", payload: { model_provider: "openai" } },
    ]);
    const databasePath = path.join(codexHome, "state_5.sqlite");
    await writeFile(databasePath, "fixture");
    const sqlite = new MemorySqliteAdapter();
    sqlite.providers.set(databasePath, ["openai"]);
    let currentTimeMs = Date.parse("2026-07-24T06:00:00.000Z");
    const retag = service(codexHome, sqlite, {
      now: () => new Date(currentTimeMs),
      statusCacheTtlMs: 1,
    });

    await retag.status();
    expect(sqlite.countCalls).toBe(2);
    currentTimeMs += 2;
    await writeFile(
      sessionPath,
      '{"type":"session_meta","payload":{"model_provider":"codex-switcher"}}\n',
    );
    await retag.status();
    expect(sqlite.countCalls).toBe(4);

    currentTimeMs += 2;
    const added = path.join(codexHome, "sessions", "2026", "added.jsonl");
    await writeFile(added, '{"model_provider":"openai"}\n');
    await retag.status();
    expect(sqlite.countCalls).toBe(6);

    currentTimeMs += 2;
    await unlink(added);
    await retag.status();
    expect(sqlite.countCalls).toBe(8);
  });

  it("applies and reverses provider tags with a private verified backup", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { type: "session_meta", payload: { id: "thread-1", model_provider: "openai" } },
      { model_provider: "codex-switcher", id: "thread-2" },
    ]);
    await writeFile(path.join(codexHome, "session_index.jsonl"), '{"id":"thread-1"}\n');
    const databasePath = path.join(codexHome, "state_5.sqlite");
    await writeFile(databasePath, "fixture");
    const sqlite = new MemorySqliteAdapter();
    sqlite.providers.set(databasePath, ["openai", "codex-switcher"]);
    const retag = service(codexHome, sqlite);
    const originalSessionStat = await stat(sessionPath);

    const applied = await retag.apply({ confirmed: true, codexClosed: true, keepBackup: true });
    expect(applied).toMatchObject({
      changed: true,
      jsonlFilesUpdated: 1,
      sqliteRowsUpdated: 1,
    });
    expect(await readFile(sessionPath, "utf8")).not.toContain('"model_provider":"openai"');
    expect(sqlite.providers.get(databasePath)).toEqual(["codex-switcher", "codex-switcher"]);

    const backupRoot = path.join(codexHome, "backups", "codex-switcher", "provider-retag");
    const backupDirectories = (await readdir(backupRoot)).filter(
      (name) => name !== "active-transaction.json",
    );
    expect(backupDirectories).toHaveLength(1);
    const backupDirectory = path.join(backupRoot, backupDirectories[0]!);
    const manifest = JSON.parse(
      await readFile(path.join(backupDirectory, "manifest.json"), "utf8"),
    ) as { readonly entries: readonly { readonly relativePath: string }[] };
    expect(manifest).toMatchObject({
      state: "complete",
      sourceProvider: "openai",
      targetProvider: "codex-switcher",
    });
    expect(manifest.entries.map(({ relativePath }) => relativePath)).not.toContain(
      "session_index.jsonl",
    );
    if (process.platform !== "win32") {
      expect((await stat(backupDirectory)).mode & 0o777).toBe(0o700);
      expect((await stat(path.join(backupDirectory, "manifest.json"))).mode & 0o777).toBe(0o600);
      const sourceSnapshot = await stat(sessionPath);
      const backupSnapshot = await stat(
        path.join(backupDirectory, "data", "sessions", "2026", "session.jsonl"),
      );
      expect(backupSnapshot.ino).toBe(originalSessionStat.ino);
      expect(backupSnapshot.ino).not.toBe(sourceSnapshot.ino);
    }

    await writeFile(
      sessionPath,
      `${await readFile(sessionPath, "utf8")}${JSON.stringify({
        type: "session_meta",
        payload: { id: "thread-new", model_provider: "codex-switcher" },
      })}\n`,
    );
    sqlite.providers.set(databasePath, [
      ...(sqlite.providers.get(databasePath) ?? []),
      "codex-switcher",
    ]);
    const reversed = await retag.reverse({ confirmed: true, codexClosed: true });
    expect(reversed.changed).toBe(true);
    expect(await readFile(sessionPath, "utf8")).not.toContain('"model_provider":"codex-switcher"');
    expect(sqlite.providers.get(databasePath)).toEqual(["openai", "openai", "openai"]);
    expect(
      (await readdir(backupRoot)).filter((name) => name !== "active-transaction.json"),
    ).toHaveLength(1);
  });

  it("deletes an owned inactive snapshot without requiring its payload hashes to match", async () => {
    const codexHome = await fixtureRoot();
    const session = await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const retag = service(codexHome);
    await retag.apply({ confirmed: true, codexClosed: true, keepBackup: true });
    const backupRoot = path.join(codexHome, "backups", "codex-switcher", "provider-retag");
    const [backupId] = await readdir(backupRoot);
    const directory = path.join(backupRoot, backupId!);
    const newer = await retag.reverse({ confirmed: true, codexClosed: true, keepBackup: true });
    const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")) as {
      entries: Array<{ backupRelativePath: string }>;
    };
    // Missing/corrupt payloads must not make obsolete snapshots undeletable.
    await writeFile(path.join(directory, manifest.entries[0]!.backupRelativePath), "changed");
    const current = await readFile(session);
    await expect(retag.canDiscardBackup()).resolves.toBe(true);
    await expect(retag.discardBackup(backupId!, { confirmed: true })).resolves.toMatchObject({
      discarded: true,
    });
    await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(retag.discardBackup(backupId!, { confirmed: true })).resolves.toEqual({
      discarded: false,
      backupId: null,
    });
    expect(await readdir(backupRoot)).toEqual([newer.backupId]);
    expect(await readFile(session)).toEqual(current);
  });

  it("retains the snapshot while an active journal exists", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const retag = service(codexHome);
    await retag.apply({ confirmed: true, codexClosed: true, keepBackup: true });
    const backupRoot = path.join(codexHome, "backups", "codex-switcher", "provider-retag");
    const before = await readdir(backupRoot);
    await writeFile(path.join(backupRoot, "active-transaction.json"), "invalid-but-active");
    await expect(retag.canDiscardBackup()).resolves.toBe(false);
    await expect(retag.discardBackup(before[0]!, { confirmed: true })).rejects.toMatchObject({
      code: "repair-required",
    });
    expect(await readdir(backupRoot)).toEqual(expect.arrayContaining(before));
  });

  it("removes only the current temporary snapshot after a successful move", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const backupRoot = path.join(codexHome, "backups", "codex-switcher", "provider-retag");
    const incomplete = path.join(
      backupRoot,
      "2026-07-24T05-00-00-000Z-00000000-0000-4000-8000-000000000099",
    );
    await mkdir(path.join(incomplete, "data"), { recursive: true });
    await writeFile(path.join(incomplete, "data", "partial"), "incomplete");

    const retag = service(codexHome);
    await expect(retag.apply({ confirmed: true, codexClosed: true })).resolves.toMatchObject({
      changed: true,
      backupId: null,
    });
    expect(await readdir(backupRoot)).toEqual([path.basename(incomplete)]);
    expect(await readFile(path.join(incomplete, "data", "partial"), "utf8")).toBe("incomplete");
    await expect(retag.restoreLatest({ confirmed: true, codexClosed: true })).resolves.toEqual({
      restored: false,
      backupId: null,
    });
  });

  it("reads only the journal on the ordinary status path and estimates space on demand", async () => {
    const codexHome = await fixtureRoot();
    const session = await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const databasePath = path.join(codexHome, "state_5.sqlite");
    await writeFile(databasePath, "fixture");
    const sqlite = new MemorySqliteAdapter();
    sqlite.providers.set(databasePath, ["openai"]);
    const retag = service(codexHome, sqlite);
    await expect(retag.statusNonBlocking()).resolves.toMatchObject({
      repairRequired: false,
      forward: { jsonlFilesScanned: 0 },
    });
    // Keep resources available through another event-loop turn to catch an eager background scan.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sqlite.countCalls).toBe(0);
    const status = await retag.status();
    expect(status.forward.requiredFreeBytes).toBeGreaterThan(
      512 * 1024 * 1024 + (await stat(session)).size,
    );
    expect(status.reverse.requiredFreeBytes).toBe(0);
    expect(sqlite.countCalls).toBeGreaterThan(0);
  });

  it("fails before backup creation when reversible rewriting would exhaust storage", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const retag = service(codexHome, undefined, {
      availableStorageBytes: () => Promise.resolve(0),
    });

    await expect(retag.apply({ confirmed: true, codexClosed: true })).rejects.toMatchObject({
      code: "operation-failed",
      stage: "backup",
      causeCode: "insufficient-storage",
    });
    const backupRoot = path.join(codexHome, "backups", "codex-switcher", "provider-retag");
    expect(await readdir(backupRoot)).toEqual([]);
  });

  it("budgets for all replacements retained alongside their hard-linked originals", async () => {
    const codexHome = await fixtureRoot();
    const record = { model_provider: "openai", id: "thread-1", padding: "a".repeat(1_000) };
    const first = await writeSession(codexHome, [record]);
    await writeFile(path.join(path.dirname(first), "second.jsonl"), `${JSON.stringify(record)}\n`);
    const retag = service(codexHome, undefined, {
      availableStorageBytes: () => Promise.resolve(512 * 1024 ** 2 + 2_500),
    });
    await expect(retag.apply({ confirmed: true, codexClosed: true })).rejects.toMatchObject({
      stage: "backup",
      causeCode: "insufficient-storage",
    });
    expect(
      await readdir(path.join(codexHome, "backups", "codex-switcher", "provider-retag")),
    ).toEqual([]);
  });

  it("normalizes filesystem exhaustion to the bounded storage failure cause", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const exhausted = Object.assign(new Error("disk full"), { code: "ENOSPC" });
    const retag = service(codexHome, undefined, {
      availableStorageBytes: () => Promise.reject(exhausted),
    });

    await expect(retag.apply({ confirmed: true, codexClosed: true })).rejects.toMatchObject({
      code: "operation-failed",
      stage: "backup",
      causeCode: "insufficient-storage",
    });
  });

  it("does not start rewriting history when storage runs low while the backup is written", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { model_provider: "openai", id: "thread-1" },
    ]);
    const before = await readFile(sessionPath);
    const availableStorageBytes = vi
      .fn()
      .mockResolvedValueOnce(10 * 1024 ** 3)
      .mockResolvedValue(0);
    const retag = service(codexHome, undefined, { availableStorageBytes });

    await expect(retag.apply({ confirmed: true, codexClosed: true })).rejects.toMatchObject({
      code: "operation-failed",
      stage: "backup",
      causeCode: "insufficient-storage",
    });
    expect(availableStorageBytes).toHaveBeenCalledTimes(2);
    expect(await readFile(sessionPath)).toEqual(before);
    expect(
      await readdir(path.join(codexHome, "backups", "codex-switcher", "provider-retag")),
    ).toEqual([]);
  });

  it("removes a partial backup when the scanned session changes before snapshotting", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { model_provider: "openai", id: "thread-1" },
    ]);
    const retag = service(codexHome, undefined, {
      availableStorageBytes: async () => {
        await writeFile(sessionPath, '{"model_provider":"openai","id":"changed"}\n');
        return 10 * 1024 * 1024 * 1024;
      },
    });

    await expect(retag.apply({ confirmed: true, codexClosed: true })).rejects.toMatchObject({
      code: "operation-failed",
      stage: "backup",
      causeCode: "concurrent-change",
    });
    const backupRoot = path.join(codexHome, "backups", "codex-switcher", "provider-retag");
    expect(await readdir(backupRoot)).toEqual([]);
  });

  it("rolls every changed JSONL file back when a later SQLite write fails", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { type: "session_meta", payload: { id: "thread-1", model_provider: "openai" } },
    ]);
    const original = await readFile(sessionPath);
    const databasePath = path.join(codexHome, "state_5.sqlite");
    await writeFile(databasePath, "fixture");
    const sqlite = new MemorySqliteAdapter();
    sqlite.providers.set(databasePath, ["openai"]);
    sqlite.failUpdate = true;
    const retag = service(codexHome, sqlite);

    await expect(retag.apply({ confirmed: true, codexClosed: true })).rejects.toMatchObject({
      code: "operation-failed",
      stage: "write-sqlite",
      causeCode: "filesystem-failed",
    });
    expect(await readFile(sessionPath)).toEqual(original);
    await expect(
      stat(
        path.join(
          codexHome,
          "backups",
          "codex-switcher",
          "provider-retag",
          "active-transaction.json",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      await readdir(path.join(codexHome, "backups", "codex-switcher", "provider-retag")),
    ).toEqual([]);
  });

  it("keeps a temporary snapshot when rollback fails and removes it after exact recovery", async () => {
    const codexHome = await fixtureRoot();
    const session = await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const original = await readFile(session);
    const databasePath = path.join(codexHome, "state_5.sqlite");
    await writeFile(databasePath, "fixture");
    const sqlite = new MemorySqliteAdapter();
    sqlite.providers.set(databasePath, ["openai"]);
    let failNextFileOperation = false;
    vi.spyOn(sqlite, "updateProviderRows").mockImplementation(() => {
      failNextFileOperation = true;
      return Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" }));
    });
    const retag = service(codexHome, sqlite, {
      retryFileOperation: async (operation) => {
        if (failNextFileOperation) {
          failNextFileOperation = false;
          throw Object.assign(new Error("disk still full"), { code: "ENOSPC" });
        }
        return operation();
      },
    });
    await expect(retag.apply({ confirmed: true, codexClosed: true })).rejects.toMatchObject({
      code: "repair-required",
    });
    await expect(retag.statusNonBlocking()).resolves.toMatchObject({
      repairRequired: true,
      backupAvailable: true,
      failureCause: "insufficient-storage",
    });
    expect(await readFile(session, "utf8")).toContain('"codex-switcher"');
    await expect(
      retag.restoreLatest({ confirmed: true, codexClosed: true }),
    ).resolves.toMatchObject({
      restored: true,
    });
    expect(await readFile(session)).toEqual(original);
    expect(
      await readdir(path.join(codexHome, "backups", "codex-switcher", "provider-retag")),
    ).toEqual([]);
  });

  it("restores the latest checksum-verified backup without account credentials", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { model_provider: "openai", id: "thread-1" },
    ]);
    const original = await readFile(sessionPath);
    const retag = service(codexHome);
    await retag.apply({ confirmed: true, codexClosed: true, keepBackup: true });
    await writeFile(sessionPath, '{"model_provider":"corrupt"}\n');

    await expect(
      retag.restoreLatest({ confirmed: true, codexClosed: true, requireActiveTransaction: true }),
    ).resolves.toEqual({ restored: false, backupId: null });
    expect(await readFile(sessionPath, "utf8")).toContain('"corrupt"');

    await expect(
      retag.restoreLatest({ confirmed: true, codexClosed: true }),
    ).resolves.toMatchObject({ restored: true });
    expect(await readFile(sessionPath)).toEqual(original);
  });

  it("restores the exact backup referenced by an interrupted transaction", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { type: "session_meta", payload: { id: "thread-1", model_provider: "openai" } },
    ]);
    const first = service(codexHome);
    await first.apply({ confirmed: true, codexClosed: true, keepBackup: true });
    const afterFirstMutation = await readFile(sessionPath);
    const second = service(codexHome, undefined, {
      now: () => new Date("2026-07-24T07:00:00.000Z"),
      randomId: () => "00000000-0000-4000-8000-000000000222",
    });
    const secondResult = await second.reverse({
      confirmed: true,
      codexClosed: true,
      keepBackup: true,
    });
    await writeFile(sessionPath, '{"model_provider":"corrupt"}\n');
    const journalPath = path.join(
      codexHome,
      "backups",
      "codex-switcher",
      "provider-retag",
      "active-transaction.json",
    );
    await writeFile(
      journalPath,
      `${JSON.stringify({
        schemaVersion: 1,
        kind: "codex-switcher-session-retag-transaction",
        backupId: secondResult.backupId,
        sourceProvider: "codex-switcher",
        targetProvider: "openai",
        stage: "rollback-required",
      })}\n`,
    );

    await expect(
      second.restoreLatest({ confirmed: true, codexClosed: true }),
    ).resolves.toMatchObject({ restored: true, backupId: secondResult.backupId });
    expect(await readFile(sessionPath)).toEqual(afterFirstMutation);
  });

  it("reports an invalid interrupted journal and refuses to guess a backup", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const retag = service(codexHome);
    await retag.apply({ confirmed: true, codexClosed: true });
    const journalPath = path.join(
      codexHome,
      "backups",
      "codex-switcher",
      "provider-retag",
      "active-transaction.json",
    );
    await writeFile(
      journalPath,
      JSON.stringify({
        schemaVersion: 1,
        kind: "codex-switcher-session-retag-transaction",
        backupId: "../outside",
        sourceProvider: "openai",
        targetProvider: "codex-switcher",
        stage: "rollback-required",
      }),
    );

    await expect(retag.statusNonBlocking()).resolves.toMatchObject({
      repairRequired: true,
      backupAvailable: false,
      failureCause: "invalid-journal",
    });
    await expect(retag.restoreLatest({ confirmed: true, codexClosed: true })).rejects.toMatchObject(
      { code: "repair-required" },
    );
  });

  it("rechecks the journal after lease acquisition before mutating history", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { model_provider: "openai", id: "thread-1" },
    ]);
    const journalPath = path.join(
      codexHome,
      "backups",
      "codex-switcher",
      "provider-retag",
      "active-transaction.json",
    );
    const interleavingLease = {
      acquire: async () => {
        await mkdir(path.dirname(journalPath), { recursive: true });
        await writeFile(
          journalPath,
          `${JSON.stringify({
            schemaVersion: 1,
            kind: "codex-switcher-session-retag-transaction",
            backupId: "00000000-0000-4000-8000-000000000444",
            sourceProvider: "openai",
            targetProvider: "codex-switcher",
            stage: "writing",
          })}\n`,
        );
        return {
          metadata: {},
          assertOwned: () => Promise.resolve(),
          release: () => Promise.resolve(),
        } as never;
      },
    } satisfies Pick<ConfigurationMutationLeaseManager, "acquire">;
    const retag = service(codexHome, undefined, { leaseManager: interleavingLease });

    await expect(retag.apply({ confirmed: true, codexClosed: true })).rejects.toMatchObject({
      code: "repair-required",
      stage: "preflight",
    });
    expect(await readFile(sessionPath, "utf8")).toContain('"model_provider":"openai"');
    await expect(stat(journalPath)).resolves.toBeDefined();
  });

  it("adopts a verified source-consistent rollback state without replacing newer history", async () => {
    const codexHome = await fixtureRoot();
    const sessionPath = await writeSession(codexHome, [
      { type: "session_meta", payload: { id: "thread-1", model_provider: "openai" } },
    ]);
    const retag = service(codexHome);
    const applied = await retag.apply({ confirmed: true, codexClosed: true, keepBackup: true });
    expect(applied.backupId).not.toBeNull();
    const newerSourceHistory =
      '{"type":"session_meta","payload":{"id":"thread-1","model_provider":"openai"}}\n' +
      '{"type":"session_meta","payload":{"id":"thread-new","model_provider":"openai"}}\n';
    await writeFile(sessionPath, newerSourceHistory);
    const journalPath = path.join(
      codexHome,
      "backups",
      "codex-switcher",
      "provider-retag",
      "active-transaction.json",
    );
    await writeFile(
      journalPath,
      `${JSON.stringify({
        schemaVersion: 1,
        kind: "codex-switcher-session-retag-transaction",
        backupId: applied.backupId,
        sourceProvider: "openai",
        targetProvider: "codex-switcher",
        stage: "rollback-required",
        failureStage: "write-jsonl",
        failureCause: "concurrent-change",
      })}\n`,
    );

    await expect(retag.recoveryAssessment()).resolves.toMatchObject({
      repairRequired: true,
      journalState: "rollback-required",
      failureStage: "write-jsonl",
      failureCause: "concurrent-change",
      backupState: "valid",
      currentState: "source-consistent",
      sqliteIntegrity: "ok",
      filesChangedSinceBackup: 1,
      adoptable: true,
    });
    await expect(
      retag.adoptVerifiedCurrentState({ confirmed: true, codexClosed: true }),
    ).resolves.toEqual({ adopted: true, backupRetained: true });
    expect(await readFile(sessionPath, "utf8")).toBe(newerSourceHistory);
    await expect(stat(journalPath)).rejects.toMatchObject({ code: "ENOENT" });
    const backupRoot = path.dirname(journalPath);
    expect((await readdir(backupRoot)).some((name) => name === applied.backupId)).toBe(true);
  });

  it("refuses adoption when the current state remains at the target provider", async () => {
    const codexHome = await fixtureRoot();
    await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
    const retag = service(codexHome);
    const applied = await retag.apply({ confirmed: true, codexClosed: true, keepBackup: true });
    const journalPath = path.join(
      codexHome,
      "backups",
      "codex-switcher",
      "provider-retag",
      "active-transaction.json",
    );
    await writeFile(
      journalPath,
      `${JSON.stringify({
        schemaVersion: 1,
        kind: "codex-switcher-session-retag-transaction",
        backupId: applied.backupId,
        sourceProvider: "openai",
        targetProvider: "codex-switcher",
        stage: "rollback-required",
      })}\n`,
    );

    await expect(retag.recoveryAssessment()).resolves.toMatchObject({
      currentState: "target-consistent",
      adoptable: false,
    });
    await expect(
      retag.adoptVerifiedCurrentState({ confirmed: true, codexClosed: true }),
    ).rejects.toMatchObject({ code: "repair-required", stage: "adopt" });
    await expect(stat(journalPath)).resolves.toBeDefined();
  });

  it("updates a real Codex SQLite thread store transactionally", async () => {
    const codexHome = await fixtureRoot();
    await mkdir(codexHome, { recursive: true });
    const databasePath = path.join(codexHome, "state_5.sqlite");
    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(databasePath);
    database.exec(
      "CREATE TABLE threads (id TEXT PRIMARY KEY, model_provider TEXT NOT NULL);" +
        "INSERT INTO threads VALUES ('thread-1', 'openai');" +
        "INSERT INTO threads VALUES ('thread-2', 'codex-switcher');",
    );
    database.close();

    const retag = service(codexHome);
    const applied = await retag.apply({ confirmed: true, codexClosed: true });

    expect(applied.sqliteRowsUpdated).toBe(1);
    const verified = new DatabaseSync(databasePath, { readOnly: true });
    const rows = verified.prepare("SELECT model_provider FROM threads ORDER BY id").all();
    const integrity = verified.prepare("PRAGMA integrity_check").get() as {
      readonly integrity_check: string;
    };
    verified.close();
    expect(rows.map((row) => row["model_provider"])).toEqual(["codex-switcher", "codex-switcher"]);
    expect(integrity.integrity_check).toBe("ok");
  });

  it("restores real SQLite bytes when post-write integrity verification fails", async () => {
    const codexHome = await fixtureRoot();
    await mkdir(codexHome, { recursive: true });
    const databasePath = path.join(codexHome, "state_5.sqlite");
    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(databasePath);
    database.exec(
      "CREATE TABLE threads (id TEXT PRIMARY KEY, model_provider TEXT NOT NULL);" +
        "INSERT INTO threads VALUES ('thread-1', 'openai');",
    );
    database.close();
    const sqlite: CodexSessionSqliteAdapter = {
      countProviderRows(target, provider) {
        const opened = new DatabaseSync(target, { readOnly: true });
        try {
          const row = opened
            .prepare("SELECT COUNT(*) AS count FROM threads WHERE model_provider = ?")
            .get(provider) as { readonly count: number };
          return Promise.resolve(row.count);
        } finally {
          opened.close();
        }
      },
      updateProviderRows(target, sourceProvider, targetProvider) {
        const opened = new DatabaseSync(target);
        try {
          const result = opened
            .prepare("UPDATE threads SET model_provider = ? WHERE model_provider = ?")
            .run(targetProvider, sourceProvider);
          return Promise.resolve(Number(result.changes));
        } finally {
          opened.close();
        }
      },
      integrityCheck: () => Promise.resolve(false),
    };

    await expect(
      service(codexHome, sqlite).apply({ confirmed: true, codexClosed: true }),
    ).rejects.toMatchObject({
      code: "operation-failed",
      stage: "verify",
      causeCode: "sqlite-integrity-failed",
    });
    const restored = new DatabaseSync(databasePath, { readOnly: true });
    const row = restored
      .prepare("SELECT model_provider FROM threads WHERE id = 'thread-1'")
      .get() as { readonly model_provider: string };
    restored.close();
    expect(row.model_provider).toBe("openai");
  });

  it.skipIf(process.platform === "win32")(
    "refuses a move when a backup parent is a symbolic link",
    async () => {
      const codexHome = await fixtureRoot();
      const session = await writeSession(codexHome, [{ model_provider: "openai", id: "thread-1" }]);
      const original = await readFile(session);
      const elsewhere = path.join(path.dirname(codexHome), "elsewhere");
      await mkdir(elsewhere);
      await symlink(elsewhere, path.join(codexHome, "backups"), "dir");
      await expect(
        service(codexHome).apply({ confirmed: true, codexClosed: true }),
      ).rejects.toMatchObject({
        code: "invalid-path",
        stage: "backup",
      });
      expect(await readFile(session)).toEqual(original);
      expect(await readdir(elsewhere)).toEqual([]);
    },
  );

  it("fails closed on symbolic links inside the sessions tree", async () => {
    const codexHome = await fixtureRoot();
    await mkdir(path.join(codexHome, "sessions"), { recursive: true });
    const outside = path.join(path.dirname(codexHome), "outside.jsonl");
    await writeFile(outside, '{"model_provider":"openai"}\n');
    await symlink(outside, path.join(codexHome, "sessions", "linked.jsonl"));

    await expect(service(codexHome).preview("openai", "codex-switcher")).rejects.toBeInstanceOf(
      CodexSessionRetagError,
    );
    await expect(service(codexHome).preview("openai", "codex-switcher")).rejects.toMatchObject({
      code: "invalid-path",
    });
  });
});
