import {
  accountId,
  type AccountId,
  type AccountRepository,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";
import type { CredentialVault, OAuthCredentialSecret } from "@codex-switcher/storage";
import { atomicWriteFile } from "@codex-switcher/platform-node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NativeAuthModeManager, type NativeAuthSecureStorage } from "./native-auth-mode.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000071");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000072");
const tempDirectories: string[] = [];

function account(id: AccountId): ManagedAccount {
  return {
    id,
    email: `${id}@example.com`,
    normalizedEmail: `${id}@example.com`,
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    createdAt: "2026-07-26T00:00:00.000Z",
    updatedAt: "2026-07-26T00:00:00.000Z",
  };
}

function accounts(): AccountRepository {
  const records = new Map<AccountId, ManagedAccount>([
    [ACCOUNT_A, account(ACCOUNT_A)],
    [ACCOUNT_B, account(ACCOUNT_B)],
  ]);
  return {
    list: () => Promise.resolve([...records.values()].map((entity) => ({ entity, revision: 0 }))),
    findById: (id) =>
      Promise.resolve(
        records.has(id)
          ? ({ entity: records.get(id), revision: 0 } as VersionedEntity<ManagedAccount>)
          : null,
      ),
    findByNormalizedEmail: () => Promise.resolve(null),
    create: () => Promise.reject(new Error("not used")),
    update: () => Promise.reject(new Error("not used")),
    remove: () => Promise.reject(new Error("not used")),
  };
}

function credential(providerAccountId: string, suffix: string): OAuthCredentialSecret {
  return {
    accessToken: `access.${suffix}.token`,
    refreshToken: `refresh-${suffix}`,
    idToken: `id-${suffix}`,
    accountId: providerAccountId,
    expiresAt: "2026-07-27T00:00:00.000Z",
    tokenVersion: 1,
  };
}

function auth(providerAccountId: string, suffix: string): string {
  return `${JSON.stringify({
    OPENAI_API_KEY: null,
    auth_mode: "chatgpt",
    last_refresh: "2026-07-26T00:00:00.000Z",
    tokens: {
      access_token: `access.${suffix}.token`,
      refresh_token: `refresh-${suffix}`,
      id_token: `id-${suffix}`,
      account_id: providerAccountId,
    },
  })}\n`;
}

const secureStorage: NativeAuthSecureStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(value, "utf8"),
  decryptString: (value) => value.toString("utf8"),
};

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

