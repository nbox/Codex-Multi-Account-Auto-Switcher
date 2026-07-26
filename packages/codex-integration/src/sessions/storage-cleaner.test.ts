import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ConfigurationMutationLeaseManager } from "../binding/mutation-lease.js";
import { CodexStorageCleanerService, codexStorageCleanerInternals } from "./storage-cleaner.js";

const roots: string[] = [];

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
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const source = await readFile(target, "utf8");
      const first = JSON.parse(source.split(/\r?\n/u, 1)[0]);
      const payload = first.payload;
      const details = await stat(target);
      result.push({
        id: payload.id,
        sessionId: payload.session_id ?? payload.id,
        parentThreadId: payload.parent_thread_id ?? null,
        name: payload.title ?? null,
        cwd: payload.cwd,
        path: target,
        createdAt: Math.floor(details.birthtimeMs / 1000),
        updatedAt: Math.floor(details.mtimeMs / 1000),
        source: payload.source ?? "cli",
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
  ];
}
async function removeTree(id) {
  const items = await all();
  for (const child of items.filter((item) => item.parentThreadId === id)) {
    await removeTree(child.id);
  }
  const item = items.find((candidate) => candidate.id === id);
  if (item) await unlink(item.path);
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
      result = {
        data: items.filter((item) => item.archived === Boolean(message.params.archived)),
        nextCursor: null,
      };
    } else if (message.method === "thread/loaded/list") {
      result = { data: [], nextCursor: null };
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
        source: input.subagent ? { subagent: { other: "test" } } : "cli",
        ...(input.parentThreadId === undefined ? {} : { parent_thread_id: input.parentThreadId }),
      },
    })}\n${JSON.stringify({ type: "event", payload: { redacted: true } })}\n`,
    "utf8",
  );
}

describe("CodexStorageCleanerService", () => {
  it("classifies only positive subagent evidence as a subagent", () => {
    expect(codexStorageCleanerInternals.classifyThread(null, false, true)).toBe("root");
    expect(codexStorageCleanerInternals.classifyThread("parent", false, true)).toBe("subagent");
    expect(codexStorageCleanerInternals.classifyThread(null, true, true)).toBe("subagent");
    expect(codexStorageCleanerInternals.classifyThread(null, false, false)).toBe("unknown");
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
      platform: process.platform,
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

    const restored = await cleaner.restoreBackup(cleaned.backupId!, true);
    expect(restored.restoredCount).toBe(2);
    await expect(readFile(childPath, "utf8")).resolves.toContain(childId);
    await expect(readFile(grandchildPath, "utf8")).resolves.toContain(grandchildId);
  });
});
