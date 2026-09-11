import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  DETAILED_LOGGING_DURATION_MS,
  DetailedLoggingController,
} from "./detailed-logging-controller.js";

const directories: string[] = [];
const NOW = new Date("2026-09-08T09:00:00.000Z");

async function temporaryFile(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "codex-detailed-logging-"));
  directories.push(directory);
  return path.join(directory, "nested", "preferences.json");
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("DetailedLoggingController", () => {
  it("is disabled by default and persists a private 24-hour opt-in", async () => {
    const filePath = await temporaryFile();
    const controller = new DetailedLoggingController(filePath, "darwin", () => NOW);

    expect(controller.status()).toEqual({ enabled: false, expiresAt: null });
    await expect(controller.setEnabled(true)).resolves.toEqual({
      enabled: true,
      expiresAt: new Date(NOW.getTime() + DETAILED_LOGGING_DURATION_MS).toISOString(),
    });
    expect(controller.isEnabled()).toBe(true);
    expect((await lstat(filePath)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({
      version: 1,
      expiresAt: "2026-09-09T09:00:00.000Z",
    });

    await expect(controller.setEnabled(false)).resolves.toEqual({
      enabled: false,
      expiresAt: null,
    });
    expect(controller.isEnabled()).toBe(false);
  });

  it("fails closed after expiry or for malformed and symbolic-link files", async () => {
    const filePath = await temporaryFile();
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify({ version: 1, expiresAt: "2026-09-08T08:59:59Z" }));
    const controller = new DetailedLoggingController(filePath, "darwin", () => NOW);
    expect(controller.status()).toEqual({ enabled: false, expiresAt: null });

    await writeFile(filePath, "not-json");
    expect(controller.status()).toEqual({ enabled: false, expiresAt: null });

    const target = path.join(path.dirname(path.dirname(filePath)), "target.json");
    await writeFile(target, JSON.stringify({ version: 1, expiresAt: "2026-09-09T09:00:00Z" }));
    await rm(filePath);
    await symlink(target, filePath);
    expect(controller.status()).toEqual({ enabled: false, expiresAt: null });
  });
});