describe("NativeAuthModeManager", () => {
  it("backs up native auth, synchronizes rotation and restores exact original bytes", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-mode-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    const original = auth("native-original", "original");
    await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, credential("provider-a", "a")],
      [ACCOUNT_B, credential("provider-b", "b")],
    ]);
    const vault: CredentialVault = {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    const background = { pause: vi.fn().mockResolvedValue(undefined), resume: vi.fn() };
    const reconcileAccount = vi.fn().mockResolvedValue("updated" as const);
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background,
      metadata: { reconcileAccount },
      secureStorage,
      platform: "darwin",
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });

    await manager.activateAccountWhileStopped(ACCOUNT_A);
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-a" },
    });
    const persistedModeState = await fs.readFile(
      path.join(dataDirectory, "native-auth-mode.json"),
      "utf8",
    );
    expect(persistedModeState).not.toContain("access.original.token");
    expect(persistedModeState).not.toContain("refresh-original");
    expect(persistedModeState).not.toContain("access.a.token");
    expect(persistedModeState).not.toContain("refresh-a");
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated"), {
      mode: 0o600,
    });
    await manager.activateAccountWhileStopped(ACCOUNT_B);
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-rotated");
    expect(reconcileAccount).toHaveBeenCalledWith(
      ACCOUNT_A,
      expect.objectContaining({
        accountId: "provider-a",
        accessToken: "access.rotated.token",
        idToken: "id-rotated",
      }),
    );
    await manager.restoreAutomaticWhileStopped();

    await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(original);
    await expect(manager.status()).resolves.toMatchObject({
      mode: "automatic-router",
      activeAccountId: null,
    });
    expect(background.pause).toHaveBeenCalledTimes(2);
    expect(background.resume).toHaveBeenCalledOnce();
  });

  it("installs a newly authorized active credential without restoring the stale native token", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-reauthorized-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    const original = auth("native-original", "original");
    await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, credential("provider-a", "expired")],
    ]);
    const vault: CredentialVault = {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: { pause: vi.fn().mockResolvedValue(undefined), resume: vi.fn() },
      secureStorage,
      platform: "darwin",
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    values.set(ACCOUNT_A, credential("provider-a", "fresh-oauth"));

    await expect(manager.replaceAuthorizedActiveCredentialWhileStopped(ACCOUNT_A)).resolves.toBe(
      true,
    );
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: {
        account_id: "provider-a",
        refresh_token: "refresh-fresh-oauth",
      },
    });
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-fresh-oauth");
    await manager.restoreAutomaticWhileStopped();
    await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(original);
  });

  it("recovers a logged-out native auth file after explicit reauthorization", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-logged-out-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
      mode: 0o600,
    });
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, credential("provider-a", "expired")],
    ]);
    const vault: CredentialVault = {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: { pause: vi.fn().mockResolvedValue(undefined), resume: vi.fn() },
      secureStorage,
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.unlink(path.join(codexHome, "auth.json"));
    values.set(ACCOUNT_A, credential("provider-a", "fresh-oauth"));

    await expect(manager.replaceAuthorizedActiveCredentialWhileStopped(ACCOUNT_A)).resolves.toBe(
      true,
    );
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-a", refresh_token: "refresh-fresh-oauth" },
    });
  });

  it("fails closed for keyring ownership without changing auth", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-keyring-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    const original = auth("native-original", "original");
    await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
    await fs.writeFile(
      path.join(codexHome, "config.toml"),
      'cli_auth_credentials_store = "keyring"\n',
    );
    const vault: CredentialVault = {
      has: () => true,
      get: () => Promise.resolve(credential("provider-a", "a")),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: { pause: () => Promise.resolve(), resume: () => undefined },
      secureStorage,
      platform: "darwin",
    });

    await expect(manager.activateAccountWhileStopped(ACCOUNT_A)).rejects.toMatchObject({
      code: "credential-store-unsupported",
    });
    await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(original);
  });

  it("recognizes literal-string keyring ownership and malformed duplicate settings", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-config-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    const original = auth("native-original", "original");
    await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
    const vault: CredentialVault = {
      has: () => true,
      get: () => Promise.resolve(credential("provider-a", "a")),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
    const open = () =>
      NativeAuthModeManager.open({
        dataDirectory,
        codexHome,
        accounts: accounts(),
        vault,
        background: { pause: () => Promise.resolve(), resume: () => undefined },
        secureStorage,
        platform: "darwin",
      });

    await fs.writeFile(
      path.join(codexHome, "config.toml"),
      "cli_auth_credentials_store = 'keyring'\n",
    );
    await expect((await open()).status()).resolves.toMatchObject({
      available: false,
      errorCode: "credential-store-unsupported",
    });

    await fs.writeFile(
      path.join(codexHome, "config.toml"),
      'cli_auth_credentials_store = "file"\ncli_auth_credentials_store = "auto"\n',
    );
    await expect((await open()).activateAccountWhileStopped(ACCOUNT_A)).rejects.toMatchObject({
      code: "credential-store-unsupported",
    });
    await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(original);
  });

  it.each([1, 2, 3])(
    "restores exact auth and mode when activation write %i fails",
    async (failedWrite) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-rollback-"));
      tempDirectories.push(root);
      const dataDirectory = path.join(root, "data");
      const codexHome = path.join(root, ".codex");
      await fs.mkdir(codexHome, { recursive: true });
      const original = auth("native-original", "original");
      await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
      const vault: CredentialVault = {
        has: () => true,
        get: () => Promise.resolve(credential("provider-a", "a")),
        put: () => Promise.resolve(),
        remove: () => Promise.resolve(false),
        close: () => Promise.resolve(),
      };
      let writes = 0;
      const writeFile: typeof atomicWriteFile = async (...arguments_) => {
        writes += 1;
        if (writes === failedWrite) throw new Error("injected activation write failure");
        await atomicWriteFile(...arguments_);
      };
      const background = { pause: vi.fn().mockResolvedValue(undefined), resume: vi.fn() };
      const manager = await NativeAuthModeManager.open({
        dataDirectory,
        codexHome,
        accounts: accounts(),
        vault,
        background,
        secureStorage,
        platform: "darwin",
        writeFile,
      });

      await expect(manager.activateAccountWhileStopped(ACCOUNT_A)).rejects.toThrow(
        "injected activation write failure",
      );
      await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(original);
      await expect(manager.status()).resolves.toMatchObject({
        mode: "automatic-router",
        activeAccountId: null,
        errorCode: null,
      });
      expect(background.resume).toHaveBeenCalledOnce();
    },
  );

  it.each([4, 5, 6])(
    "preserves the installed native account when automatic-restore write %i fails",
    async (failedWrite) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-restore-rollback-"));
      tempDirectories.push(root);
      const dataDirectory = path.join(root, "data");
      const codexHome = path.join(root, ".codex");
      await fs.mkdir(codexHome, { recursive: true });
      await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
        mode: 0o600,
      });
      const vault: CredentialVault = {
        has: () => true,
        get: () => Promise.resolve(credential("provider-a", "a")),
        put: () => Promise.resolve(),
        remove: () => Promise.resolve(false),
        close: () => Promise.resolve(),
      };
      let writes = 0;
      const writeFile: typeof atomicWriteFile = async (...arguments_) => {
        writes += 1;
        if (writes === failedWrite) throw new Error("injected restore write failure");
        await atomicWriteFile(...arguments_);
      };
      const background = { pause: vi.fn().mockResolvedValue(undefined), resume: vi.fn() };
      const manager = await NativeAuthModeManager.open({
        dataDirectory,
        codexHome,
        accounts: accounts(),
        vault,
        background,
        secureStorage,
        platform: "darwin",
        writeFile,
      });
      await manager.activateAccountWhileStopped(ACCOUNT_A);

      await expect(manager.restoreAutomaticWhileStopped()).rejects.toThrow(
        "injected restore write failure",
      );
      expect(
        JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8")),
      ).toMatchObject({ tokens: { account_id: "provider-a" } });
      await expect(manager.status()).resolves.toMatchObject({
        mode: "native-manual",
        activeAccountId: ACCOUNT_A,
        errorCode: null,
      });
      expect(background.resume).not.toHaveBeenCalled();
    },
  );

  it("marks recovery required and keeps background work paused when compensation fails", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-recovery-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
      mode: 0o600,
    });
    const vault: CredentialVault = {
      has: () => true,
      get: () => Promise.resolve(credential("provider-a", "a")),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
    let writes = 0;
    const writeFile: typeof atomicWriteFile = async (...arguments_) => {
      writes += 1;
      if (writes === 3 || writes === 4) throw new Error("injected write failure");
      await atomicWriteFile(...arguments_);
    };
    const background = { pause: vi.fn().mockResolvedValue(undefined), resume: vi.fn() };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background,
      secureStorage,
      platform: "darwin",
      writeFile,
    });

    await expect(manager.activateAccountWhileStopped(ACCOUNT_A)).rejects.toMatchObject({
      code: "recovery-required",
    });
    await expect(manager.status()).resolves.toMatchObject({
      available: false,
      errorCode: "recovery-required",
    });
    expect(background.resume).not.toHaveBeenCalled();
  });
});
