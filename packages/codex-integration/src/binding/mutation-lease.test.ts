import {
  symlink,
  chmod,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ConfigurationMutationLeaseError,
  ConfigurationMutationLeaseManager,
} from "./mutation-lease.js";

const temporaryDirectories: string[] = [];

async function temporaryLeasePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "codex-switcher-mutation-lease-"));
  temporaryDirectories.push(directory);
  return join(directory, "integration-mutation.lock");
}

function manager(
  leasePath: string,
  owner: "desktop" | "codex-routerctl",
  overrides: Partial<ConstructorParameters<typeof ConfigurationMutationLeaseManager>[0]> = {},
): ConfigurationMutationLeaseManager {
  return new ConfigurationMutationLeaseManager({
    leasePath,
    owner,
    leaseTtlMs: 500,
    waitTimeoutMs: 250,
    pollIntervalMs: 10,
    ...overrides,
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe("ConfigurationMutationLeaseManager", () => {
  it("treats a dangling repair-journal symlink as present", async () => {
    const leasePath = await temporaryLeasePath();
    await symlink(
      "missing-target.json",
      join(leasePath, "..", "native-profile-repair.active.json"),
    );
    let caught: unknown;
    try {
      const lease = await manager(leasePath, "desktop").acquire({ operation: "connect" });
      await lease.release();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("Native profile repair");
  });
  it("blocks ordinary writers during an incomplete native profile repair", async () => {
    const leasePath = await temporaryLeasePath();
    const journal = join(leasePath, "..", "native-profile-repair.active.json");
    await writeFile(journal, "{}");
    for (const operation of [
      "connect",
      "disconnect",
      "repair",
      "session-retag",
      "session-restore",
      "storage-cleanup",
      "storage-restore",
      "storage-backup-delete",
    ] as const) {
      let caught: unknown;
      try {
        const lease = await manager(leasePath, "desktop").acquire({ operation });
        await lease.release();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain("Native profile repair");
    }
    const repair = await manager(leasePath, "codex-routerctl").acquire({
      operation: "native-profile-repair",
    });
    await repair.release();
    expect(await readFile(journal, "utf8")).toBe("{}");
  });

  it("serializes desktop and codex-routerctl mutations", async () => {
    const leasePath = await temporaryLeasePath();
    const desktop = manager(leasePath, "desktop");
    const recoveryCli = manager(leasePath, "codex-routerctl", {
      leasePath,
      owner: "codex-routerctl",
      leaseTtlMs: 500,
      waitTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });

    const desktopLease = await desktop.acquire({ operation: "connect" });
    let cliAcquired = false;
    const cliLeasePromise = recoveryCli.acquire({ operation: "disconnect" }).then((lease) => {
      cliAcquired = true;
      return lease;
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(cliAcquired).toBe(false);
    await desktopLease.release();

    const cliLease = await cliLeasePromise;
    expect(cliLease.metadata.owner).toBe("codex-routerctl");
    expect(cliLease.metadata.operation).toBe("disconnect");
    await cliLease.release();
  });

  it("writes only credential-free owner metadata with private POSIX permissions", async () => {
    const leasePath = await temporaryLeasePath();
    const lease = await manager(leasePath, "desktop").acquire({ operation: "repair" });
    const raw = await readFile(leasePath, "utf8");
    const metadata = JSON.parse(raw) as Record<string, unknown>;

    expect(Object.keys(metadata).sort()).toEqual([
      "acquiredAt",
      "expiresAt",
      "kind",
      "leaseId",
      "operation",
      "owner",
      "ownerInstanceId",
      "pid",
      "processStartedAt",
      "schemaVersion",
    ]);
    expect(raw).not.toMatch(/account|authorization|bearer|credential|email|refresh|secret|token/iu);
    if (process.platform !== "win32") {
      expect((await stat(leasePath)).mode & 0o777).toBe(0o600);
    }
    await lease.release();
  });

  it("recovers an expired lease and verifies its identity before removal", async () => {
    const leasePath = await temporaryLeasePath();
    const now = Date.now();
    await writeFile(
      leasePath,
      `${JSON.stringify({
        schemaVersion: 1,
        kind: "codex-configuration-mutation",
        leaseId: "expired-lease-id",
        ownerInstanceId: "crashed-instance",
        owner: "desktop",
        operation: "connect",
        pid: 99_999,
        processStartedAt: now - 20_000,
        acquiredAt: now - 10_000,
        expiresAt: now - 5_000,
      })}\n`,
      { encoding: "utf8", mode: 0o600 },
    );

    const lease = await manager(leasePath, "codex-routerctl").acquire({
      operation: "repair",
    });
    expect(lease.metadata.leaseId).not.toBe("expired-lease-id");
    expect(lease.metadata.owner).toBe("codex-routerctl");
    expect(await readFile(leasePath, "utf8")).toContain(lease.metadata.leaseId);
    await lease.release();
  });

  it("does not steal a fresh malformed lease but recovers it after a bounded grace period", async () => {
    const leasePath = await temporaryLeasePath();
    await writeFile(leasePath, "{partial", { encoding: "utf8", mode: 0o600 });

    await expect(
      manager(leasePath, "desktop", {
        leasePath,
        owner: "desktop",
        leaseTtlMs: 500,
        waitTimeoutMs: 40,
        pollIntervalMs: 10,
      }).acquire({ operation: "connect" }),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(await readFile(leasePath, "utf8")).toBe("{partial");

    const old = new Date(Date.now() - 2_000);
    await utimes(leasePath, old, old);
    const recovered = await manager(leasePath, "desktop").acquire({ operation: "connect" });
    expect(recovered.metadata.operation).toBe("connect");
    await recovered.release();
  });

  it("refuses to delete a replacement lease during release", async () => {
    const leasePath = await temporaryLeasePath();
    const lease = await manager(leasePath, "desktop").acquire({ operation: "connect" });
    const replacement = {
      ...lease.metadata,
      leaseId: "replacement-lease-id",
      ownerInstanceId: "replacement-instance",
      owner: "codex-routerctl",
      operation: "disconnect",
    } as const;
    await writeFile(leasePath, `${JSON.stringify(replacement)}\n`, "utf8");

    await expect(lease.release()).rejects.toMatchObject({ code: "lease-lost" });
    expect(await readFile(leasePath, "utf8")).toContain("replacement-lease-id");
  });

  it("renews a live lease so a waiter cannot treat it as stale", async () => {
    const leasePath = await temporaryLeasePath();
    const owner = manager(leasePath, "desktop", {
      leasePath,
      owner: "desktop",
      leaseTtlMs: 500,
      waitTimeoutMs: 100,
      pollIntervalMs: 10,
    });
    const waiter = manager(leasePath, "codex-routerctl", {
      leasePath,
      owner: "codex-routerctl",
      leaseTtlMs: 500,
      waitTimeoutMs: 180,
      pollIntervalMs: 10,
    });
    const lease = await owner.acquire({ operation: "connect" });
    const firstExpiry = lease.metadata.expiresAt;

    await new Promise((resolve) => setTimeout(resolve, 230));
    await lease.assertOwned();
    expect(lease.metadata.expiresAt).toBeGreaterThan(firstExpiry);
    await expect(waiter.acquire({ operation: "repair" })).rejects.toMatchObject({
      code: "timeout",
    });
    await lease.release();
  });

  it("waits for an in-flight renewal before ownership checks and release", async () => {
    const leasePath = await temporaryLeasePath();
    let intervalCallback: (() => void) | undefined;
    let markTruncated!: () => void;
    let allowWrite!: () => void;
    const truncated = new Promise<void>((resolve) => {
      markTruncated = resolve;
    });
    const writeGate = new Promise<void>((resolve) => {
      allowWrite = resolve;
    });
    const lease = await manager(leasePath, "desktop", {
      fileSystem: {
        open: async (target, flags, mode) => {
          const handle = await open(target, flags, mode);
          if (flags !== "r+") return handle;
          return {
            readFile: (options) => handle.readFile(options),
            writeFile: (data, options) => handle.writeFile(data, options),
            write: async (buffer, position, encoding) => {
              await writeGate;
              return handle.write(buffer, position, encoding);
            },
            truncate: async (length) => {
              await handle.truncate(length);
              markTruncated();
            },
            sync: () => handle.sync(),
            close: () => handle.close(),
          };
        },
      },
      runtime: {
        setInterval: (callback) => {
          intervalCallback = callback;
          return { unref: () => undefined } as unknown as ReturnType<typeof setInterval>;
        },
        clearInterval: () => undefined,
      },
    }).acquire({ operation: "connect" });
    intervalCallback?.();
    await truncated;

    let released = false;
    const release = lease.release().then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    allowWrite();
    await release;
    await expect(readFile(leasePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("honors cancellation and bounded timeout without bypassing the lease", async () => {
    const leasePath = await temporaryLeasePath();
    const owner = await manager(leasePath, "desktop").acquire({ operation: "connect" });
    const controller = new AbortController();
    const waiting = manager(leasePath, "codex-routerctl", {
      leasePath,
      owner: "codex-routerctl",
      leaseTtlMs: 500,
      waitTimeoutMs: 1_000,
      pollIntervalMs: 10,
    }).acquire({ operation: "repair", signal: controller.signal });
    controller.abort();

    await expect(waiting).rejects.toMatchObject({ code: "aborted" });
    await owner.release();
  });

  it("fails closed on invalid paths and inaccessible lease files", async () => {
    expect(
      () =>
        new ConfigurationMutationLeaseManager({
          leasePath: "relative.lock",
          owner: "desktop",
        }),
    ).toThrow(ConfigurationMutationLeaseError);

    if (process.platform !== "win32") {
      const leasePath = await temporaryLeasePath();
      await writeFile(leasePath, "occupied", "utf8");
      await chmod(leasePath, 0o000);
      try {
        await expect(
          manager(leasePath, "desktop", {
            leasePath,
            owner: "desktop",
            leaseTtlMs: 500,
            waitTimeoutMs: 20,
            pollIntervalMs: 10,
          }).acquire({ operation: "connect" }),
        ).rejects.toBeInstanceOf(ConfigurationMutationLeaseError);
      } finally {
        await chmod(leasePath, 0o600);
      }
    }
  });
});
