import {
  accountId,
  type AccountId,
  type AccountRepository,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";
import type { AccountEnrollmentResult, ImportOAuthAccountInput } from "@codex-switcher/auth";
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

function account(
  id: AccountId,
  credentialSource?: ManagedAccount["credentialSource"],
): ManagedAccount {
  return {
    id,
    email: `${id}@example.com`,
    normalizedEmail: `${id}@example.com`,
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: "2026-07-26T00:00:00.000Z",
    updatedAt: "2026-07-26T00:00:00.000Z",
    ...(credentialSource === undefined ? {} : { credentialSource }),
  };
}

function accounts(credentialSource?: ManagedAccount["credentialSource"]): AccountRepository {
  const records = new Map<AccountId, ManagedAccount>([
    [ACCOUNT_A, account(ACCOUNT_A, credentialSource)],
    [ACCOUNT_B, account(ACCOUNT_B, credentialSource)],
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

function sharedContextAccounts(
  providerAccountId: string,
  entries: readonly { id: AccountId; email: string }[],
): AccountRepository {
  const records = new Map<AccountId, ManagedAccount>(
    entries.map(({ id, email }) => [
      id,
      {
        ...account(id, "codex-auth-file"),
        email,
        normalizedEmail: email.toLowerCase(),
        providerAccountId,
      },
    ]),
  );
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

function jwt(payload: Record<string, unknown>): string {
  return [
    Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify(payload)).toString("base64url"),
    "signature",
  ].join(".");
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
  it("matches a shared provider context by user identity instead of disabling native mode", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-shared-context-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });

    const providerAccountId = "shared-provider-context";
    const firstEmail = "first-k12@example.com";
    const secondEmail = "second-k12@example.com";
    const firstCredential = {
      accessToken: jwt({
        email: firstEmail,
        sub: "subject-first",
        "https://api.openai.com/auth": { chatgpt_account_id: providerAccountId },
      }),
      refreshToken: "refresh-first",
      idToken: jwt({
        email: firstEmail,
        sub: "subject-first",
        "https://api.openai.com/auth": { chatgpt_account_id: providerAccountId },
      }),
      accountId: providerAccountId,
      expiresAt: "2026-07-27T00:00:00.000Z",
      tokenVersion: 1,
    } satisfies OAuthCredentialSecret;
    const secondCredential = {
      accessToken: jwt({
        email: secondEmail,
        sub: "subject-second",
        "https://api.openai.com/auth": { chatgpt_account_id: providerAccountId },
      }),
      refreshToken: "refresh-second",
      idToken: jwt({
        email: secondEmail,
        sub: "subject-second",
        "https://api.openai.com/auth": { chatgpt_account_id: providerAccountId },
      }),
      accountId: providerAccountId,
      expiresAt: "2026-07-27T00:00:00.000Z",
      tokenVersion: 1,
    } satisfies OAuthCredentialSecret;
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, firstCredential],
      [ACCOUNT_B, secondCredential],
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
    await fs.writeFile(
      path.join(codexHome, "auth.json"),
      `${JSON.stringify({
        OPENAI_API_KEY: null,
        auth_mode: "chatgpt",
        last_refresh: "2026-07-26T00:00:00.000Z",
        tokens: {
          access_token: secondCredential.accessToken,
          refresh_token: secondCredential.refreshToken,
          id_token: secondCredential.idToken,
          account_id: providerAccountId,
        },
      })}\n`,
      { mode: 0o600 },
    );
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: sharedContextAccounts(providerAccountId, [
        { id: ACCOUNT_A, email: firstEmail },
        { id: ACCOUNT_B, email: secondEmail },
      ]),
      vault,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });

    await manager.activateAccountWhileStopped(ACCOUNT_B);
    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_B,
      available: true,
      errorCode: null,
      observedAccount: {
        state: "matched",
        accountId: ACCOUNT_B,
        email: secondEmail,
      },
    });
  });

  it("uses the account observed in Codex auth instead of a stale stored active account", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-observed-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
      mode: 0o600,
    });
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
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "native-login"), {
      mode: 0o600,
    });

    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_B,
      observedAccount: {
        state: "matched",
        accountId: ACCOUNT_B,
        importAvailable: false,
      },
    });
    expect((await vault.get(ACCOUNT_B))?.refreshToken).toBe("refresh-native-login");
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-a");
  });

  it("offers and imports an unmanaged account observed in Codex without browser OAuth", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-import-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
      mode: 0o600,
    });
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, credential("provider-a", "a")],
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
    const importCredential = vi
      .fn<(input: ImportOAuthAccountInput) => Promise<AccountEnrollmentResult>>()
      .mockImplementation((input) => {
        values.set(ACCOUNT_B, {
          ...input.credential,
          tokenVersion: 1,
        });
        return Promise.resolve({
          account: { entity: account(ACCOUNT_B), revision: 0 },
          kind: "created" as const,
        });
      });
    const onImported = vi.fn().mockResolvedValue(undefined);
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      enrollment: { importCredential },
      onImported,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    const importedToken = jwt({
      sub: "subject-provider-b",
      email: "hai.hoa@example.com",
      name: "Hai Hoa",
      exp: 1_800_000_000,
      "https://api.openai.com/auth": {
        workspaces: [
          { id: "provider-team", is_default: true, name: "Team", plan_type: "k12" },
          { id: "provider-b", is_personal: true, name: "Personal" },
        ],
      },
    });
    await fs.writeFile(
      path.join(codexHome, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: importedToken,
          refresh_token: "refresh-provider-b",
          id_token: importedToken,
          account_id: "provider-b",
        },
      }),
      { mode: 0o600 },
    );

    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: null,
      observedAccount: {
        state: "unmanaged",
        accountId: null,
        displayName: "Hai Hoa",
        email: "hai.hoa@example.com",
        importAvailable: true,
      },
    });
    await expect(manager.importCurrentAccount()).resolves.toMatchObject({
      account: { entity: { id: ACCOUNT_B } },
      kind: "created",
    });
    expect(importCredential).toHaveBeenCalledOnce();
    expect(importCredential.mock.calls[0]?.[0].identity).toMatchObject({
      providerAccountId: "provider-b",
      workspace: { id: "provider-b", name: "Personal" },
    });
    expect(onImported).toHaveBeenCalledWith(ACCOUNT_B);
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: ACCOUNT_B,
      observedAccount: { state: "matched", accountId: ACCOUNT_B },
    });
  });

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
    const background = {
      pause: vi.fn().mockResolvedValue(undefined),
      resume: vi.fn(),
      resumeQuota: vi.fn(),
    };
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
    expect(background.pause).toHaveBeenCalledTimes(3);
    expect(background.resume).toHaveBeenCalledOnce();
    expect(background.resumeQuota).toHaveBeenCalledTimes(2);
  });

  it.each(["missing", "incomplete"] as const)(
    "switches to another saved account when native Codex auth is %s",
    async (signedOutState) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-signed-out-switch-"));
      tempDirectories.push(root);
      const dataDirectory = path.join(root, "data");
      const codexHome = path.join(root, ".codex");
      const authPath = path.join(codexHome, "auth.json");
      await fs.mkdir(codexHome, { recursive: true });
      await fs.writeFile(authPath, auth("native-original", "original"), { mode: 0o600 });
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
      const manager = await NativeAuthModeManager.open({
        dataDirectory,
        codexHome,
        accounts: accounts(),
        vault,
        background: {
          pause: vi.fn().mockResolvedValue(undefined),
          resume: vi.fn(),
          resumeQuota: vi.fn(),
        },
        secureStorage,
        platform: "darwin",
      });
      await manager.activateAccountWhileStopped(ACCOUNT_A);
      if (signedOutState === "missing") {
        await fs.unlink(authPath);
      } else {
        await fs.writeFile(
          authPath,
          `${JSON.stringify({ OPENAI_API_KEY: null, auth_mode: null, tokens: null })}\n`,
          { mode: 0o600 },
        );
      }

      await expect(manager.status()).resolves.toMatchObject({
        mode: "native-manual",
        activeAccountId: null,
        available: true,
        errorCode: "native-auth-missing",
      });

      await expect(manager.activateAccountWhileStopped(ACCOUNT_B)).resolves.toBeUndefined();
      await expect(
        fs.readFile(authPath, "utf8").then((raw): unknown => JSON.parse(raw)),
      ).resolves.toMatchObject({
        auth_mode: "chatgpt",
        tokens: { account_id: "provider-b", refresh_token: "refresh-b" },
      });
      await expect(manager.status()).resolves.toMatchObject({
        mode: "native-manual",
        activeAccountId: ACCOUNT_B,
        available: true,
        errorCode: null,
      });
    },
  );

  it("restores automatic mode when native Codex signed out", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-signed-out-restore-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    const authPath = path.join(codexHome, "auth.json");
    const original = auth("native-original", "original");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(authPath, original, { mode: 0o600 });
    const vault: CredentialVault = {
      has: () => true,
      get: (id) =>
        Promise.resolve(
          id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
        ),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.unlink(authPath);

    await expect(manager.restoreAutomaticWhileStopped()).resolves.toBeUndefined();
    await expect(fs.readFile(authPath, "utf8")).resolves.toBe(original);
    await expect(manager.status()).resolves.toMatchObject({
      mode: "automatic-router",
      activeAccountId: null,
      available: true,
      errorCode: null,
    });
  });

  it("still blocks replacement of malformed native auth", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-malformed-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    const authPath = path.join(codexHome, "auth.json");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(authPath, auth("native-original", "original"), { mode: 0o600 });
    const vault: CredentialVault = {
      has: () => true,
      get: (id) =>
        Promise.resolve(
          id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
        ),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(authPath, "{not-json", { mode: 0o600 });

    await expect(manager.status()).resolves.toMatchObject({
      available: false,
      errorCode: "native-auth-drift",
    });
    await expect(manager.activateAccountWhileStopped(ACCOUNT_B)).rejects.toMatchObject({
      code: "native-auth-drift",
    });
    await expect(fs.readFile(authPath, "utf8")).resolves.toBe("{not-json");
  });

  it("refreshes a managed original credential before restoring automatic mode", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-fresh-restore-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "old"), {
      mode: 0o600,
    });
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, credential("provider-a", "a")],
      [ACCOUNT_B, credential("provider-b", "old")],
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
    const ensureFreshCredential = vi.fn((id: AccountId): Promise<boolean> => {
      if (id === ACCOUNT_B) values.set(ACCOUNT_B, credential("provider-b", "fresh"));
      return Promise.resolve(true);
    });
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      ensureFreshCredential,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });

    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await manager.restoreAutomaticWhileStopped();

    expect(ensureFreshCredential).toHaveBeenCalledWith(ACCOUNT_B);
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: {
        account_id: "provider-b",
        refresh_token: "refresh-fresh",
      },
    });
  });

  it("recovers an unreadable backup from the verified active native credential", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-preflight-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    const original = auth("native-original", "original");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
    const vault: CredentialVault = {
      has: () => true,
      get: (id) =>
        Promise.resolve(
          id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
        ),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
    let decryptable = true;
    const testSecureStorage: NativeAuthSecureStorage = {
      ...secureStorage,
      decryptString: (value) => {
        if (!decryptable) throw new Error("injected keychain rejection");
        return value.toString("utf8");
      },
    };
    const background = {
      pause: vi.fn().mockResolvedValue(undefined),
      resume: vi.fn(),
      resumeQuota: vi.fn(),
    };
    const onDiagnosticStep = vi.fn();
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background,
      secureStorage: testSecureStorage,
      platform: "darwin",
      onDiagnosticStep,
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    decryptable = false;

    const diagnostic = {
      transitionId: "00000000-0000-4000-8000-000000000079",
      operation: "activate-automatic" as const,
    };
    await expect(manager.preflightAutomaticRestore(diagnostic)).resolves.toBeUndefined();
    await expect(manager.restoreAutomaticWhileStopped(diagnostic)).resolves.toBeUndefined();

    expect(background.pause).toHaveBeenCalledTimes(2);
    await expect(
      fs.readFile(path.join(codexHome, "auth.json"), "utf8").then((raw): unknown => {
        const parsed: unknown = JSON.parse(raw);
        return parsed;
      }),
    ).resolves.toMatchObject({
      auth_mode: "chatgpt",
      tokens: {
        access_token: "access.a.token",
        refresh_token: "refresh-a",
        id_token: "id-a",
        account_id: "provider-a",
      },
    });
    await expect(manager.status()).resolves.toMatchObject({
      mode: "automatic-router",
      activeAccountId: null,
      errorCode: null,
    });
    expect(onDiagnosticStep).toHaveBeenCalledWith(
      expect.objectContaining({
        ...diagnostic,
        step: "recover-backup-from-active-auth",
        state: "completed",
      }),
    );
  });

  it("does not replace an unreadable backup when native auth belongs to another account", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-preflight-drift-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
      mode: 0o600,
    });
    const vault: CredentialVault = {
      has: () => true,
      get: (id) =>
        Promise.resolve(
          id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
        ),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
    let decryptable = true;
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage: {
        ...secureStorage,
        decryptString: (value) => {
          if (!decryptable) throw new Error("injected keychain rejection");
          return value.toString("utf8");
        },
      },
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "native-login"), {
      mode: 0o600,
    });
    decryptable = false;

    await expect(manager.preflightAutomaticRestore()).rejects.toMatchObject({
      code: "recovery-required",
      message: "Original native credential backup is unreadable and current auth cannot replace it",
    });
    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_B,
    });
  });

  it("classifies a bounded background pause failure", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-pause-timeout-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    const original = auth("native-original", "original");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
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
      background: {
        pause: vi.fn().mockRejectedValue(new Error("Account background work did not stop in time")),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });

    await expect(manager.activateAccountWhileStopped(ACCOUNT_A)).rejects.toMatchObject({
      code: "background-work-timeout",
    });
    await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(original);
  });

  it("restores the original auth and resumes automatic work when current auth is missing", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-restore-read-"));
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
    const background = {
      pause: vi.fn().mockResolvedValue(undefined),
      resume: vi.fn(),
      resumeQuota: vi.fn(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background,
      secureStorage,
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.unlink(path.join(codexHome, "auth.json"));

    await expect(manager.restoreAutomaticWhileStopped()).resolves.toBeUndefined();
    await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(
      auth("native-original", "original"),
    );
    expect(background.resume).toHaveBeenCalledOnce();
    expect(background.resumeQuota).toHaveBeenCalledOnce();
  });

  it("replaces an active account before removal and never restores the deleted credential", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-remove-replace-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
      mode: 0o600,
    });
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
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);

    await manager.preflightActiveAccountRemoval(ACCOUNT_A, ACCOUNT_B);
    await manager.removeActiveAccountWhileStopped(ACCOUNT_A, ACCOUNT_B);

    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_B,
      errorCode: null,
    });
    await manager.restoreAutomaticWhileStopped();
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-b" },
    });
  });

  it("can sign out while removing the active account and activate another saved account later", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-remove-signout-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
      mode: 0o600,
    });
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
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);

    await manager.removeActiveAccountWhileStopped(ACCOUNT_A, null);

    await expect(fs.access(path.join(codexHome, "auth.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: null,
      available: true,
      errorCode: null,
    });
    await manager.activateAccountWhileStopped(ACCOUNT_B);
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: ACCOUNT_B,
      errorCode: null,
    });
  });

  it("requires a fresh inactive credential before installing it into native Codex", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-freshness-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    const original = auth("native-original", "original");
    await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, credential("provider-a", "a")],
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
    const ensureFreshCredential = vi.fn().mockResolvedValue(false);
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      ensureFreshCredential,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });

    await expect(manager.activateAccountWhileStopped(ACCOUNT_A)).rejects.toMatchObject({
      code: "credential-incomplete",
    });
    expect(ensureFreshCredential).toHaveBeenCalledWith(ACCOUNT_A);
    await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(original);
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
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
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
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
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
      get: (id) =>
        Promise.resolve(
          id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
        ),
      put: () => Promise.resolve(),
      remove: () => Promise.resolve(false),
      close: () => Promise.resolve(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: {
        pause: () => Promise.resolve(),
        resume: () => undefined,
        resumeQuota: () => undefined,
      },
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
      get: (id) =>
        Promise.resolve(
          id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
        ),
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
        background: {
          pause: () => Promise.resolve(),
          resume: () => undefined,
          resumeQuota: () => undefined,
        },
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

  it.each([undefined, "auto"])(
    "fails closed for the Windows %s credential-store setting",
    async (store) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-windows-store-"));
      tempDirectories.push(root);
      const dataDirectory = path.join(root, "data");
      const codexHome = path.join(root, ".codex");
      await fs.mkdir(codexHome, { recursive: true });
      const original = auth("native-original", "original");
      await fs.writeFile(path.join(codexHome, "auth.json"), original, { mode: 0o600 });
      if (store !== undefined) {
        await fs.writeFile(
          path.join(codexHome, "config.toml"),
          `cli_auth_credentials_store = "${store}"\n`,
        );
      }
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
        background: {
          pause: () => Promise.resolve(),
          resume: () => undefined,
          resumeQuota: () => undefined,
        },
        secureStorage,
        platform: "win32",
      });

      await expect(manager.status()).resolves.toMatchObject({
        available: false,
        errorCode: "credential-store-unsupported",
      });
      await expect(manager.activateAccountWhileStopped(ACCOUNT_A)).rejects.toMatchObject({
        code: "credential-store-unsupported",
      });
      await expect(fs.readFile(path.join(codexHome, "auth.json"), "utf8")).resolves.toBe(original);
    },
  );

  it("activates an imported auth.json account with an explicit Windows file credential store", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-windows-file-store-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("native-original", "original"), {
      mode: 0o600,
    });
    await fs.writeFile(
      path.join(codexHome, "config.toml"),
      'cli_auth_credentials_store = "file"\n',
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
      accounts: accounts("codex-auth-file"),
      vault,
      background: {
        pause: () => Promise.resolve(),
        resume: () => undefined,
        resumeQuota: () => undefined,
      },
      secureStorage,
      platform: "win32",
    });

    await expect(manager.status()).resolves.toMatchObject({ available: true, errorCode: null });
    await expect(manager.activateAccountWhileStopped(ACCOUNT_A)).resolves.toBeUndefined();
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-a" },
    });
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
        get: (id) =>
          Promise.resolve(
            id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
          ),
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
      const background = {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      };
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
        get: (id) =>
          Promise.resolve(
            id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
          ),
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
      const background = {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      };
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
      expect(background.resumeQuota).toHaveBeenCalledTimes(2);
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
      get: (id) =>
        Promise.resolve(
          id === ACCOUNT_A ? credential("provider-a", "a") : credential("provider-b", "b"),
        ),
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
    const background = {
      pause: vi.fn().mockResolvedValue(undefined),
      resume: vi.fn(),
      resumeQuota: vi.fn(),
    };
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
    expect(background.resumeQuota).not.toHaveBeenCalled();

    const reopened = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });
    await expect(reopened.status()).resolves.toMatchObject({
      mode: "automatic-router",
      available: false,
      errorCode: "recovery-required",
    });
  });
});
