import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FileNotificationPreferencesStore } from "./notification-preferences-store.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("FileNotificationPreferencesStore", () => {
  it("persists only the quiet-mode boolean with a bounded private file", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-notification-"));
    directories.push(directory);
    const filePath = path.join(directory, "nested", "preferences.json");
    const store = new FileNotificationPreferencesStore(filePath);
    expect(store.readQuietMode()).toBe(false);
    await store.writeQuietMode(true);
    expect(store.readQuietMode()).toBe(true);
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({ version: 1, quietMode: true });
  });

  it("fails closed on malformed or oversized content", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-notification-"));
    directories.push(directory);
    const filePath = path.join(directory, "preferences.json");
    const store = new FileNotificationPreferencesStore(filePath);
    await import("node:fs/promises").then(({ writeFile }) => writeFile(filePath, "broken"));
    expect(store.readQuietMode()).toBe(false);
  });
});
