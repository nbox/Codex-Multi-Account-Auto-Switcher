import { accountId } from "@codex-switcher/core";

import { afterEach, describe, expect, it } from "vitest";

import { openEncryptedCredentialVault, type VaultRandomSource } from "./encrypted-vault.js";
import type { CredentialVault, MasterKeyProtector, OAuthCredentialSecret } from "./vault-types.js";
import type { VaultDocument, VaultDocumentStore } from "./vault-document.js";

const ACCOUNT_A = accountId("018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e31");
const ACCOUNT_B = accountId("018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e32");
const CREDENTIAL: OAuthCredentialSecret = {
  accessToken: "access-token-test-value",
  refreshToken: "refresh-token-test-value",
  idToken: "id-token-test-value",
  expiresAt: "2026-07-21T12:00:00.000Z",
  accountId: "upstream-account",
  workspaceId: "workspace-1",
  tokenVersion: 1,
};

class MemoryVaultStore implements VaultDocumentStore {
  public document: VaultDocument | null = null;
  public failLoad = false;
  public failSave = false;
  public loadCount = 0;

  public load(): Promise<unknown> {
    this.loadCount += 1;
    if (this.failLoad) return Promise.reject(new Error("storage unavailable"));
    return Promise.resolve(this.document === null ? null : structuredClone(this.document));
  }

  public save(document: VaultDocument): Promise<void> {
    if (this.failSave) return Promise.reject(new Error("storage unavailable"));
    this.document = structuredClone(document);
    return Promise.resolve();
  }
}

class FakeKeyProtector implements MasterKeyProtector {
  public available = true;
  public failProtect = false;
  public failUnprotect = false;

  public constructor(private readonly mask = 0x5a) {}

  public isAvailable(): boolean {
    return this.available;
  }

  public protect(masterKey: Uint8Array): Promise<Uint8Array> {
    if (this.failProtect) return Promise.reject(new Error("protector unavailable"));
    return Promise.resolve(Uint8Array.from(masterKey, (byte) => byte ^ this.mask));
  }

  public unprotect(protectedMasterKey: Uint8Array): Promise<Uint8Array> {
    if (this.failUnprotect) return Promise.reject(new Error("protector unavailable"));
    return Promise.resolve(Uint8Array.from(protectedMasterKey, (byte) => byte ^ this.mask));
  }
}

class DeterministicRandom implements VaultRandomSource {
  #next = 1;

  public bytes(size: number): Uint8Array {
    return new Uint8Array(size).fill(this.#next++);
  }
}

const openVaults = new Set<CredentialVault>();

async function openReady(
  store: MemoryVaultStore,
  protector = new FakeKeyProtector(),
): Promise<CredentialVault> {
  const result = await openEncryptedCredentialVault({
    store,
    keyProtector: protector,
    random: new DeterministicRandom(),
  });
  if (result.state !== "ready") {
    throw new Error(`Expected ready vault, received ${result.state}`);
  }
  openVaults.add(result.vault);
  return result.vault;
}

function mutateBase64(value: string): string {
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0) throw new Error("Expected non-empty encrypted data");
  bytes[0] = (bytes[0] ?? 0) ^ 1;
  return bytes.toString("base64");
}

afterEach(async () => {
  await Promise.all([...openVaults].map((vault) => vault.close()));
  openVaults.clear();
});

