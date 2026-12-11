import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfigurationMutationLeaseManager } from "../binding/mutation-lease.js";
import { CodexStorageCleanerService, codexStorageCleanerInternals } from "./storage-cleaner.js";

const roots: string[] = [];
// Linux CI exercises the same POSIX path implementation as the macOS app.
const storagePlatform = process.platform === "win32" ? "win32" : "darwin";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "codex-storage-cleaner-"));
  roots.push(root);
  return root;
}

const fakeAppServer = String.raw`
import { createInterface } from "node:readline";
import { readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
const home = process.env.CODEX_HOME;
async function scan(directory, archived) {
  const result = [];
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop();
    let entries = [];
    try { entries = await readdir(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) { pending.push(target); continue; }
      if (!entry.isFile() || !/\.jsonl(?:\.zst)?$/u.test(entry.name)) continue;
      const compressed = entry.name.endsWith(".zst");
      const bytes = await readFile(target);
      let first;
      try {
        const source = (compressed ? zstdDecompressSync(bytes) : bytes).toString("utf8");
        first = JSON.parse(source.split(/\r?\n/u, 1)[0]);
      } catch { continue; }
      const payload = first.payload;
      const details = await stat(target);
      result.push({
        id: payload.id,
        sessionId: payload.session_id ?? payload.id,
        parentThreadId: payload.parent_thread_id ?? null,
        name: payload.title ?? null,
        agentNickname: payload.agent_nickname ?? null,
        agentRole: payload.agent_role ?? null,
        cwd: payload.cwd,
        path: target,
        historyMode: compressed ? "paginated" : "legacy",
        createdAt: Math.floor(details.birthtimeMs / 1000),
        updatedAt: Math.floor(details.mtimeMs / 1000),
        source: payload.source ?? "cli",
        fixtureHidden: payload.fixture_hidden,
        fixtureTurn: payload.fixture_turn,
        status: { type: "notLoaded" },
        archived,
      });
    }
  }
  return result;
}
async function all() {
  return [
    ...(await scan(path.join(home, "sessions"), false)),
    ...(await scan(path.join(home, "archived_sessions"), true)),
    ...JSON.parse(await readFile(path.join(home, "indexed-fixture.json"), "utf8").catch(() => "[]")),
  ];
}
async function removeTree(id) {
  const items = await all();
  for (const child of items.filter((item) => item.parentThreadId === id)) {
    await removeTree(child.id);
  }
  const item = items.find((candidate) => candidate.id === id);
  if (item?.path) await unlink(item.path);
}
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", async (line) => {
  const message = JSON.parse(line);
  if (!Object.hasOwn(message, "id")) return;
  try {
    let result = {};
    if (message.method === "initialize") {
      result = { codexHome: home, platformFamily: "unix", platformOs: "test", userAgent: "test" };
    } else if (message.method === "thread/list") {
      const items = await all();
      const ancestor = message.params.ancestorThreadId;
      const hasAncestor = (item) => {
        const visited = new Set([item.id]);
        for (let id=item.parentThreadId; id && !visited.has(id); id=items.find(row=>row.id===id)?.parentThreadId) {
          if (id===ancestor) return true;
          visited.add(id);
        }
        return false;
      };
      result = {
        data: items.filter((item) => item.archived === Boolean(message.params.archived) &&
          (!item.otherProvider || message.params.modelProviders?.length === 0) &&
          (ancestor ? hasAncestor(item) : !item.fixtureHidden)),
        nextCursor: null,
      };
    } else if (message.method === "thread/loaded/list") {
      result = { data: [], nextCursor: null };
    } else if (message.method === "thread/turns/list") {
      const item = (await all()).find(item => item.id === message.params.threadId);
      result = { data: item?.fixtureTurn ? [{status:item.fixtureTurn}] : [] };
    } else if (message.method === "thread/delete") {
      await removeTree(message.params.threadId);
    }
    process.stdout.write(JSON.stringify({ id: message.id, result }) + "\n");
  } catch (error) {
    process.stdout.write(JSON.stringify({
      id: message.id,
      error: { code: -1, message: error instanceof Error ? error.message : "failed" },
    }) + "\n");
  }
});
`;

