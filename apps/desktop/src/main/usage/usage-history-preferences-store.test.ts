import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_USAGE_HISTORY_BUDGET_BYTES,
  USAGE_HISTORY_BUDGET_PRESETS,
} from "@codex-switcher/storage";
import { afterEach, describe, expect, it } from "vitest";

import { FileUsageHistoryPreferencesStore } from "./usage-history-preferences-store.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function temporaryStore() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-usage-retention-"));
  directories.push(directory);
  const filePath = path.join(directory, "nested", "preferences.json");
  return {
    directory,
    filePath,
    store: new FileUsageHistoryPreferencesStore(filePath),
  };
}

describe("FileUsageHistoryPreferencesStore", () => {
  it("defaults to 100 MiB and persists a supported private budget", async () => {
    const { filePath, store } = await temporaryStore();
    expect(store.readBudgetBytes()).toBe(DEFAULT_USAGE_HISTORY_BUDGET_BYTES);

    await store.writeBudgetBytes(USAGE_HISTORY_BUDGET_PRESETS[2]);

    expect(store.readBudgetBytes()).toBe(USAGE_HISTORY_BUDGET_PRESETS[2]);
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({
      version: 1,
      budgetBytes: USAGE_HISTORY_BUDGET_PRESETS[2],
    });
  });

  it("falls back for malformed, extended, oversized, and symlinked files", async () => {
    const { directory, filePath, store } = await temporaryStore();
    await store.writeBudgetBytes(USAGE_HISTORY_BUDGET_PRESETS[0]);
    await writeFile(filePath, '{"version":1,"budgetBytes":123}');
    expect(store.readBudgetBytes()).toBe(DEFAULT_USAGE_HISTORY_BUDGET_BYTES);

    await writeFile(filePath, '{"version":1,"budgetBytes":104857600,"extra":true}');
    expect(store.readBudgetBytes()).toBe(DEFAULT_USAGE_HISTORY_BUDGET_BYTES);

    await writeFile(filePath, "x".repeat(4 * 1024 + 1));
    expect(store.readBudgetBytes()).toBe(DEFAULT_USAGE_HISTORY_BUDGET_BYTES);

    await rm(filePath);
    const target = path.join(directory, "target.json");
    await writeFile(target, '{"version":1,"budgetBytes":52428800}');
    await mkdir(path.dirname(filePath), { recursive: true });
    await symlink(target, filePath);
    expect(store.readBudgetBytes()).toBe(DEFAULT_USAGE_HISTORY_BUDGET_BYTES);
  });

  it("rejects unsupported budgets before writing", async () => {
    const { store } = await temporaryStore();
    await expect(store.writeBudgetBytes(10 * 1024 * 1024)).rejects.toThrow(
      "Unsupported usage history budget",
    );
  });
});
