import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { atomicWriteFile, UnsafeFilePathError } from "./atomic-file.js";
import { FileRetryAbortedError } from "./retry.js";
import { tempPathFor, type TempPathRuntime } from "./temp-path.js";

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

const deterministicRuntime: TempPathRuntime = {
  processId: 42,
  now: () => 1_721_526_400_000,
  randomBytes: () => Uint8Array.from([0xde, 0xad, 0xbe, 0xef]),
};

describe("atomicWriteFile", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-atomic-"));
  });

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("fsyncs and atomically replaces a private file without leaving staging artifacts", async () => {
    const directory = path.join(root, "private");
    const target = path.join(directory, "credentials.vault");

    await atomicWriteFile(target, "old", { tempPathRuntime: deterministicRuntime });
    await atomicWriteFile(target, "new", { tempPathRuntime: deterministicRuntime });

    await expect(readFile(target, "utf8")).resolves.toBe("new");
    expect((await readdir(directory)).filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
    if (process.platform !== "win32") {
      expect((await lstat(directory)).mode & 0o777).toBe(0o700);
      expect((await lstat(target)).mode & 0o777).toBe(0o600);
    }
  });

  it("retries Windows-like destination locks and commits exactly once", async () => {
    const target = path.join(root, "credentials.vault");
    await writeFile(target, "old", { mode: 0o600 });
    let attempts = 0;
    const renameWithLocks = vi.fn(async (source: string, destination: string) => {
      attempts += 1;
      if (attempts < 3) throw errno(attempts === 1 ? "EPERM" : "EBUSY");
      await rename(source, destination);
    });

    await atomicWriteFile(target, "new", {
      fileSystem: { rename: renameWithLocks },
      retry: { random: () => 0, sleep: () => Promise.resolve() },
      tempPathRuntime: deterministicRuntime,
    });

    expect(renameWithLocks).toHaveBeenCalledTimes(3);
    await expect(readFile(target, "utf8")).resolves.toBe("new");
  });

  it("preserves the previous valid file when every rename attempt fails", async () => {
    const target = path.join(root, "credentials.vault");
    await writeFile(target, "old", { mode: 0o600 });

    await expect(
      atomicWriteFile(target, "new", {
        fileSystem: {
          rename: () => Promise.reject(errno("EBUSY")),
        },
        retry: { random: () => 0, sleep: () => Promise.resolve() },
        tempPathRuntime: deterministicRuntime,
      }),
    ).rejects.toMatchObject({ code: "EBUSY" });

    await expect(readFile(target, "utf8")).resolves.toBe("old");
    expect((await readdir(root)).filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
  });

  it("aborts a pending retry and still removes its owned temporary file", async () => {
    const target = path.join(root, "credentials.vault");
    const controller = new AbortController();

    await expect(
      atomicWriteFile(target, "new", {
        fileSystem: { rename: () => Promise.reject(errno("EBUSY")) },
        signal: controller.signal,
        retry: {
          random: () => 0,
          sleep: () => {
            controller.abort();
            return Promise.reject(new FileRetryAbortedError());
          },
        },
        tempPathRuntime: deterministicRuntime,
      }),
    ).rejects.toBeInstanceOf(FileRetryAbortedError);

    await expect(readdir(root)).resolves.not.toContain(
      path.basename(tempPathFor(target, deterministicRuntime)),
    );
  });

  it("never removes a colliding temporary path that it did not create", async () => {
    const target = path.join(root, "credentials.vault");
    const temporary = tempPathFor(target, deterministicRuntime);
    await writeFile(temporary, "foreign", { mode: 0o600 });

    await expect(
      atomicWriteFile(target, "new", { tempPathRuntime: deterministicRuntime }),
    ).rejects.toMatchObject({ code: "EEXIST" });
    await expect(readFile(temporary, "utf8")).resolves.toBe("foreign");
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symbolic-link destination instead of following it",
    async () => {
      const victim = path.join(root, "victim");
      const target = path.join(root, "credentials.vault");
      await writeFile(victim, "do-not-touch");
      await symlink(victim, target);

      await expect(atomicWriteFile(target, "new")).rejects.toBeInstanceOf(UnsafeFilePathError);
      await expect(readFile(victim, "utf8")).resolves.toBe("do-not-touch");
    },
  );

  it.skipIf(process.platform === "win32")("surfaces permission-hardening failures", async () => {
    const target = path.join(root, "private", "credentials.vault");
    await expect(
      atomicWriteFile(target, "new", {
        fileSystem: { chmod: () => Promise.reject(errno("EACCES")) },
        retry: { random: () => 0, sleep: () => Promise.resolve() },
      }),
    ).rejects.toMatchObject({ code: "EACCES" });
  });

  it("rejects relative and filesystem-root targets", async () => {
    await expect(atomicWriteFile("relative.vault", "new")).rejects.toBeInstanceOf(
      UnsafeFilePathError,
    );
    await expect(atomicWriteFile(path.parse(root).root, "new")).rejects.toBeInstanceOf(
      UnsafeFilePathError,
    );
  });
});