async function writeRollout(
  target: string,
  input: {
    readonly id: string;
    readonly cwd: string;
    readonly parentThreadId?: string;
    readonly subagent?: boolean;
    readonly agentNickname?: string;
    readonly agentRole?: string;
    readonly agentPath?: string;
    readonly hidden?: boolean;
    readonly turnStatus?: "completed" | "inProgress";
  },
): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(
    target,
    `${JSON.stringify({
      type: "session_meta",
      payload: {
        id: input.id,
        session_id: input.id,
        cwd: input.cwd,
        title: input.id,
        fixture_hidden: input.hidden,
        fixture_turn: input.turnStatus,
        source: input.subagent
          ? input.agentPath === undefined
            ? { subagent: { other: "guardian" } }
            : {
                subagent: {
                  thread_spawn: {
                    parent_thread_id: input.parentThreadId,
                    agent_nickname: input.agentNickname ?? null,
                    agent_role: input.agentRole ?? null,
                    agent_path: input.agentPath,
                  },
                },
              }
          : "cli",
        ...(input.agentNickname === undefined ? {} : { agent_nickname: input.agentNickname }),
        ...(input.agentRole === undefined ? {} : { agent_role: input.agentRole }),
        ...(input.parentThreadId === undefined ? {} : { parent_thread_id: input.parentThreadId }),
      },
    })}\n${JSON.stringify({ type: "event", payload: { redacted: true } })}\n`,
    "utf8",
  );
}

