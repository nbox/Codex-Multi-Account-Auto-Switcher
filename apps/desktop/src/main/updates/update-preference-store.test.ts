import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { FileUpdatePreferenceStore } from "./update-preference-store.js";

describe("FileUpdatePreferenceStore", () => {
  it("defaults to showing updates and persists both choices", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-update-preferences-"));
    const filePath = path.join(directory, "preferences.json");
    const store = new FileUpdatePreferenceStore(filePath);

    expect(store.read()).toEqual({ skippedVersion: null, updatesDisabled: false });
    await store.write({ skippedVersion: "0.2.0", updatesDisabled: true });
    expect(new FileUpdatePreferenceStore(filePath).read()).toEqual({
      skippedVersion: "0.2.0",
      updatesDisabled: true,
    });
  });

  it("fails closed for malformed preference files", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-update-preferences-"));
    const filePath = path.join(directory, "preferences.json");
    await writeFile(filePath, JSON.stringify({ version: 2, skippedVersion: "0.2.0" }));

    expect(new FileUpdatePreferenceStore(filePath).read()).toEqual({
      skippedVersion: null,
      updatesDisabled: false,
    });
  });
});
