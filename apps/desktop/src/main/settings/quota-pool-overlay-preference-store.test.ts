import * as fs from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { FileQuotaPoolOverlayPreferenceStore } from "./quota-pool-overlay-preference-store.js";

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  return { ...original, readFileSync: vi.fn(original.readFileSync) };
});

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function temporaryStore() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-overlay-preference-"));
  directories.push(directory);
  const filePath = path.join(directory, "settings", "overlay.json");
  return { directory, filePath, store: new FileQuotaPoolOverlayPreferenceStore(filePath) };
}

describe("FileQuotaPoolOverlayPreferenceStore", () => {
  it("defaults a missing preference to enabled without creating any file", async () => {
    const { filePath, store } = await temporaryStore();

    expect(store.readEnabled()).toBe(true);
    await expect(stat(filePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([false, true])(
    "persists and reloads enabled=%s with private POSIX modes",
    async (enabled) => {
      const { filePath, store } = await temporaryStore();

      await store.writeEnabled(enabled);

      expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({ version: 1, enabled });
      expect(new FileQuotaPoolOverlayPreferenceStore(filePath).readEnabled()).toBe(enabled);
      if (process.platform !== "win32") {
        expect((await stat(filePath)).mode & 0o777).toBe(0o600);
        expect((await stat(path.dirname(filePath))).mode & 0o777).toBe(0o700);
      }
    },
  );

  it.each([
    "not-json",
    "null",
    "true",
    "[]",
    '{"version":2,"enabled":true}',
    '{"version":1,"enabled":"true"}',
    '{"version":1}',
    '{"version":1,"enabled":true,"extra":true}',
  ])("fails closed without rewriting invalid content %s", async (content) => {
    const { filePath, store } = await temporaryStore();
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content);

    expect(store.readEnabled()).toBe(false);
    expect(await readFile(filePath, "utf8")).toBe(content);
  });

  it("rejects oversized and non-file preferences", async () => {
    const { filePath, store } = await temporaryStore();
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, `${" ".repeat(4 * 1024)}{"version":1,"enabled":true}`);
    expect(store.readEnabled()).toBe(false);

    await rm(filePath);
    await mkdir(filePath);
    expect(store.readEnabled()).toBe(false);
  });

  it("never follows or replaces a preference symlink", async () => {
    const { directory, filePath, store } = await temporaryStore();
    const target = path.join(directory, "target.json");
    const content = '{"version":1,"enabled":true}';
    await writeFile(target, content);
    await mkdir(path.dirname(filePath), { recursive: true });
    await symlink(target, filePath);

    expect(store.readEnabled()).toBe(false);
    await expect(store.writeEnabled(false)).rejects.toThrow("unsafe file path");
    expect(await readFile(target, "utf8")).toBe(content);
    expect((await fs.promises.lstat(filePath)).isSymbolicLink()).toBe(true);
  });

  it("fails closed for an unreadable existing preference instead of applying the missing default", async () => {
    const { store } = await temporaryStore();
    await store.writeEnabled(true);
    vi.mocked(fs.readFileSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });

    expect(store.readEnabled()).toBe(false);
    expect(store.readEnabled()).toBe(true);
  });

  it("rejects non-boolean changes before creating a preference", async () => {
    const { filePath, store } = await temporaryStore();

    await expect(store.writeEnabled("false" as unknown as boolean)).rejects.toThrow(TypeError);
    await expect(stat(filePath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