describe("CodexStorageCleanerService", () => {
  it("classifies only positive subagent evidence as a subagent", () => {
    expect(codexStorageCleanerInternals.classifyThread(false, true)).toBe("root");
    expect(codexStorageCleanerInternals.classifyThread(true, true)).toBe("subagent");
    expect(codexStorageCleanerInternals.classifyThread(false, false)).toBe("unknown");
  });

  it("backs up, deletes, and restores a selected subagent without touching its root", async () => {
    const root = await temporaryRoot();
    const codexHome = path.join(root, "codex-home");
    const applicationData = path.join(root, "app-data");
    const cli = path.join(root, "fake-app-server.mjs");
    const rootId = "018f0000-0000-7000-8000-000000000001";
    const childId = "018f0000-0000-7000-8000-000000000002";
    const grandchildId = "018f0000-0000-7000-8000-000000000003";
    const rootPath = path.join(codexHome, "sessions", "2026", "root.jsonl");
    const childPath = path.join(codexHome, "sessions", "2026", "child.jsonl");
    const grandchildPath = path.join(codexHome, "sessions", "2026", "grandchild.jsonl");
    await writeFile(cli, fakeAppServer, "utf8");
    await writeRollout(rootPath, { id: rootId, cwd: path.join(root, "workspace") });
    await writeRollout(childPath, {
      id: childId,
      cwd: path.join(root, "workspace"),
      parentThreadId: rootId,
      subagent: true,
      agentNickname: "Atlas",
      agentRole: "Roadmap reviewer",
      agentPath: "/root/roadmap_review",
    });
    await writeRollout(grandchildPath, {
      id: grandchildId,
      cwd: path.join(root, "workspace"),
      parentThreadId: childId,
      subagent: true,
    });
    const leaseManager = new ConfigurationMutationLeaseManager({
      leasePath: path.join(applicationData, "mutation.lock"),
      owner: "desktop",
    });
    const cleaner = new CodexStorageCleanerService({
      codexHome,
      applicationDataDirectory: applicationData,
      platform: storagePlatform,
      discover: () => ({
        status: "found",
        candidate: { path: cli, source: "override", launchMode: "node" },
      }),
      leaseManager,
      now: () => new Date("2026-07-26T12:00:00.000Z"),
      randomId: () => "00000000-0000-4000-8000-000000000001",
    });

    const before = await cleaner.inventory();
    expect(before.activeRoots.count).toBe(1);
    expect(before.activeRoots.bytes).toBeGreaterThan(0);
    expect(before.subagents.count).toBe(2);
    expect(before.subagents.bytes).toBeGreaterThan(0);
    expect(before.defaultBackupLocationPath).toBe(
      path.join(applicationData, "backups", "storage-cleaner"),
    );
    expect(before.threads.find((thread) => thread.id === childId)).toMatchObject({
      parentThreadId: rootId,
      agentNickname: "Atlas",
      agentRole: "Roadmap reviewer",
      agentPath: "/root/roadmap_review",
      subagentType: "spawned",
    });
    expect(before.threads.find((thread) => thread.id === grandchildId)).toMatchObject({
      subagentType: "guardian",
    });
    await expect(
      cleaner.cleanup({
        threadIds: [childId],
        expectedThreadIds: [childId],
        backupMode: "none",
        confirmedWithoutBackup: true,
        confirmed: true,
      }),
    ).rejects.toMatchObject({ code: "invalid-selection" });
    await expect(readFile(grandchildPath, "utf8")).resolves.toContain(grandchildId);
    const indexedFixture = path.join(codexHome, "indexed-fixture.json");
    const otherProviderChild = "018f0000-0000-7000-8000-000000000004";
    await writeFile(
      indexedFixture,
      JSON.stringify([
        {
          id: otherProviderChild,
          sessionId: otherProviderChild,
          cwd: root,
          parentThreadId: grandchildId,
          archived: false,
          otherProvider: true,
        },
      ]),
    );
    await expect(
      cleaner.preview({ preset: "subagents", backupMode: "none" }),
    ).resolves.toMatchObject({ itemCount: 0 });
    await expect(
      cleaner.cleanup({
        preset: "subagents",
        backupMode: "none",
        confirmedWithoutBackup: true,
        confirmed: true,
      }),
    ).rejects.toMatchObject({ code: "invalid-selection" });
    await expect(readFile(grandchildPath, "utf8")).resolves.toContain(grandchildId);
    // A node hidden from the ordinary list and with no rollout must be caught
    // by the native subtree check, before calling thread/delete on its ancestor.
    await writeFile(
      indexedFixture,
      JSON.stringify([
        {
          id: otherProviderChild,
          sessionId: otherProviderChild,
          cwd: root,
          parentThreadId: grandchildId,
          archived: false,
          otherProvider: true,
          fixtureHidden: true,
        },
      ]),
    );
    await expect(
      cleaner.cleanup({
        threadIds: [childId],
        backupMode: "none",
        confirmedWithoutBackup: true,
        confirmed: true,
      }),
    ).rejects.toThrow("The native descendant list changed");
    await expect(readFile(grandchildPath, "utf8")).resolves.toContain(grandchildId);
    await rm(indexedFixture);

    const cleaned = await cleaner.cleanup({
      preset: "subagents",
      backupMode: "recovery-snapshot",
      confirmed: true,
    });
    expect(cleaned.deletedCount).toBe(2);
    expect(cleaned.backupId).not.toBeNull();
    await expect(readFile(rootPath, "utf8")).resolves.toContain(rootId);
    await expect(readFile(childPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(grandchildPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    const original = (await cleaner.listBackups()).find(
      (backup) => backup.id === cleaned.backupId,
    )!;
    const disk = path.join(root, "external");
    await mkdir(disk);
    await expect(cleaner.moveBackup(cleaned.backupId!, disk)).resolves.toEqual({
      sourceRemoved: storagePlatform !== "win32",
    });
    if (storagePlatform !== "win32") {
      await expect(
        readFile(path.join(original.locationPath, "manifest.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
    const newMount = path.join(root, "mounted-again");
    await rename(disk, newMount);
    expect(
      (await cleaner.listBackups()).find((backup) => backup.id === cleaned.backupId)?.available,
    ).toBe(storagePlatform === "win32");
    const relocated = path.join(newMount, "codex-switcher-cleanup", cleaned.backupId!);
    await expect(cleaner.locateBackup(relocated)).resolves.toBe(cleaned.backupId);
    const conflicting = path.join(codexHome, "archived_sessions", "already-there.jsonl");
    await writeRollout(conflicting, {
      id: childId,
      cwd: root,
      parentThreadId: rootId,
      subagent: true,
    });
    await expect(cleaner.restoreBackup(cleaned.backupId!, true)).rejects.toMatchObject({
      code: "backup-conflict",
    });
    await expect(readFile(childPath)).rejects.toMatchObject({ code: "ENOENT" });
    await rm(conflicting);
    const restored = await cleaner.restoreBackup(cleaned.backupId!, true);
    expect(restored.restoredCount).toBe(2);
    await expect(readFile(childPath, "utf8")).resolves.toContain(childId);
    await expect(readFile(grandchildPath, "utf8")).resolves.toContain(grandchildId);
  });

  it("finds hidden completed subagents, protects unfinished siblings, and deletes only the approved child", async () => {
    const root = await temporaryRoot();
    const codexHome = path.join(root, "codex-home");
    const applicationDataDirectory = path.join(root, "app-data");
    const cli = path.join(root, "fake-app-server.mjs");
    await writeFile(cli, fakeAppServer, "utf8");
    const parent = "018f0000-0000-7000-8000-000000000010";
    const child = "018f0000-0000-7000-8000-000000000011";
    const unfinished = "018f0000-0000-7000-8000-000000000012";
    const sessions = path.join(codexHome, "sessions");
    const original = path.join(sessions, `rollout-${child}.jsonl`);
    await writeRollout(path.join(sessions, `rollout-${parent}.jsonl`), { id: parent, cwd: root });
    await writeRollout(original, {
      id: child,
      cwd: root,
      parentThreadId: parent,
      subagent: true,
      hidden: true,
      turnStatus: "completed",
    });
    const unfinishedPath = path.join(sessions, `rollout-${unfinished}.jsonl`);
    await writeRollout(unfinishedPath, {
      id: unfinished,
      cwd: root,
      parentThreadId: parent,
      subagent: true,
      hidden: true,
      turnStatus: "inProgress",
    });
    const contents = zstdCompressSync(await readFile(original));
    await writeFile(`${original}.zst`, contents);
    await rm(original);
    const cleaner = new CodexStorageCleanerService({
      codexHome,
      applicationDataDirectory,
      platform: storagePlatform,
      discover: () => ({
        status: "found",
        candidate: {
          path: cli,
          source: "override",
          launchMode: "node",
        },
      }),
      leaseManager: new ConfigurationMutationLeaseManager({
        leasePath: path.join(applicationDataDirectory, "mutation.lock"),
        owner: "desktop",
      }),
    });
    const inventory = await cleaner.inventory();
    expect(inventory.recommendedThreadIds).toEqual([child]);
    expect(inventory.threads.find((thread) => thread.id === child)).toMatchObject({
      sizeBytes: contents.length,
      snapshotAvailable: false,
      kind: "subagent",
      protected: false,
    });
    expect(inventory.threads.find((thread) => thread.id === unfinished)).toMatchObject({
      protectionReason: "unfinished",
      protected: true,
    });
    await expect(
      cleaner.preview({ threadIds: [child], backupMode: "recovery-snapshot" }),
    ).resolves.toMatchObject({ snapshotUnsupportedCount: 1 });
    await expect(
      cleaner.cleanup({ threadIds: [child], backupMode: "recovery-snapshot", confirmed: true }),
    ).rejects.toMatchObject({ code: "invalid-selection" });
    await expect(readFile(`${original}.zst`)).resolves.toEqual(contents);
    const progress: string[] = [];
    const result = await cleaner.cleanup({
      threadIds: [child],
      expectedThreadIds: [child],
      backupMode: "none",
      confirmedWithoutBackup: true,
      confirmed: true,
      onProgress: (event) => progress.push(`${event.stage}:${event.processed}`),
    });
    expect(result).toMatchObject({ deletedCount: 1, failedThreadIds: [] });
    expect(progress).toEqual(["checking:0", "deleting:0", "deleting:1", "verifying:1"]);
    await expect(readFile(`${original}.zst`)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(unfinishedPath, "utf8")).resolves.toContain(unfinished);
    await expect(
      readFile(path.join(sessions, `rollout-${parent}.jsonl`), "utf8"),
    ).resolves.toContain(parent);
  });

  it("accounts for managed configuration backups and exposes exact managed paths", async () => {
    const root = await temporaryRoot();
    const codexHome = path.join(root, "codex-home");
    const applicationData = path.join(root, "app-data");
    const cli = path.join(root, "fake-app-server.mjs");
    const configDirectory = path.join(applicationData, "integration", "backups");
    const configFileName = "codex-config-1785093142131-d2cd5b42-9841-4ad3-8d3b-c26994408d36.json";
    const configBackupPath = path.join(configDirectory, configFileName);
    const providerId = "2026-07-26T01-17-33-517Z-0b02ccb3-84ee-481c-8bb1-19789df3232e";
    const olderId = providerId.replace("2026-07-26", "2026-07-25");
    const providerDirectory = path.join(
      codexHome,
      "backups",
      "codex-switcher",
      "provider-retag",
      providerId,
    );
    const content = 'model = "gpt-test"\n';
    const contentHash = createHash("sha256").update(content).digest("hex");
    const configBackup = {
      version: 1,
      configPath: path.join(codexHome, "config.toml"),
      existed: true,
      content,
      contentHash,
      createdAt: 1_785_093_142_131,
    };
    await writeFile(cli, fakeAppServer, "utf8");
    await mkdir(configDirectory, { recursive: true });
    await writeFile(configBackupPath, `${JSON.stringify(configBackup)}\n`, "utf8");
    await writeFile(
      path.join(applicationData, "integration", "config-backup.json"),
      `${JSON.stringify(configBackup)}\n`,
      "utf8",
    );
    await mkdir(path.join(providerDirectory, "data"), { recursive: true });
    await writeFile(path.join(providerDirectory, "data", "fixture.jsonl"), "{}\n", "utf8");
    const providerManifest = {
      schemaVersion: 1,
      kind: "codex-switcher-session-retag-backup",
      backupId: providerId,
      createdAt: "2026-07-26T01:17:33.517Z",
      sourceProvider: "openai",
      targetProvider: "codex-switcher",
      state: "complete",
      entries: [
        {
          relativePath: "sessions/fixture.jsonl",
          backupRelativePath: "data/fixture.jsonl",
          existed: true,
          sha256: createHash("sha256").update("{}\n").digest("hex"),
          mode: 0o600,
        },
      ],
    };
    const manifestText = `${JSON.stringify(providerManifest)}\n`;
    await writeFile(path.join(providerDirectory, "manifest.json"), manifestText, "utf8");
    const olderDirectory = path.join(path.dirname(providerDirectory), olderId);
    await mkdir(olderDirectory);
    await writeFile(
      path.join(olderDirectory, "manifest.json"),
      JSON.stringify({
        ...providerManifest,
        backupId: olderId,
        createdAt: "2026-07-25T01:17:33.517Z",
      }),
    );
    const discardProviderRetagBackup = vi.fn().mockResolvedValue(true);
    const cleaner = new CodexStorageCleanerService({
      codexHome,
      applicationDataDirectory: applicationData,
      platform: storagePlatform,
      discover: () => ({
        status: "found",
        candidate: { path: cli, source: "override", launchMode: "node" },
      }),
      leaseManager: new ConfigurationMutationLeaseManager({
        leasePath: path.join(applicationData, "mutation.lock"),
        owner: "desktop",
      }),
      discardProviderRetagBackup,
      providerRetagBackupDeletable: () => Promise.resolve(false),
    });

    const inventory = await cleaner.inventory();
    const configurationBackups = inventory.backups.filter(
      (backup) => backup.kind === "integration-config",
    );
    expect(configurationBackups).toEqual([
      expect.objectContaining({
        locationPath: configBackupPath,
        deletable: true,
      }),
    ]);
    expect(inventory.backups.find((backup) => backup.kind === "provider-retag")).toMatchObject({
      id: `provider-retag:${providerId}`,
      locationPath: providerDirectory,
      itemCount: 1,
      bytes: Buffer.byteLength(manifestText) + 3,
      deletable: false,
      deleteBlockedReason: "active-operation",
    });
    expect(inventory.backupBytes).toBe(
      inventory.backups.reduce((total, backup) => total + backup.bytes, 0),
    );
    expect(inventory.backups).toContainEqual(
      expect.objectContaining({
        id: `provider-retag:${olderId}`,
        locationPath: olderDirectory,
      }),
    );
    await expect(cleaner.deleteBackup("provider-retag", true)).rejects.toMatchObject({
      code: "backup-missing",
    });
    expect(discardProviderRetagBackup).not.toHaveBeenCalled();
    await cleaner.deleteBackup(`provider-retag:${olderId}`, true);
    expect(discardProviderRetagBackup).toHaveBeenCalledWith(olderId);

    await cleaner.deleteBackup(`integration-config:${configFileName}`, true);
    await expect(readFile(configBackupPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(path.join(applicationData, "integration", "config-backup.json"), "utf8"),
    ).resolves.toContain(contentHash);
  });
});
