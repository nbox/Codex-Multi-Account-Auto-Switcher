import { accountId } from "@codex-switcher/core";
import { lstat, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openEncryptedCredentialVault, type VaultRandomSource } from "./encrypted-vault.js";
import { FileVaultDocumentStore } from "./file-vault-document-store.js";
import type { CredentialVault, MasterKeyProtector } from "./vault-types.js";

class TestKeyProtector implements MasterKeyProtector {
  public isAvailable(): boolean {
    return true;
  }

  public protect(masterKey: Uint8Array): Promise<Uint8Array> {
    return Promise.resolve(Uint8Array.from(masterKey, (byte) => byte ^ 0x5a));
  }

  public unprotect(protectedMasterKey: Uint8Array): Promise<Uint8Array> {
    return Promise.resolve(Uint8Array.from(protectedMasterKey, (byte) => byte ^ 0x5a));
  }
}

class TestRandom implements VaultRandomSource {
  #next = 1;

  public bytes(size: number): Uint8Array {
    return new Uint8Array(size).fill(this.#next++);
  }
}

describe("FileVaultDocumentStore", () => {
  let root = "";
  const vaults = new Set<CredentialVault>();

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-vault-"));
  });

  afterEach(async () => {
    await Promise.all([...vaults].map((vault) => vault.close()));
    vaults.clear();
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function openReady(store: FileVaultDocumentStore): Promise<CredentialVault> {
    const result = await openEncryptedCredentialVault({
      store,
      keyProtector: new TestKeyProtector(),
      random: new TestRandom(),
    });
    if (result.state !== "ready") throw new Error(`Expected ready, received ${result.state}`);
    vaults.add(result.vault);
    return result.vault;
  }

  it("persists and reloads only encrypted credentials through atomic private writes", async () => {
    const target = path.join(root, "data", "credentials.vault");
    const store = new FileVaultDocumentStore(target);
    const vault = await openReady(store);
    const id = accountId("018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e31");
    const credential = {
      accessToken: "file-store-access-token",
      refreshToken: "file-store-refresh-token",
      tokenVersion: 1,
    } as const;

    await vault.put(id, credential);
    await vault.close();

    const onDisk = await readFile(target, "utf8");
    expect(onDisk).not.toContain(credential.accessToken);
    expect(onDisk).not.toContain(credential.refreshToken);
    expect((await readdir(path.dirname(target))).filter((name) => name.endsWith(".tmp"))).toEqual(
      [],
    );
    if (process.platform !== "win32") {
      expect((await lstat(path.dirname(target))).mode & 0o777).toBe(0o700);
      expect((await lstat(target)).mode & 0o777).toBe(0o600);
    }

    const reopened = await openReady(store);
    await expect(reopened.get(id)).resolves.toEqual(credential);
  });

  it("distinguishes a missing document from malformed persisted data", async () => {
    const target = path.join(root, "credentials.vault");
    const store = new FileVaultDocumentStore(target);
    await expect(store.load()).resolves.toBeNull();

    await writeFile(target, "{not-json", { mode: 0o600 });
    const result = await openEncryptedCredentialVault({
      store,
      keyProtector: new TestKeyProtector(),
    });
    expect(result).toEqual({ state: "corrupt", reason: "invalid-document" });
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symbolic-link vault rather than reading its target",
    async () => {
      const target = path.join(root, "credentials.vault");
      const victim = path.join(root, "victim");
      await writeFile(victim, "{}", { mode: 0o600 });
      await symlink(victim, target);

      const result = await openEncryptedCredentialVault({
        store: new FileVaultDocumentStore(target),
        keyProtector: new TestKeyProtector(),
      });
      expect(result).toEqual({ state: "unavailable", reason: "persistence-unavailable" });
      await expect(readFile(victim, "utf8")).resolves.toBe("{}");
    },
  );

  it("rejects a relative vault path", async () => {
    await expect(new FileVaultDocumentStore("credentials.vault").load()).rejects.toThrow(
      "absolute path",
    );
  });
});
