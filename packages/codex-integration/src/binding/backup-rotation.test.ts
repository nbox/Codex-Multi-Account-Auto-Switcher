import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CodexBackupRotation, CodexBackupRotationError } from "./backup-rotation.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "codex-switcher-backup-rotation-"));
  temporaryDirectories.push(directory);
  return join(directory, "backups");
}

function backup(createdAt: number, content = 'model_provider = "openai"\n') {
  return {
    version: 1 as const,
    configPath: "/Users/test/.codex/config.toml",
    existed: true,
    content,
    contentHash: createHash("sha256").update(content).digest("hex"),
    createdAt,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe("CodexBackupRotation", () => {
  it("creates a private timestamped backup with no secret in its filename", async () => {
    const directory = await temporaryDirectory();
    const rotation = new CodexBackupRotation({
      directory,
      randomId: () => "archive-id-0001",
    });
    const source = backup(1_784_677_200_000, 'model_provider = "custom"\napi_key = "private"\n');

    const target = await rotation.create(source);

    expect(target).toBe(join(directory, "codex-config-1784677200000-archive-id-0001.json"));
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual(source);
    expect(target).not.toContain("private");
    if (process.platform !== "win32") {
      expect((await stat(directory)).mode & 0o777).toBe(0o700);
      expect((await stat(target)).mode & 0o777).toBe(0o600);
    }
  });

  it("retains only the newest bounded history and leaves unrelated files untouched", async () => {
    const directory = await temporaryDirectory();
    let id = 0;
    const rotation = new CodexBackupRotation({
      directory,
      maxEntries: 3,
      randomId: () => `archive-id-${String(++id).padStart(4, "0")}`,
    });
    for (const createdAt of [100, 200, 300, 400, 500]) {
      await rotation.create(backup(createdAt, `# ${String(createdAt)}\n`));
    }
    await writeFile(join(directory, "user-file.json"), "keep", "utf8");

    await rotation.prune();

    expect((await readdir(directory)).sort()).toEqual([
      "codex-config-300-archive-id-0003.json",
      "codex-config-400-archive-id-0004.json",
      "codex-config-500-archive-id-0005.json",
      "user-file.json",
    ]);
  });

  it("ignores symbolic/unknown directory entries and retries transient Windows unlink errors", async () => {
    const directory = await temporaryDirectory();
    let attempts = 0;
    const unlink = vi.fn(() => {
      attempts += 1;
      if (attempts < 3) {
        return Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" }));
      }
      return Promise.resolve();
    });
    const regular = (name: string) => ({
      name,
      isFile: () => true,
      isSymbolicLink: () => false,
    });
    const rotation = new CodexBackupRotation({
      directory,
      maxEntries: 1,
      fileSystem: {
        readdir: () =>
          Promise.resolve([
            regular("codex-config-100-old.json"),
            regular("codex-config-200-new.json"),
            {
              name: "codex-config-050-link.json",
              isFile: () => true,
              isSymbolicLink: () => true,
            },
          ]),
        unlink,
      },
    });

    await rotation.prune();

    expect(unlink).toHaveBeenCalledTimes(3);
    expect(unlink).toHaveBeenLastCalledWith(join(directory, "codex-config-100-old.json"));
  });

  it("rejects unsafe directories, identifiers and retention limits", async () => {
    expect(() => new CodexBackupRotation({ directory: "relative" })).toThrow(
      CodexBackupRotationError,
    );
    expect(
      () => new CodexBackupRotation({ directory: "/private/tmp/safe", maxEntries: 0 }),
    ).toThrow("between 1 and 100");
    const directory = await temporaryDirectory();
    const rotation = new CodexBackupRotation({ directory, randomId: () => "../escape" });
    await expect(rotation.create(backup(1))).rejects.toThrow("identifier is unsafe");
  });
});