describe("encrypted credential vault", () => {
  it("protects the master key and persists only authenticated ciphertext", async () => {
    const store = new MemoryVaultStore();
    const protector = new FakeKeyProtector();
    const vault = await openReady(store, protector);

    await vault.put(ACCOUNT_A, CREDENTIAL);
    await expect(vault.get(ACCOUNT_A)).resolves.toEqual(CREDENTIAL);
    expect(vault.has(ACCOUNT_A)).toBe(true);

    const persisted = JSON.stringify(store.document);
    expect(persisted).not.toContain(CREDENTIAL.accessToken);
    expect(persisted).not.toContain(CREDENTIAL.refreshToken);
    expect(persisted).not.toContain(CREDENTIAL.idToken);

    await vault.close();
    const reopened = await openReady(store, protector);
    await expect(reopened.get(ACCOUNT_A)).resolves.toEqual(CREDENTIAL);
  });

  it("serializes concurrent updates without losing a credential", async () => {
    const store = new MemoryVaultStore();
    const vault = await openReady(store);

    await Promise.all([
      vault.put(ACCOUNT_A, CREDENTIAL),
      vault.put(ACCOUNT_B, { ...CREDENTIAL, accessToken: "second-access-token" }),
    ]);

    await expect(vault.get(ACCOUNT_A)).resolves.toEqual(CREDENTIAL);
    await expect(vault.get(ACCOUNT_B)).resolves.toMatchObject({
      accessToken: "second-access-token",
    });
    expect(Object.keys(store.document?.records ?? {})).toHaveLength(2);
  });

  it("does not overwrite a newer concurrent put with a stale conditional write", async () => {
    const store = new MemoryVaultStore();
    const vault = await openReady(store);
    await vault.put(ACCOUNT_A, CREDENTIAL);

    const newer = { ...CREDENTIAL, accessToken: "newer-access-token", tokenVersion: 2 };
    const staleReplacement = { ...CREDENTIAL, accessToken: "stale-access-token" };
    const newerPut = vault.put(ACCOUNT_A, newer);
    const staleWrite = vault.putIfUnchanged(ACCOUNT_A, CREDENTIAL, staleReplacement);

    await expect(newerPut).resolves.toBeUndefined();
    await expect(staleWrite).resolves.toBe(false);
    await expect(vault.get(ACCOUNT_A)).resolves.toEqual(newer);
  });

  it.each([
    ["access token", { accessToken: "changed-access-token" }],
    ["refresh token", { refreshToken: "changed-refresh-token" }],
    ["ID token", { idToken: "changed-id-token" }],
    ["expiry", { expiresAt: "2026-07-22T12:00:00.000Z" }],
    ["provider account ID", { accountId: "changed-upstream-account" }],
    ["workspace ID", { workspaceId: "changed-workspace" }],
    ["token version", { tokenVersion: 2 }],
  ] as const)("compares the full persisted credential, including %s", async (_field, change) => {
    const store = new MemoryVaultStore();
    const vault = await openReady(store);
    const current = { ...CREDENTIAL, ...change };
    await vault.put(ACCOUNT_A, current);
    const originalEnvelope = store.document?.records[ACCOUNT_A];

    await expect(
      vault.putIfUnchanged(ACCOUNT_A, CREDENTIAL, {
        ...CREDENTIAL,
        accessToken: "replacement-access-token",
      }),
    ).resolves.toBe(false);
    await expect(vault.get(ACCOUNT_A)).resolves.toEqual(current);
    expect(store.document?.records[ACCOUNT_A]).toEqual(originalEnvelope);
  });

  it("snapshots both conditional-write inputs before waiting for an earlier write", async () => {
    const vault = await openReady(new MemoryVaultStore());
    await vault.put(ACCOUNT_A, CREDENTIAL);
    const expected = { ...CREDENTIAL };
    const next = { ...CREDENTIAL, accessToken: "replacement-access-token" };

    const otherWrite = vault.put(ACCOUNT_B, CREDENTIAL);
    const conditionalWrite = vault.putIfUnchanged(ACCOUNT_A, expected, next);
    expected.accessToken = "mutated-expected-token";
    next.accessToken = "mutated-replacement-token";

    await otherWrite;
    await expect(conditionalWrite).resolves.toBe(true);
    await expect(vault.get(ACCOUNT_A)).resolves.toEqual({
      ...CREDENTIAL,
      accessToken: "replacement-access-token",
    });
  });

  it("returns false without writing when a conditional-write record is missing", async () => {
    const store = new MemoryVaultStore();
    const vault = await openReady(store);
    const originalDocument = structuredClone(store.document);

    await expect(vault.putIfUnchanged(ACCOUNT_A, CREDENTIAL, CREDENTIAL)).resolves.toBe(false);
    expect(store.document).toEqual(originalDocument);
  });

  it("rejects invalid conditional-write inputs", async () => {
    const vault = await openReady(new MemoryVaultStore());
    await vault.put(ACCOUNT_A, CREDENTIAL);

    await expect(
      vault.putIfUnchanged(ACCOUNT_A, { ...CREDENTIAL, tokenVersion: 0 }, CREDENTIAL),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIAL" });
    await expect(
      vault.putIfUnchanged(ACCOUNT_A, CREDENTIAL, { ...CREDENTIAL, accessToken: "" }),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIAL" });
    await expect(vault.get(ACCOUNT_A)).resolves.toEqual(CREDENTIAL);
  });

  it("does not mutate committed state when persistence fails", async () => {
    const store = new MemoryVaultStore();
    const vault = await openReady(store);
    await vault.put(ACCOUNT_A, CREDENTIAL);

    store.failSave = true;
    await expect(vault.put(ACCOUNT_B, CREDENTIAL)).rejects.toMatchObject({
      code: "PERSISTENCE_UNAVAILABLE",
    });
    expect(vault.has(ACCOUNT_A)).toBe(true);
    expect(vault.has(ACCOUNT_B)).toBe(false);

    store.failSave = false;
    await expect(vault.remove(ACCOUNT_A)).resolves.toBe(true);
    await expect(vault.remove(ACCOUNT_A)).resolves.toBe(false);
  });

  it("detects record tampering through AES-GCM authentication", async () => {
    const store = new MemoryVaultStore();
    const vault = await openReady(store);
    await vault.put(ACCOUNT_A, CREDENTIAL);
    const document = store.document;
    const envelope = document?.records[ACCOUNT_A];
    if (document === null || document === undefined || envelope === undefined) {
      throw new Error("Expected persisted credential record");
    }
    store.document = {
      ...document,
      records: {
        ...document.records,
        [ACCOUNT_A]: { ...envelope, ciphertext: mutateBase64(envelope.ciphertext) },
      },
    };

    await vault.close();
    const reopened = await openReady(store);
    await expect(reopened.get(ACCOUNT_A)).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
  });

  it("fails closed when the key check is tampered or a different key is returned", async () => {
    const store = new MemoryVaultStore();
    const protector = new FakeKeyProtector();
    const vault = await openReady(store, protector);
    await vault.close();

    const wrongKeyResult = await openEncryptedCredentialVault({
      store,
      keyProtector: new FakeKeyProtector(0x2a),
    });
    expect(wrongKeyResult).toEqual({ state: "corrupt", reason: "key-verification-failed" });

    const document = store.document;
    if (document === null) throw new Error("Expected vault document");
    store.document = {
      ...document,
      keyCheck: {
        ...document.keyCheck,
        authTag: mutateBase64(document.keyCheck.authTag),
      },
    };
    const tamperedResult = await openEncryptedCredentialVault({ store, keyProtector: protector });
    expect(tamperedResult).toEqual({
      state: "corrupt",
      reason: "key-verification-failed",
    });
  });

  it("returns explicit locked, corrupt, and unavailable recovery states", async () => {
    const unavailableProtector = new FakeKeyProtector();
    unavailableProtector.available = false;
    const unopenedStore = new MemoryVaultStore();
    await expect(
      openEncryptedCredentialVault({
        store: unopenedStore,
        keyProtector: unavailableProtector,
      }),
    ).resolves.toEqual({ state: "locked", reason: "key-protection-unavailable" });
    expect(unopenedStore.loadCount).toBe(0);

    const failingProtector = new FakeKeyProtector();
    failingProtector.failProtect = true;
    await expect(
      openEncryptedCredentialVault({
        store: new MemoryVaultStore(),
        keyProtector: failingProtector,
        random: new DeterministicRandom(),
      }),
    ).resolves.toEqual({ state: "locked", reason: "master-key-protect-failed" });

    const invalidStore = new MemoryVaultStore();
    invalidStore.document = { schemaVersion: 1 } as unknown as VaultDocument;
    await expect(
      openEncryptedCredentialVault({ store: invalidStore, keyProtector: new FakeKeyProtector() }),
    ).resolves.toEqual({ state: "corrupt", reason: "invalid-document" });

    const failedLoadStore = new MemoryVaultStore();
    failedLoadStore.failLoad = true;
    await expect(
      openEncryptedCredentialVault({
        store: failedLoadStore,
        keyProtector: new FakeKeyProtector(),
      }),
    ).resolves.toEqual({ state: "unavailable", reason: "persistence-unavailable" });

    const failedSaveStore = new MemoryVaultStore();
    failedSaveStore.failSave = true;
    await expect(
      openEncryptedCredentialVault({
        store: failedSaveStore,
        keyProtector: new FakeKeyProtector(),
        random: new DeterministicRandom(),
      }),
    ).resolves.toEqual({ state: "unavailable", reason: "persistence-unavailable" });
  });

  it("rejects malformed credentials and all operations after close", async () => {
    const vault = await openReady(new MemoryVaultStore());
    await expect(vault.put(ACCOUNT_A, { ...CREDENTIAL, tokenVersion: 0 })).rejects.toMatchObject({
      code: "INVALID_CREDENTIAL",
    });

    await vault.close();
    expect(() => vault.has(ACCOUNT_A)).toThrow("Credential vault is closed");
    await expect(vault.get(ACCOUNT_A)).rejects.toThrow("Credential vault is closed");
  });
});
