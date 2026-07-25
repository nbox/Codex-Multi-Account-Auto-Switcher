import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FileLocalePreferenceStore } from "./locale-preference-store.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function temporaryStore() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-locale-"));
  directories.push(directory);
  const filePath = path.join(directory, "nested", "locale-preferences.json");
  return { directory, filePath, store: new FileLocalePreferenceStore(filePath) };
}

describe("FileLocalePreferenceStore", () => {
  it("defaults a missing file to system and persists only a supported preference", async () => {
    const { filePath, store } = await temporaryStore();
    expect(store.read()).toBe("system");

    await store.write("pt-BR");

    expect(store.read()).toBe("pt-BR");
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({
      version: 1,
      preference: "pt-BR",
    });
  });

  it("recovers from malformed, extended, unsupported, and oversized state", async () => {
    const { filePath, store } = await temporaryStore();
    await store.write("ru");

    await writeFile(filePath, "{");
    expect(store.read()).toBe("system");
    await writeFile(filePath, '{"version":1,"preference":"ar"}');
    expect(store.read()).toBe("system");
    await writeFile(filePath, '{"version":1,"preference":"en","extra":true}');
    expect(store.read()).toBe("system");
    await writeFile(filePath, "x".repeat(4 * 1024 + 1));
    expect(store.read()).toBe("system");
  });

  it("does not read through a symbolic link and refuses to overwrite one", async () => {
    const { directory, filePath, store } = await temporaryStore();
    const target = path.join(directory, "target.json");
    await writeFile(target, '{"version":1,"preference":"ko"}');
    await mkdir(path.dirname(filePath), { recursive: true });
    await symlink(target, filePath);

    expect(store.read()).toBe("system");
    await expect(store.write("fr")).rejects.toThrow("Refusing unsafe file path");
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({
      version: 1,
      preference: "ko",
    });
  });

  it("rejects unknown preferences before writing", async () => {
    const { store } = await temporaryStore();
    await expect(store.write("ar" as never)).rejects.toThrow(TypeError);
  });
});
