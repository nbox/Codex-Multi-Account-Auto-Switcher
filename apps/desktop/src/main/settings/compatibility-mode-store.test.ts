import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FileCompatibilityModeStore } from "./compatibility-mode-store.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function temporaryStore(): Promise<{
  readonly directory: string;
  readonly filePath: string;
  readonly store: FileCompatibilityModeStore;
}> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-compatibility-"));
  directories.push(directory);
  const filePath = path.join(directory, "nested", "preferences.json");
  return { directory, filePath, store: new FileCompatibilityModeStore(filePath) };
}

describe("FileCompatibilityModeStore", () => {
  it("defaults a missing preference to standard and persists a bounded private mode", async () => {
    const { filePath, store } = await temporaryStore();
    expect(store.readMode()).toBe("standard");

    await store.writeMode("compatibility");

    expect(store.readMode()).toBe("compatibility");
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({
      version: 1,
      mode: "compatibility",
    });
  });

  it("fails safe to compatibility mode for malformed, extended, or oversized content", async () => {
    const { filePath, store } = await temporaryStore();
    await store.writeMode("standard");
    await writeFile(filePath, '{"version":1,"mode":"future"}');
    expect(store.readMode()).toBe("compatibility");

    await writeFile(filePath, '{"version":1,"mode":"standard","unexpected":true}');
    expect(store.readMode()).toBe("compatibility");

    await writeFile(filePath, "x".repeat(4 * 1024 + 1));
    expect(store.readMode()).toBe("compatibility");
  });

  it("does not follow a compatibility-preference symlink", async () => {
    const { directory, filePath, store } = await temporaryStore();
    const target = path.join(directory, "target.json");
    await writeFile(target, '{"version":1,"mode":"standard"}');
    await mkdir(path.dirname(filePath), { recursive: true });
    await symlink(target, filePath);

    expect(store.readMode()).toBe("compatibility");
  });

  it("rejects unknown modes before writing", async () => {
    const { store } = await temporaryStore();
    await expect(store.writeMode("future" as unknown as "standard")).rejects.toThrow(TypeError);
  });
});
