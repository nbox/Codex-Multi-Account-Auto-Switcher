import {
  accountId,
  MutexAcquisitionAbortedError,
  type AccountId,
  type AccountRepository,
  type AutomaticRoutingPolicy,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";
import type { AccountEnrollmentResult, ImportOAuthAccountInput } from "@codex-switcher/auth";
import type { CredentialVault, OAuthCredentialSecret } from "@codex-switcher/storage";
import { atomicWriteFile } from "@codex-switcher/platform-node";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NativeAuthModeManager, type NativeAuthSecureStorage } from "./native-auth-mode.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000071");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000072");
const ACCOUNT_C = accountId("00000000-0000-4000-8000-000000000073");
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

function accounts(
  credentialSource?: ManagedAccount["credentialSource"],
  entries: readonly ManagedAccount[] = [
    account(ACCOUNT_A, credentialSource),
    account(ACCOUNT_B, credentialSource),
  ],
): AccountRepository {
  const records = new Map<AccountId, ManagedAccount>(entries.map((entry) => [entry.id, entry]));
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

function fullSecretEqual(
  current: OAuthCredentialSecret | null,
  expected: OAuthCredentialSecret,
): boolean {
  return (
    current !== null &&
    current.accessToken === expected.accessToken &&
    current.refreshToken === expected.refreshToken &&
    current.idToken === expected.idToken &&
    current.expiresAt === expected.expiresAt &&
    current.accountId === expected.accountId &&
    current.workspaceId === expected.workspaceId &&
    current.tokenVersion === expected.tokenVersion
  );
}

async function testVaultCas(
  this: CredentialVault,
  id: AccountId,
  expected: OAuthCredentialSecret,
  next: OAuthCredentialSecret,
): Promise<boolean> {
  const current = await this.get(id);
  if (!fullSecretEqual(current, expected)) return false;
  await this.put(id, next);
  return true;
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

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function interfaceRaceFixture(
  metadata: NonNullable<Parameters<typeof NativeAuthModeManager.open>[0]["metadata"]>,
  beforeVaultPut?: (id: AccountId, value: OAuthCredentialSecret) => Promise<void>,
  afterAuthWrite?: (raw: string) => void,
  options?: {
    readonly baselineAuth?: string;
    readonly ensureFreshCredential?: (id: AccountId) => Promise<boolean>;
    readonly accountRepository?: AccountRepository;
    readonly beforeStateWrite?: (raw: string) => Promise<void>;
    readonly beforeAuthWrite?: (raw: string) => Promise<void>;
    readonly secureStorage?: NativeAuthSecureStorage;
  },
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-interface-race-"));
  tempDirectories.push(root);
  const codexHome = path.join(root, ".codex");
  await fs.mkdir(codexHome, { recursive: true });
  await fs.writeFile(
    path.join(codexHome, "auth.json"),
    options?.baselineAuth ?? auth("baseline", "baseline"),
    { mode: 0o600 },
  );
  const values = new Map<AccountId, OAuthCredentialSecret>([
    [ACCOUNT_A, credential("provider-a", "a")],
    [ACCOUNT_B, credential("provider-b", "b")],
  ]);
  const vault: CredentialVault = {
    has: (id) => values.has(id),
    get: (id) => Promise.resolve(values.get(id) ?? null),
    put: async (id, value) => {
      await beforeVaultPut?.(id, value);
      values.set(id, value);
    },
    putIfUnchanged: async (id, expected, next) => {
      const current = values.get(id) ?? null;
      if (!fullSecretEqual(current, expected)) return false;
      await beforeVaultPut?.(id, next);
      if (values.get(id) !== current) return false;
      values.set(id, next);
      return true;
    },
    remove: (id) => Promise.resolve(values.delete(id)),
    close: () => Promise.resolve(),
  };
  const background = {
    pause: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn(),
    resumeQuota: vi.fn(),
  };
  const open = () =>
    NativeAuthModeManager.open({
      dataDirectory: path.join(root, "data"),
      codexHome,
      accounts: options?.accountRepository ?? accounts(),
      vault,
      metadata,
      ...(options?.ensureFreshCredential === undefined
        ? {}
        : { ensureFreshCredential: options.ensureFreshCredential }),
      background,
      secureStorage: options?.secureStorage ?? secureStorage,
      platform: "darwin",
      now: () => new Date("2026-07-26T00:00:00.000Z"),
      writeFile: async (target, data, writeOptions) => {
        if (
          target === path.join(root, "data", "native-auth-mode.json") &&
          typeof data === "string"
        ) {
          await options?.beforeStateWrite?.(data);
        }
        if (target === path.join(codexHome, "auth.json") && typeof data === "string") {
          await options?.beforeAuthWrite?.(data);
        }
        await atomicWriteFile(target, data, writeOptions);
        if (target === path.join(codexHome, "auth.json") && typeof data === "string") {
          afterAuthWrite?.(data);
        }
      },
    });
  const manager = await open();
  return { manager, open, vault, background, codexHome, dataDirectory: path.join(root, "data") };
}

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

describe("read-only native interface bearer admission", () => {
  async function fixture() {
    const metadata = vi.fn().mockResolvedValue("updated");
    const f = await interfaceRaceFixture({ reconcileAccount: metadata });
    await f.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    metadata.mockClear();
    const put = vi.spyOn(f.vault, "put");
    const cas = vi.spyOn(f.vault, "putIfUnchanged");
    return { ...f, metadata, put, cas };
  }

  async function snapshot(f: Awaited<ReturnType<typeof fixture>>) {
    return {
      auth: await fs.readFile(path.join(f.codexHome, "auth.json"), "utf8"),
      state: await fs.readFile(path.join(f.dataDirectory, "native-auth-mode.json"), "utf8"),
      credential: await f.vault.get(ACCOUNT_A),
    };
  }

  it("admits only the exact trusted interface bearer, without credential or state writes", async () => {
    const f = await fixture();
    const before = await snapshot(f);
    for (const token of ["", " ", "access.b.token", "access.unknown.token", "x".repeat(8_193)])
      await expect(f.manager.verifyInterfaceBearer(token)).resolves.toBe(false);
    await expect(f.manager.verifyInterfaceBearer("access.a.token")).resolves.toBe(true);
    expect(await snapshot(f)).toEqual(before);
    for (const spy of [f.metadata, f.put, f.cas]) expect(spy).not.toHaveBeenCalled();
    await f.manager.close();
    await expect(f.manager.verifyInterfaceBearer("access.a.token")).resolves.toBe(false);
  });

  it("accepts native rotation only against unchanged trusted vault and revokes the old bearer", async () => {
    const f = await fixture();
    const token = jwt({ exp: Date.parse("2026-07-27T00:00:00Z") / 1_000 });
    const rotated = JSON.parse(auth("provider-a", "rotated")) as {
      tokens: { access_token: string };
    };
    rotated.tokens.access_token = token;
    await fs.writeFile(path.join(f.codexHome, "auth.json"), JSON.stringify(rotated));
    const before = await snapshot(f);
    await expect(f.manager.verifyInterfaceBearer(token)).resolves.toBe(true);
    await expect(f.manager.verifyInterfaceBearer("access.a.token")).resolves.toBe(false);
    expect(await snapshot(f)).toEqual(before);
    expect(f.put).not.toHaveBeenCalled();
    expect(f.cas).not.toHaveBeenCalled();
    await f.vault.put(ACCOUNT_A, credential("provider-a", "independent-login"));
    await expect(f.manager.verifyInterfaceBearer(token)).resolves.toBe(false);
    await f.manager.close();
  });

  it.each([
    "expired",
    "unknown-expiry",
    "other-account",
    "keyring",
    "pending-repair",
    "replaced-profile",
    "missing-vault",
  ])("denies %s without repairing or synchronizing anything", async (condition) => {
    const f = await fixture();
    let token = "access.a.token";
    if (condition === "expired" || condition === "unknown-expiry") {
      token =
        condition === "expired"
          ? jwt({ exp: Date.parse("2026-07-25T00:00:00Z") / 1_000 })
          : "unknown.expiry.token";
      const raw = JSON.parse(auth("provider-a", "rotated")) as { tokens: { access_token: string } };
      raw.tokens.access_token = token;
      await fs.writeFile(path.join(f.codexHome, "auth.json"), JSON.stringify(raw));
    }
    if (condition === "other-account") {
      token = "access.b.token";
      await fs.writeFile(path.join(f.codexHome, "auth.json"), auth("provider-b", "b"));
    }
    if (condition === "keyring")
      await fs.writeFile(
        path.join(f.codexHome, "config.toml"),
        'cli_auth_credentials_store = "keyring"\n',
      );
    if (condition === "pending-repair") {
      const integration = path.join(f.dataDirectory, "integration");
      await fs.mkdir(integration, { recursive: true });
      await fs.writeFile(path.join(integration, "native-profile-repair.active.json"), "{}");
    }
    if (condition === "replaced-profile") {
      await fs.rename(f.codexHome, `${f.codexHome}-preserved`);
      await fs.mkdir(f.codexHome);
      await fs.writeFile(path.join(f.codexHome, "auth.json"), auth("provider-a", "a"));
    }
    if (condition === "missing-vault") await f.vault.remove(ACCOUNT_A);
    const before = await snapshot(f);
    await expect(f.manager.verifyInterfaceBearer(token)).resolves.toBe(false);
    expect(await snapshot(f)).toEqual(before);
    for (const spy of [f.metadata, f.put, f.cas]) expect(spy).not.toHaveBeenCalled();
    await f.manager.close();
  });
});

describe("NativeAuthModeManager", () => {
  it("adopts a device-only profile change without rewriting auth or config", async () => {
    const f = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
    await f.manager.activateAccountWhileStopped(ACCOUNT_A);
    await f.manager.close();
    const statePath = path.join(f.dataDirectory, "native-auth-mode.json");
    const state = JSON.parse(await fs.readFile(statePath, "utf8")) as {
      profileIdentity: { device: string };
    };
    state.profileIdentity.device = String(BigInt(state.profileIdentity.device) + 1n);
    await fs.writeFile(statePath, JSON.stringify(state));
    const authBefore = await fs.readFile(path.join(f.codexHome, "auth.json"), "utf8");
    const manager = await f.open();

    await expect(manager.status()).resolves.toMatchObject({
      available: false,
      errorCode: "native-profile-changed",
      profileAdoptionAvailable: true,
    });
    await manager.adoptCurrentNativeProfile();
    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_A,
      available: true,
      errorCode: null,
    });
    expect(await fs.readFile(path.join(f.codexHome, "auth.json"), "utf8")).toBe(authBefore);
    await expect(manager.activateAccountWhileStopped(ACCOUNT_B)).resolves.toBeUndefined();
    await manager.close();
  });

  it("preserves automatic mode and its interface baseline during device-only adoption", async () => {
    const f = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
    await f.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    const statePath = path.join(f.dataDirectory, "native-auth-mode.json");
    const before = JSON.parse(await fs.readFile(statePath, "utf8")) as {
      profileIdentity: { device: string };
      mode: string;
      activeAccountId: string | null;
      interfaceAccountId: string | null;
      originalAuthCiphertext: string | null;
    };
    expect(before.mode).toBe("automatic-router");
    expect(before.activeAccountId).toBeNull();
    expect(before.interfaceAccountId).toBe(ACCOUNT_A);
    before.profileIdentity.device = String(BigInt(before.profileIdentity.device) + 1n);
    await fs.writeFile(statePath, JSON.stringify(before));
    await f.manager.close();

    const manager = await f.open();
    await expect(manager.status()).resolves.toMatchObject({
      mode: "automatic-router",
      activeAccountId: null,
      available: false,
      errorCode: "native-profile-changed",
      profileAdoptionAvailable: true,
    });
    await manager.adoptCurrentNativeProfile({ allowManagedBinding: true });
    await expect(manager.status()).resolves.toMatchObject({
      mode: "automatic-router",
      activeAccountId: ACCOUNT_A,
      available: true,
      errorCode: null,
      observedAccount: { accountId: ACCOUNT_A },
    });
    const after = JSON.parse(await fs.readFile(statePath, "utf8")) as typeof before;
    expect(after.mode).toBe("automatic-router");
    expect(after.activeAccountId).toBeNull();
    expect(after.interfaceAccountId).toBe(ACCOUNT_A);
    expect(after.originalAuthCiphertext).toBe(before.originalAuthCiphertext);
    await manager.close();
  });

  it.each(["auth", "vault"] as const)(
    "does not adopt a device change with changed %s credentials",
    async (changed) => {
      const f = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
      await f.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      await f.manager.close();
      const statePath = path.join(f.dataDirectory, "native-auth-mode.json");
      const state = JSON.parse(await fs.readFile(statePath, "utf8")) as {
        profileIdentity: { device: string };
      };
      state.profileIdentity.device = String(BigInt(state.profileIdentity.device) + 1n);
      const stateBefore = JSON.stringify(state);
      await fs.writeFile(statePath, stateBefore);
      const authPath = path.join(f.codexHome, "auth.json");
      if (changed === "auth") await fs.writeFile(authPath, auth("provider-b", "b"));
      else await f.vault.put(ACCOUNT_A, credential("provider-a", "newer-vault-login"));
      const authBefore = await fs.readFile(authPath, "utf8");
      const manager = await f.open();
      try {
        const status = await manager.status();
        expect(status.errorCode).toBe("native-profile-changed");
        expect(status.profileAdoptionAvailable).toBeUndefined();
        await expect(
          manager.adoptCurrentNativeProfile({ allowManagedBinding: true }),
        ).rejects.toMatchObject({ code: "native-auth-drift" });
        expect(await fs.readFile(statePath, "utf8")).toBe(stateBefore);
        expect(await fs.readFile(authPath, "utf8")).toBe(authBefore);
      } finally {
        await manager.close();
      }
    },
  );

  it.each(["a", "new-sign-in", "other-account"])(
    "does not inherit trust or baseline after replacing the profile (%s)",
    async (suffix) => {
      const f = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
      await f.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      await f.manager.close();
      const statePath = path.join(f.dataDirectory, "native-auth-mode.json");
      const originalState = await fs.readFile(statePath, "utf8");
      const originalHome = f.codexHome + "-preserved";
      await fs.rename(f.codexHome, originalHome);
      await fs.mkdir(f.codexHome);
      const currentAuth = auth(suffix === "other-account" ? "provider-b" : "provider-a", suffix);
      await fs.writeFile(path.join(f.codexHome, "auth.json"), currentAuth);
      const put = vi.spyOn(f.vault, "putIfUnchanged");
      const manager = await f.open();
      expect(await manager.status()).toMatchObject({
        available: false,
        errorCode: "native-profile-changed",
      });
      await expect(manager.interfaceCredential(ACCOUNT_A)).rejects.toMatchObject({
        code: "native-profile-changed",
      });
      await expect(manager.activateInterfaceAccountWhileStopped(ACCOUNT_B)).rejects.toMatchObject({
        code: "native-profile-changed",
      });
      await expect(manager.preflightAutomaticRestore()).rejects.toMatchObject({
        code: "native-profile-changed",
      });
      expect(put).not.toHaveBeenCalled();
      expect(await fs.readFile(statePath, "utf8")).toBe(originalState);
      expect(await fs.readFile(path.join(f.codexHome, "auth.json"), "utf8")).toBe(currentAuth);
      await manager.close();
    },
  );

  it("requires explicit reconciliation for legacy ownership without a profile identity", async () => {
    const f = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
    await f.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await f.manager.close();
    const statePath = path.join(f.dataDirectory, "native-auth-mode.json");
    const state = JSON.parse(await fs.readFile(statePath, "utf8")) as Record<string, unknown>;
    delete state["profileIdentity"];
    const legacy = JSON.stringify(state);
    await fs.writeFile(statePath, legacy);
    const manager = await f.open();
    expect(await manager.status()).toMatchObject({
      available: false,
      errorCode: "native-profile-changed",
    });
    expect(await fs.readFile(statePath, "utf8")).toBe(legacy);
    await manager.close();
  });

  it("fences a replaced profile before a pending native vault CAS", async () => {
    const f = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
    await f.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(f.codexHome, "auth.json"), auth("provider-a", "rotated"));
    const entered = deferred(),
      release = deferred();
    const get = f.vault.get.bind(f.vault);
    let reads = 0;
    vi.spyOn(f.vault, "get").mockImplementation(async (id) => {
      const value = await get(id);
      if (id === ACCOUNT_A && ++reads === 2) {
        entered.resolve();
        await release.promise;
      }
      return value;
    });
    const put = vi.spyOn(f.vault, "putIfUnchanged");
    const pending = f.manager.interfaceCredential(ACCOUNT_A);
    const result = pending.then(
      () => null,
      (error: unknown) => error,
    );
    await entered.promise;
    await fs.rename(f.codexHome, f.codexHome + "-preserved");
    await fs.mkdir(f.codexHome);
    await fs.writeFile(path.join(f.codexHome, "auth.json"), auth("provider-a", "new-sign-in"));
    release.resolve();
    expect(await result).toMatchObject({ code: "native-profile-changed" });
    expect(put).not.toHaveBeenCalled();
    await f.manager.close();
  });

  it("fences a native vault update when repair starts during the preceding read", async () => {
    const fixture = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
    await fixture.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(fixture.codexHome, "auth.json"), auth("provider-a", "rotated"));
    const entered = deferred(),
      release = deferred();
    const get = fixture.vault.get.bind(fixture.vault);
    let reads = 0;
    vi.spyOn(fixture.vault, "get").mockImplementation(async (id) => {
      const value = await get(id);
      if (id === ACCOUNT_A && ++reads === 2) {
        entered.resolve();
        await release.promise;
      }
      return value;
    });
    const put = vi.spyOn(fixture.vault, "putIfUnchanged");
    const operation = fixture.manager.interfaceCredential(ACCOUNT_A);
    const outcome = operation.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await entered.promise;
    const integration = path.join(fixture.dataDirectory, "integration");
    await fs.mkdir(integration, { recursive: true });
    await fs.writeFile(path.join(integration, "native-profile-repair.active.json"), "{}");
    release.resolve();
    const result = await outcome;
    const error = "error" in result ? result.error : undefined;
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error && error.message).toContain("Native profile repair");
    expect(put).not.toHaveBeenCalled();
    await fixture.manager.close();
  });
  it("establishes a new native baseline only from the current exactly verified login", async () => {
    const fixture = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
    await fixture.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await fixture.manager.close();
    const statePath = path.join(fixture.dataDirectory, "native-auth-mode.json");
    const oldMode = await fs.readFile(statePath, "utf8");
    const archive = path.join(fixture.dataDirectory, "old-mode-preserved.json");
    await fs.rename(statePath, archive);
    await fs.writeFile(path.join(fixture.codexHome, "auth.json"), auth("provider-b", "b"));
    await fs.writeFile(
      statePath,
      JSON.stringify({
        schemaVersion: 1,
        mode: "native-manual",
        activeAccountId: null,
        interfaceAccountId: null,
        originalAuthCiphertext: null,
        installedAuthSha256: null,
        trustedVaultCredentialDigest: null,
        operation: null,
        updatedAt: "2026-07-26T00:00:00.000Z",
      }),
    );
    const manager = await NativeAuthModeManager.open({
      dataDirectory: fixture.dataDirectory,
      codexHome: fixture.codexHome,
      accounts: accounts(),
      vault: fixture.vault,
      background: fixture.background,
      secureStorage,
      platform: "darwin",
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });
    const put = vi.spyOn(fixture.vault, "putIfUnchanged");
    await expect(manager.preflightAutomaticRestore()).rejects.toMatchObject({
      code: "recovery-required",
    });
    expect(await manager.status()).toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_B,
      available: true,
      errorCode: null,
    });
    expect(put).not.toHaveBeenCalled();
    await expect(manager.preflightAutomaticRestore()).resolves.toBeUndefined();
    const encrypt = vi.spyOn(secureStorage, "encryptString");
    await manager.restoreAutomaticWhileStopped();
    expect(encrypt).toHaveBeenCalledWith(auth("provider-b", "b"));
    expect(await fs.readFile(path.join(fixture.codexHome, "auth.json"), "utf8")).toBe(
      auth("provider-b", "b"),
    );
    const next = JSON.parse(await fs.readFile(statePath, "utf8")) as {
      originalAuthCiphertext: string;
    };
    expect(next.originalAuthCiphertext).toBeNull();
    expect(await fs.readFile(archive, "utf8")).toBe(oldMode);
    await manager.close();
  });

  it("does not trust a different saved token bundle merely because the new native account matches", async () => {
    const fixture = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
    await fixture.manager.close();
    await fs.mkdir(fixture.dataDirectory, { recursive: true });
    await fs.writeFile(
      path.join(fixture.dataDirectory, "native-auth-mode.json"),
      JSON.stringify({
        schemaVersion: 1,
        mode: "native-manual",
        activeAccountId: null,
        interfaceAccountId: null,
        originalAuthCiphertext: null,
        installedAuthSha256: null,
        trustedVaultCredentialDigest: null,
        operation: null,
        updatedAt: "2026-07-26T00:00:00.000Z",
      }),
    );
    const before = auth("provider-b", "externally-signed-in");
    await fs.writeFile(path.join(fixture.codexHome, "auth.json"), before);
    const manager = await NativeAuthModeManager.open({
      dataDirectory: fixture.dataDirectory,
      codexHome: fixture.codexHome,
      accounts: accounts(),
      vault: fixture.vault,
      background: fixture.background,
      secureStorage,
      platform: "darwin",
    });
    const put = vi.spyOn(fixture.vault, "putIfUnchanged");
    expect(await manager.status()).toMatchObject({
      mode: "native-manual",
      available: false,
      errorCode: "native-auth-drift",
      credentialConflict: { accountId: ACCOUNT_B },
    });
    await expect(manager.preflightAutomaticRestore()).rejects.toMatchObject({
      code: "recovery-required",
    });
    expect(put).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(fixture.codexHome, "auth.json"), "utf8")).toBe(before);
    await manager.close();
  });
  it("refuses status writes and reopening while offline profile repair is incomplete", async () => {
    const fixture = await interfaceRaceFixture({ reconcileAccount: vi.fn() });
    await fixture.manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    const statePath = path.join(fixture.dataDirectory, "native-auth-mode.json");
    const state = await fs.readFile(statePath, "utf8");
    const integration = path.join(fixture.dataDirectory, "integration");
    await fs.mkdir(integration, { recursive: true });
    await fs.writeFile(path.join(integration, "native-profile-repair.active.json"), "{}");
    const put = vi.spyOn(fixture.vault, "putIfUnchanged");
    await expect(fixture.manager.status()).rejects.toThrow("Native profile repair");
    await expect(
      NativeAuthModeManager.open({
        dataDirectory: fixture.dataDirectory,
        codexHome: fixture.codexHome,
        accounts: accounts(),
        vault: fixture.vault,
        background: fixture.background,
        secureStorage,
        platform: "darwin",
      }),
    ).rejects.toThrow("Native profile repair");
    expect(put).not.toHaveBeenCalled();
    expect(await fs.readFile(statePath, "utf8")).toBe(state);
    await fixture.manager.close();
  });
  it("removes an aborted queued interface read without duplicating native work", async () => {
    expectTypeOf<Parameters<NativeAuthModeManager["interfaceCredential"]>>().toEqualTypeOf<
      [id: AccountId, signal?: AbortSignal]
    >();
    const entered = deferred();
    const release = deferred();
    const metadata = vi.fn(async () => {
      entered.resolve();
      await release.promise;
      return "updated" as const;
    });
    const { manager, vault, codexHome } = await interfaceRaceFixture({
      reconcileAccount: metadata,
    });
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    metadata.mockClear();
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated"));
    const get = vi.spyOn(vault, "get");
    const running = manager.interfaceCredential(ACCOUNT_A);
    await entered.promise;
    const callsBeforeAbort = get.mock.calls.length;
    const controller = new AbortController();
    let queuedError: unknown;
    const queued = manager.interfaceCredential(ACCOUNT_A, controller.signal).catch((error) => {
      queuedError = error;
    });
    controller.abort(new Error("caller deadline"));
    try {
      await vi.waitFor(() => expect(queuedError).toBeInstanceOf(MutexAcquisitionAbortedError));
      expect(get).toHaveBeenCalledTimes(callsBeforeAbort);
    } finally {
      release.resolve();
      await Promise.allSettled([running, queued]);
    }
    expect(get).toHaveBeenCalledTimes(callsBeforeAbort);
    expect(metadata).toHaveBeenCalledOnce();
  });

  it("fences vault synchronization after a cancelled native observation await", async () => {
    const repository = accounts();
    const { manager, vault, codexHome } = await interfaceRaceFixture(
      { reconcileAccount: vi.fn() },
      undefined,
      undefined,
      { accountRepository: repository },
    );
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated"));
    const entered = deferred();
    const release = deferred();
    const list = repository.list.bind(repository);
    vi.spyOn(repository, "list").mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return list();
    });
    const get = vi.spyOn(vault, "get");
    const put = vi.spyOn(vault, "putIfUnchanged");
    const controller = new AbortController();
    const deadline = new Error("caller deadline");
    const running = manager.interfaceCredential(ACCOUNT_A, controller.signal);
    const outcome = running.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await entered.promise;
    controller.abort(deadline);
    release.resolve();
    await expect(outcome).resolves.toEqual({ error: deadline });
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("fences writes after a cancelled synchronization vault read", async () => {
    const metadata = vi.fn().mockResolvedValue("updated");
    const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture({
      reconcileAccount: metadata,
    });
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    metadata.mockClear();
    const statePath = path.join(dataDirectory, "native-auth-mode.json");
    const beforeState = await fs.readFile(statePath, "utf8");
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated"));
    const entered = deferred();
    const release = deferred();
    const get = vault.get.bind(vault);
    let reads = 0;
    vi.spyOn(vault, "get").mockImplementation(async (id) => {
      // Observation matches A and B, then synchronization reloads A.
      if (++reads === 3) {
        entered.resolve();
        await release.promise;
      }
      return get(id);
    });
    const put = vi.spyOn(vault, "putIfUnchanged");
    const controller = new AbortController();
    const deadline = new Error("caller deadline");
    const running = manager.interfaceCredential(ACCOUNT_A, controller.signal);
    const outcome = running.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await entered.promise;
    controller.abort(deadline);
    release.resolve();
    await expect(outcome).resolves.toEqual({ error: deadline });
    expect(put).not.toHaveBeenCalled();
    expect(metadata).not.toHaveBeenCalled();
    expect(await fs.readFile(statePath, "utf8")).toBe(beforeState);
  });

  it("retains the lock until an aborted running vault write actually settles", async () => {
    const entered = deferred();
    const release = deferred();
    const metadata = vi.fn().mockResolvedValue("updated");
    const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture(
      { reconcileAccount: metadata },
      async (_id, value) => {
        if (value.accessToken === "access.rotated.token") {
          entered.resolve();
          await release.promise;
        }
      },
    );
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    metadata.mockClear();
    const statePath = path.join(dataDirectory, "native-auth-mode.json");
    const beforeState = await fs.readFile(statePath, "utf8");
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated"));
    const get = vi.spyOn(vault, "get");
    const controller = new AbortController();
    const deadline = new Error("caller deadline");
    const running = manager.interfaceCredential(ACCOUNT_A, controller.signal);
    const outcome = running.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await entered.promise;
    const callsBeforeAbort = get.mock.calls.length;
    controller.abort(deadline);
    let queuedSettled = false;
    const queued = manager.interfaceCredential(ACCOUNT_B).then((value) => {
      queuedSettled = true;
      return value;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(queuedSettled).toBe(false);
      expect(get).toHaveBeenCalledTimes(callsBeforeAbort);
      expect(await fs.readFile(statePath, "utf8")).toBe(beforeState);
    } finally {
      release.resolve();
      await Promise.allSettled([running, queued]);
    }
    await expect(outcome).resolves.toEqual({ error: deadline });
    expect(get).toHaveBeenCalledTimes(callsBeforeAbort);
    expect(metadata).not.toHaveBeenCalled();
    expect(await fs.readFile(statePath, "utf8")).toBe(beforeState);
    expect((await vault.get(ACCOUNT_A))?.accessToken).toBe("access.rotated.token");
  });

  it("finishes an admitted state write under lock but does not start metadata after abort", async () => {
    const entered = deferred();
    const release = deferred();
    let holdStateWrite = false;
    const metadata = vi.fn().mockResolvedValue("updated");
    const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture(
      { reconcileAccount: metadata },
      undefined,
      undefined,
      {
        beforeStateWrite: async () => {
          if (!holdStateWrite) return;
          entered.resolve();
          await release.promise;
        },
      },
    );
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    metadata.mockClear();
    const statePath = path.join(dataDirectory, "native-auth-mode.json");
    const beforeState = await fs.readFile(statePath, "utf8");
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated"));
    holdStateWrite = true;
    const controller = new AbortController();
    const deadline = new Error("caller deadline");
    const running = manager.interfaceCredential(ACCOUNT_A, controller.signal);
    const outcome = running.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await entered.promise;
    controller.abort(deadline);
    let queuedSettled = false;
    const queued = manager.interfaceCredential(ACCOUNT_B).then((value) => {
      queuedSettled = true;
      return value;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(queuedSettled).toBe(false);
      expect(await fs.readFile(statePath, "utf8")).toBe(beforeState);
    } finally {
      release.resolve();
      await Promise.allSettled([running, queued]);
    }
    await expect(outcome).resolves.toEqual({ error: deadline });
    expect(metadata).not.toHaveBeenCalled();
    expect(await fs.readFile(statePath, "utf8")).not.toBe(beforeState);
    expect((await vault.get(ACCOUNT_A))?.accessToken).toBe("access.rotated.token");
    // A completed disk write must still be reflected in memory despite abort.
    holdStateWrite = false;
    await expect(manager.interfaceCredential(ACCOUNT_A)).resolves.toMatchObject({
      accessToken: "access.rotated.token",
    });
    expect(metadata).not.toHaveBeenCalled();
  });

  it("does not treat an untracked but parseable automatic-mode auth.json as no native owner", async () => {
    const { manager } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("unchanged"),
    });
    await expect(manager.status()).resolves.toMatchObject({
      mode: "automatic-router",
      activeAccountId: null,
      observedAccount: null,
      available: true,
      errorCode: null,
    });
    const mutation = vi.fn().mockResolvedValue(undefined);
    await expect(
      manager.withInactiveNativeCredentialMutation(ACCOUNT_A, mutation),
    ).rejects.toMatchObject({ code: "NATIVE_STATUS_UNAVAILABLE" });
    expect(mutation).not.toHaveBeenCalled();
  });

  it("blocks an active native login but permits an unrelated existing credential", async () => {
    const { manager } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("unchanged"),
    });
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    const replaceActive = vi.fn().mockResolvedValue(undefined);
    await expect(
      manager.withInactiveNativeCredentialMutation(ACCOUNT_A, replaceActive),
    ).rejects.toMatchObject({ code: "ACTIVE_NATIVE_ACCOUNT" });
    expect(replaceActive).not.toHaveBeenCalled();

    const replaceOther = vi.fn().mockResolvedValue("updated");
    await expect(
      manager.withInactiveNativeCredentialMutation(ACCOUNT_B, replaceOther),
    ).resolves.toBe("updated");
    expect(replaceOther).toHaveBeenCalledOnce();
  });

  it("treats a manual native login as Codex-owned and reads its rotated access token", async () => {
    const { manager, vault, codexHome } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("unchanged"),
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    expect(manager.ownsNativeRefreshToken(ACCOUNT_A)).toBe(true);
    expect(manager.ownsNativeRefreshToken(ACCOUNT_B)).toBe(false);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"));

    await expect(manager.interfaceCredential(ACCOUNT_A)).resolves.toMatchObject({
      accessToken: "access.native-rotated.token",
      providerAccountId: "provider-a",
    });
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-native-rotated");
    await expect(manager.interfaceCredential(ACCOUNT_B)).resolves.toBeUndefined();
  });

  it("blocks credential replacement when native status loses its active ID", async () => {
    let encryptionAvailable = true;
    const { manager } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("unchanged") },
      undefined,
      undefined,
      {
        secureStorage: {
          ...secureStorage,
          isEncryptionAvailable: () => encryptionAvailable,
        },
      },
    );
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    encryptionAvailable = false;
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: null,
      available: false,
      errorCode: "secure-storage-unavailable",
    });
    const mutation = vi.fn().mockResolvedValue(undefined);
    await expect(
      manager.withInactiveNativeCredentialMutation(ACCOUNT_B, mutation),
    ).rejects.toMatchObject({ code: "NATIVE_STATUS_UNAVAILABLE" });
    expect(mutation).not.toHaveBeenCalled();
  });

  it("blocks existing-account replacement while a native transition journal needs recovery", async () => {
    const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("unchanged"),
    });
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    const statePath = path.join(dataDirectory, "native-auth-mode.json");
    const state = JSON.parse(await fs.readFile(statePath, "utf8")) as Record<string, unknown>;
    await fs.writeFile(statePath, `${JSON.stringify({ ...state, operation: "installing" })}\n`);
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
      available: false,
      errorCode: "recovery-required",
    });
    const mutation = vi.fn().mockResolvedValue(undefined);
    await expect(
      reopened.withInactiveNativeCredentialMutation(ACCOUNT_B, mutation),
    ).rejects.toMatchObject({ code: "NATIVE_STATUS_UNAVAILABLE" });
    expect(mutation).not.toHaveBeenCalled();
  });

  it("holds a credential import ahead of a native transition, which installs the new secret", async () => {
    const entered = deferred();
    const release = deferred();
    const { manager, vault, codexHome } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("unchanged"),
    });
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    const importCredential = manager.withInactiveNativeCredentialMutation(ACCOUNT_B, async () => {
      entered.resolve();
      await release.promise;
      await vault.put(ACCOUNT_B, credential("provider-b", "imported"));
    });
    await entered.promise;
    const transition = manager.activateInterfaceAccountWhileStopped(ACCOUNT_B);
    expect(await fs.readFile(path.join(codexHome, "auth.json"), "utf8")).toContain("refresh-a");
    release.resolve();
    await importCredential;
    await transition;
    expect(await fs.readFile(path.join(codexHome, "auth.json"), "utf8")).toContain(
      "refresh-imported",
    );
  });

  it("rejects an import queued behind a transition that makes its account native", async () => {
    const entered = deferred();
    const release = deferred();
    const { manager } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("unchanged") },
      undefined,
      undefined,
      {
        beforeAuthWrite: async (raw) => {
          if (!raw.includes("refresh-b")) return;
          entered.resolve();
          await release.promise;
        },
      },
    );
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    const transition = manager.activateInterfaceAccountWhileStopped(ACCOUNT_B);
    await entered.promise;
    const mutation = vi.fn().mockResolvedValue(undefined);
    const importCredential = manager.withInactiveNativeCredentialMutation(ACCOUNT_B, mutation);
    release.resolve();
    await transition;
    await expect(importCredential).rejects.toMatchObject({ code: "ACTIVE_NATIVE_ACCOUNT" });
    expect(mutation).not.toHaveBeenCalled();
  });

  it("offers an explicit choice for a conflicting saved account and adopts Codex only after confirmation", async () => {
    const { manager, vault, codexHome } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("updated"),
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "codex-b"));

    const pending = await manager.status();
    expect(pending).toMatchObject({
      mode: "native-manual",
      activeAccountId: null,
      available: false,
      errorCode: "native-auth-drift",
      credentialConflict: { accountId: ACCOUNT_B },
    });
    expect((await vault.get(ACCOUNT_B))?.refreshToken).toBe("refresh-b");

    await manager.adoptNativeCredentialConflict(
      ACCOUNT_B,
      pending.credentialConflict!.observedAuthSha256,
      pending.credentialConflict!.savedCredentialSha256,
    );
    expect((await vault.get(ACCOUNT_B))?.refreshToken).toBe("refresh-codex-b");
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: ACCOUNT_B,
      available: true,
      errorCode: null,
    });
  });

  it("restores the saved credential instead of overwriting it when that option is chosen", async () => {
    const { manager, vault, codexHome } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("updated"),
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "codex-b"));
    const conflict = (await manager.status()).credentialConflict;
    expect(conflict).not.toBeNull();

    await manager.restoreSavedNativeCredentialWhileStopped(
      ACCOUNT_B,
      conflict!.observedAuthSha256,
      conflict!.savedCredentialSha256,
    );
    expect((await vault.get(ACCOUNT_B))?.refreshToken).toBe("refresh-b");
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-b", refresh_token: "refresh-b" },
    });
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: ACCOUNT_B,
      available: true,
      errorCode: null,
    });
  });

  it("rejects confirmation when Codex changes accounts after the warning was shown", async () => {
    const { manager, vault, codexHome } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("updated"),
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "codex-b"));
    const conflict = (await manager.status()).credentialConflict;
    expect(conflict).not.toBeNull();
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "changed-b"));

    await expect(
      manager.adoptNativeCredentialConflict(
        ACCOUNT_B,
        conflict!.observedAuthSha256,
        conflict!.savedCredentialSha256,
      ),
    ).rejects.toMatchObject({ code: "native-auth-drift" });
    await expect(
      manager.restoreSavedNativeCredentialWhileStopped(
        ACCOUNT_B,
        conflict!.observedAuthSha256,
        conflict!.savedCredentialSha256,
      ),
    ).rejects.toMatchObject({ code: "native-auth-drift" });
    expect((await vault.get(ACCOUNT_B))?.refreshToken).toBe("refresh-b");
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { refresh_token: "refresh-changed-b" },
    });
  });

  it("does not overwrite a saved credential refreshed after the warning", async () => {
    const { manager, vault, codexHome } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("updated"),
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "codex-b"));
    const conflict = (await manager.status()).credentialConflict;
    expect(conflict).not.toBeNull();
    await vault.put(ACCOUNT_B, credential("provider-b", "refreshed-b"));

    await expect(
      manager.adoptNativeCredentialConflict(
        ACCOUNT_B,
        conflict!.observedAuthSha256,
        conflict!.savedCredentialSha256,
      ),
    ).rejects.toMatchObject({ code: "native-auth-drift" });
    expect((await vault.get(ACCOUNT_B))?.refreshToken).toBe("refresh-refreshed-b");
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { refresh_token: "refresh-codex-b" },
    });
  });

  it("restores the newly refreshed saved credential when preflight updates it", async () => {
    const vaultRef: { current?: CredentialVault } = {};
    const { manager, vault, codexHome } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("updated") },
      undefined,
      undefined,
      {
        ensureFreshCredential: async (id) => {
          if (id === ACCOUNT_B) {
            await vaultRef.current!.put(ACCOUNT_B, credential("provider-b", "refreshed-b"));
          }
          return true;
        },
      },
    );
    vaultRef.current = vault;
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "codex-b"));
    const conflict = (await manager.status()).credentialConflict;
    expect(conflict).not.toBeNull();

    await manager.restoreSavedNativeCredentialWhileStopped(
      ACCOUNT_B,
      conflict!.observedAuthSha256,
      conflict!.savedCredentialSha256,
    );
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { refresh_token: "refresh-refreshed-b" },
    });
  });

  it("prefers a buffered paid interface login, keeps it last by routing priority, and falls back to Free", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-interface-selection-"));
    tempDirectories.push(root);
    const remaining = new Map<AccountId, number>([
      [ACCOUNT_A, 80],
      [ACCOUNT_B, 80],
      [ACCOUNT_C, 80],
    ]);
    const entries: ManagedAccount[] = [
      { ...account(ACCOUNT_A), plan: "free", routingPriority: 1 },
      { ...account(ACCOUNT_B), plan: "plus", routingPriority: 3 },
      { ...account(ACCOUNT_C), plan: "pro", routingPriority: 1 },
    ];
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, credential("provider-a", "a")],
      [ACCOUNT_B, credential("provider-b", "b")],
      [ACCOUNT_C, credential("provider-c", "c")],
    ]);
    let policy: AutomaticRoutingPolicy = {
      strategy: "active-first",
      activeAccountId: null,
      roundRobinCursorAccountId: null,
      updatedAt: "2026-07-26T00:00:00.000Z",
    };
    const savePolicy = vi.fn().mockResolvedValue(undefined);
    const manager = await NativeAuthModeManager.open({
      dataDirectory: path.join(root, "data"),
      codexHome: path.join(root, ".codex"),
      accounts: accounts(undefined, entries),
      automaticPolicy: { get: () => Promise.resolve(policy), save: savePolicy },
      vault: {
        has: (id) => values.has(id),
        get: (id) => Promise.resolve(values.get(id) ?? null),
        put: () => Promise.resolve(),
        putIfUnchanged: testVaultCas,
        remove: () => Promise.resolve(false),
        close: () => Promise.resolve(),
      },
      quotaSnapshots: {
        latestForAccount: (id) => {
          const percent = remaining.get(id) ?? 0;
          return Promise.resolve({
            accountId: id,
            windows: [
              {
                kind: "weekly",
                remainingPercent: percent,
                usedPercent: 100 - percent,
                observedAt: "2026-07-26T00:00:00.000Z",
                source: "upstream",
                confidence: "exact",
              },
            ],
            capturedAt: "2026-07-26T00:00:00.000Z",
            staleAfter: "2026-07-26T01:00:00.000Z",
          });
        },
        save: () => Promise.resolve(),
      },
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });
    await expect(manager.selectInterfaceAccount()).resolves.toBe(ACCOUNT_C);
    await expect(manager.selectInterfaceAccount(ACCOUNT_C)).resolves.toBe(ACCOUNT_B);
    policy = { ...policy, accountPoolMode: "custom", customAccountIds: [ACCOUNT_C] };
    await expect(manager.selectInterfaceAccount(ACCOUNT_C)).rejects.toMatchObject({
      code: "credential-incomplete",
    });
    policy = { ...policy, accountPoolMode: "paid" };
    await expect(manager.selectInterfaceAccount(ACCOUNT_C)).resolves.toBe(ACCOUNT_B);
    policy = { ...policy, accountPoolMode: "free" };
    await expect(manager.selectInterfaceAccount(ACCOUNT_A)).rejects.toMatchObject({
      code: "credential-incomplete",
    });
    policy = { ...policy, accountPoolMode: "compatible" };
    values.delete(ACCOUNT_B);
    await expect(manager.selectInterfaceAccount(ACCOUNT_C)).resolves.toBe(ACCOUNT_A);
    values.set(ACCOUNT_B, credential("provider-b", "b"));
    remaining.set(ACCOUNT_C, 5);
    await expect(manager.selectInterfaceAccount()).resolves.toBe(ACCOUNT_B);
    remaining.set(ACCOUNT_B, 5);
    await expect(manager.selectInterfaceAccount()).resolves.toBe(ACCOUNT_A);
    remaining.set(ACCOUNT_B, 0);
    await expect(manager.selectInterfaceAccount()).resolves.toBe(ACCOUNT_A);
    await expect(manager.selectInterfaceAccount(ACCOUNT_A)).resolves.toBe(ACCOUNT_C);
    remaining.set(ACCOUNT_C, 0);
    await expect(manager.selectInterfaceAccount(ACCOUNT_A)).rejects.toMatchObject({
      code: "credential-incomplete",
    });
    await expect(fs.access(path.join(root, ".codex", "auth.json"))).rejects.toThrow();
    expect(manager.interfaceAccountId()).toBeNull();
    expect(savePolicy).not.toHaveBeenCalled();
  });

  it("installs a buffered interface account, follows Codex token rotation and restores the baseline", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-interface-role-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    const baseline = auth("native-original", "original");
    await fs.writeFile(path.join(codexHome, "auth.json"), baseline, { mode: 0o600 });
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
      putIfUnchanged: testVaultCas,
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      quotaSnapshots: {
        latestForAccount: (id) =>
          Promise.resolve({
            accountId: id,
            windows: [
              {
                kind: "weekly",
                remainingPercent: id === ACCOUNT_A ? 5 : 80,
                usedPercent: id === ACCOUNT_A ? 95 : 20,
                observedAt: "2026-07-26T00:00:00.000Z",
                source: "upstream",
                confidence: "exact",
              },
            ],
            capturedAt: "2026-07-26T00:00:00.000Z",
            staleAfter: "2026-07-26T01:00:00.000Z",
          }),
        save: () => Promise.resolve(),
      },
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
      now: () => new Date("2026-07-26T00:00:00.000Z"),
    });
    await expect(manager.selectInterfaceAccount()).resolves.toBe(ACCOUNT_B);
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_B);
    expect(manager.interfaceAccountId()).toBe(ACCOUNT_B);
    await expect(manager.status()).resolves.toMatchObject({
      mode: "automatic-router",
      activeAccountId: ACCOUNT_B,
      available: true,
    });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-b", "rotated"), {
      mode: 0o600,
    });
    await expect(manager.interfaceCredential(ACCOUNT_B)).resolves.toMatchObject({
      accessToken: "access.rotated.token",
    });
    expect((await vault.get(ACCOUNT_B))?.refreshToken).toBe("refresh-rotated");
    await manager.restoreAutomaticBaselineWhileStopped();
    expect(manager.interfaceAccountId()).toBeNull();
    expect(await fs.readFile(path.join(codexHome, "auth.json"), "utf8")).toBe(baseline);
  });

  it("does not let an in-flight interface observation restore A after switching the native login to B", async () => {
    const entered = deferred();
    const release = deferred();
    const bWritten = deferred();
    let heldFirstObservation = false;
    const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture(
      {
        reconcileAccount: async (_id, observed) => {
          if (observed?.accessToken === "access.rotated-a.token" && !heldFirstObservation) {
            heldFirstObservation = true;
            entered.resolve();
            await release.promise;
          }
          return "updated";
        },
      },
      undefined,
      (raw) => {
        if (raw.includes('"provider-b"')) bWritten.resolve();
      },
    );
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated-a"), {
      mode: 0o600,
    });

    const observingA = manager.interfaceCredential(ACCOUNT_A);
    await entered.promise;
    const switchingToB = manager.activateInterfaceAccountWhileStopped(ACCOUNT_B);
    let bWroteBeforeAResumed: boolean;
    try {
      bWroteBeforeAResumed = await Promise.race([
        bWritten.promise.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
    } finally {
      release.resolve();
    }
    await Promise.all([observingA, switchingToB]);

    expect(bWroteBeforeAResumed).toBe(false);
    expect(manager.interfaceAccountId()).toBe(ACCOUNT_B);
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-rotated-a");
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-b" },
    });
    expect(
      JSON.parse(await fs.readFile(path.join(dataDirectory, "native-auth-mode.json"), "utf8")),
    ).toMatchObject({ interfaceAccountId: ACCOUNT_B, operation: null });
  });

  it("does not overwrite a newer observed native token with an older in-flight observation", async () => {
    const entered = deferred();
    const release = deferred();
    const newCommitted = deferred();
    const { manager, vault, codexHome } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("updated") },
      async (_id, observed) => {
        if (observed.accessToken === "access.rotated-old.token") {
          entered.resolve();
          await release.promise;
        }
        if (observed.accessToken === "access.rotated-new.token") newCommitted.resolve();
      },
    );
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated-old"), {
      mode: 0o600,
    });

    const observingOld = manager.interfaceCredential(ACCOUNT_A);
    await entered.promise;
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated-new"), {
      mode: 0o600,
    });
    const observingNew = manager.interfaceCredential(ACCOUNT_A);
    let newCommittedBeforeOldResumed: boolean;
    try {
      newCommittedBeforeOldResumed = await Promise.race([
        newCommitted.promise.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
    } finally {
      release.resolve();
    }
    await Promise.all([observingOld, observingNew]);

    expect(newCommittedBeforeOldResumed).toBe(false);
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-rotated-new");
    await expect(manager.interfaceCredential(ACCOUNT_A)).resolves.toMatchObject({
      accessToken: "access.rotated-new.token",
    });
  });

  it("does not let status(A) restore automatic state after a native-manual switch to B", async () => {
    const entered = deferred();
    const release = deferred();
    const bWritten = deferred();
    let heldFirstObservation = false;
    const { manager, vault, codexHome } = await interfaceRaceFixture(
      {
        reconcileAccount: async (_id, observed) => {
          if (observed?.accessToken === "access.rotated-a.token" && !heldFirstObservation) {
            heldFirstObservation = true;
            entered.resolve();
            await release.promise;
          }
          return "updated";
        },
      },
      undefined,
      (raw) => {
        if (raw.includes('"provider-b"')) bWritten.resolve();
      },
    );
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated-a"), {
      mode: 0o600,
    });

    const statusA = manager.status();
    await entered.promise;
    const switchingToB = manager.activateAccountWhileStopped(ACCOUNT_B);
    let bWroteBeforeAResumed: boolean;
    try {
      bWroteBeforeAResumed = await Promise.race([
        bWritten.promise.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
    } finally {
      release.resolve();
    }
    await Promise.all([statusA, switchingToB]);

    expect(bWroteBeforeAResumed).toBe(false);
    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_B,
    });
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-rotated-a");
  });

  it.each(["native-manual", "automatic-router"] as const)(
    "observes rotated credentials without writes from renderer status in %s",
    async (mode) => {
      const metadata = vi.fn().mockResolvedValue("updated");
      const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture({
        reconcileAccount: metadata,
      });
      if (mode === "native-manual") await manager.activateAccountWhileStopped(ACCOUNT_A);
      else await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      const statePath = path.join(dataDirectory, "native-auth-mode.json");
      const stateBefore = await fs.readFile(statePath, "utf8");
      const credentialBefore = await vault.get(ACCOUNT_A);
      const put = vi.spyOn(vault, "putIfUnchanged");
      metadata.mockClear();
      const rotated = auth("provider-a", "native-rotated");
      await fs.writeFile(path.join(codexHome, "auth.json"), rotated, { mode: 0o600 });

      await expect(manager.status({ readOnly: true })).resolves.toMatchObject({
        mode,
        activeAccountId: ACCOUNT_A,
        errorCode: null,
      });
      expect(await vault.get(ACCOUNT_A)).toEqual(credentialBefore);
      expect(await fs.readFile(statePath, "utf8")).toBe(stateBefore);
      expect(await fs.readFile(path.join(codexHome, "auth.json"), "utf8")).toBe(rotated);
      expect(put).not.toHaveBeenCalled();
      expect(metadata).not.toHaveBeenCalled();
      // Explicit credential synchronization still persists a legitimate rotation.
      await manager.interfaceCredential(ACCOUNT_A);
      expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-native-rotated");
    },
  );

  it.each(["native-manual", "automatic-router"] as const)(
    "keeps confirmed OAuth enrollment after native status in %s",
    async (mode) => {
      const metadata = vi.fn().mockResolvedValue("updated");
      const { manager, vault, codexHome } = await interfaceRaceFixture({
        reconcileAccount: metadata,
      });
      if (mode === "native-manual") await manager.activateAccountWhileStopped(ACCOUNT_A);
      else await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"), {
        mode: 0o600,
      });

      await expect(manager.status()).resolves.toMatchObject({ errorCode: null });
      expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-native-rotated");
      await vault.put(ACCOUNT_A, credential("provider-a", "oauth"));
      await expect(manager.status()).resolves.toMatchObject({ errorCode: "native-auth-drift" });
      expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-oauth");

      await expect(manager.replaceAuthorizedActiveCredentialWhileStopped(ACCOUNT_A)).resolves.toBe(
        true,
      );
      await expect(manager.status()).resolves.toMatchObject({ errorCode: null });
      expect(
        JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8")),
      ).toMatchObject({
        tokens: { refresh_token: "refresh-oauth" },
      });
      expect(metadata).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["native-manual", "automatic-router"] as const)(
    "rejects native status after confirmed OAuth enrollment in %s",
    async (mode) => {
      const metadata = vi.fn().mockResolvedValue("updated");
      const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture({
        reconcileAccount: metadata,
      });
      if (mode === "native-manual") await manager.activateAccountWhileStopped(ACCOUNT_A);
      else await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      const beforeState = await fs.readFile(
        path.join(dataDirectory, "native-auth-mode.json"),
        "utf8",
      );
      await vault.put(ACCOUNT_A, credential("provider-a", "oauth"));
      await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"), {
        mode: 0o600,
      });

      await expect(manager.status()).resolves.toMatchObject({ errorCode: "native-auth-drift" });
      expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-oauth");
      expect(await fs.readFile(path.join(dataDirectory, "native-auth-mode.json"), "utf8")).toBe(
        beforeState,
      );
      expect(metadata).not.toHaveBeenCalled();

      await expect(manager.replaceAuthorizedActiveCredentialWhileStopped(ACCOUNT_A)).resolves.toBe(
        true,
      );
      await expect(manager.status()).resolves.toMatchObject({ errorCode: null });
    },
  );

  it.each(["native-manual", "automatic-router"] as const)(
    "rejects a concurrent vault rotation at compare-and-swap in %s",
    async (mode) => {
      const metadata = vi.fn().mockResolvedValue("updated");
      const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture({
        reconcileAccount: metadata,
      });
      if (mode === "native-manual") await manager.activateAccountWhileStopped(ACCOUNT_A);
      else await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      const beforeState = await fs.readFile(
        path.join(dataDirectory, "native-auth-mode.json"),
        "utf8",
      );
      vault.putIfUnchanged = async (id) => {
        await vault.put(id, credential("provider-a", "oauth-race"));
        return false;
      };
      await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"), {
        mode: 0o600,
      });

      await expect(manager.status()).resolves.toMatchObject({ errorCode: "native-auth-drift" });
      expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-oauth-race");
      expect(await fs.readFile(path.join(dataDirectory, "native-auth-mode.json"), "utf8")).toBe(
        beforeState,
      );
      expect(metadata).not.toHaveBeenCalled();
    },
  );

  it.each(["native-manual", "automatic-router"] as const)(
    "fails closed for a legacy state with mismatched vault tokens in %s",
    async (mode) => {
      const metadata = vi.fn().mockResolvedValue("updated");
      const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture({
        reconcileAccount: metadata,
      });
      if (mode === "native-manual") await manager.activateAccountWhileStopped(ACCOUNT_A);
      else await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      const statePath = path.join(dataDirectory, "native-auth-mode.json");
      const state = JSON.parse(await fs.readFile(statePath, "utf8")) as Record<string, unknown>;
      delete state["trustedVaultCredentialDigest"];
      await fs.writeFile(statePath, `${JSON.stringify(state)}\n`);
      await vault.put(ACCOUNT_A, credential("provider-a", "oauth"));
      const reopened = await NativeAuthModeManager.open({
        dataDirectory,
        codexHome,
        accounts: accounts(),
        vault,
        metadata: { reconcileAccount: metadata },
        background: {
          pause: vi.fn().mockResolvedValue(undefined),
          resume: vi.fn(),
          resumeQuota: vi.fn(),
        },
        secureStorage,
        platform: "darwin",
      });
      await expect(reopened.status()).resolves.toMatchObject({ errorCode: "native-auth-drift" });
      expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-oauth");
      expect(metadata).not.toHaveBeenCalled();
    },
  );

  it.each(["native-manual", "automatic-router"] as const)(
    "adopts a legacy state only when native and vault token bundles agree in %s",
    async (mode) => {
      const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture({
        reconcileAccount: () => Promise.resolve("updated"),
      });
      if (mode === "native-manual") await manager.activateAccountWhileStopped(ACCOUNT_A);
      else await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      const statePath = path.join(dataDirectory, "native-auth-mode.json");
      const state = JSON.parse(await fs.readFile(statePath, "utf8")) as Record<string, unknown>;
      delete state["trustedVaultCredentialDigest"];
      await fs.writeFile(statePath, `${JSON.stringify(state)}\n`);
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

      await expect(reopened.status()).resolves.toMatchObject({ errorCode: null });
      const adopted = JSON.parse(await fs.readFile(statePath, "utf8")) as Record<string, unknown>;
      expect(adopted["trustedVaultCredentialDigest"]).toMatch(/^[a-f0-9]{64}$/u);
    },
  );

  it.each(["native-manual", "automatic-router"] as const)(
    "installs the latest OAuth vault credential after the pause in %s",
    async (mode) => {
      const { manager, vault, background, codexHome } = await interfaceRaceFixture({
        reconcileAccount: () => Promise.resolve("updated"),
      });
      if (mode === "native-manual") await manager.activateAccountWhileStopped(ACCOUNT_A);
      else await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      const entered = deferred();
      const release = deferred();
      background.pause.mockImplementation(() => {
        entered.resolve();
        return release.promise;
      });

      const replacing = manager.replaceAuthorizedActiveCredentialWhileStopped(ACCOUNT_A);
      await entered.promise;
      await vault.put(ACCOUNT_A, credential("provider-a", "oauth-during-pause"));
      release.resolve();
      await expect(replacing).resolves.toBe(true);
      expect(
        JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8")),
      ).toMatchObject({
        tokens: { refresh_token: "refresh-oauth-during-pause" },
      });
      await expect(manager.status()).resolves.toMatchObject({ errorCode: null });
    },
  );

  it("waits for an in-flight status synchronization before restoring automatic mode", async () => {
    const entered = deferred();
    const release = deferred();
    const { manager, codexHome, dataDirectory } = await interfaceRaceFixture({
      reconcileAccount: async () => {
        entered.resolve();
        await release.promise;
        return "updated";
      },
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"));
    const status = manager.status();
    await entered.promise;
    let completed = false;
    const restoring = manager.restoreAutomaticWhileStopped().then(() => {
      completed = true;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(completed).toBe(false);
    } finally {
      release.resolve();
    }
    await Promise.all([status, restoring]);
    expect(
      JSON.parse(await fs.readFile(path.join(dataDirectory, "native-auth-mode.json"), "utf8")),
    ).toMatchObject({
      mode: "automatic-router",
      activeAccountId: null,
      trustedVaultCredentialDigest: null,
    });
    await expect(manager.status()).resolves.toMatchObject({
      mode: "automatic-router",
      errorCode: null,
    });
  });

  it("waits for an in-flight status synchronization before removing active A", async () => {
    const entered = deferred();
    const release = deferred();
    const { manager, codexHome, dataDirectory } = await interfaceRaceFixture({
      reconcileAccount: async () => {
        entered.resolve();
        await release.promise;
        return "updated";
      },
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"));
    const status = manager.status();
    await entered.promise;
    let completed = false;
    const removing = manager.removeActiveAccountWhileStopped(ACCOUNT_A, ACCOUNT_B).then(() => {
      completed = true;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(completed).toBe(false);
    } finally {
      release.resolve();
    }
    await Promise.all([status, removing]);
    expect(
      JSON.parse(await fs.readFile(path.join(dataDirectory, "native-auth-mode.json"), "utf8")),
    ).toMatchObject({ mode: "native-manual", activeAccountId: ACCOUNT_B, operation: null });
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: ACCOUNT_B,
      errorCode: null,
    });
  });

  it("installs B's latest credential after the removal drain", async () => {
    const entered = deferred();
    const release = deferred();
    const pauseEntered = deferred();
    const pauseRelease = deferred();
    const { manager, vault, background, codexHome, dataDirectory } = await interfaceRaceFixture({
      reconcileAccount: async () => {
        entered.resolve();
        await release.promise;
        return "updated";
      },
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"));
    const status = manager.status();
    await entered.promise;
    background.pause.mockImplementation(() => {
      pauseEntered.resolve();
      return pauseRelease.promise;
    });
    const removing = manager.removeActiveAccountWhileStopped(ACCOUNT_A, ACCOUNT_B);
    await pauseEntered.promise;
    await vault.put(ACCOUNT_B, credential("provider-b", "oauth-during-pause"));
    release.resolve();
    pauseRelease.resolve();
    await Promise.all([status, removing]);
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-b", refresh_token: "refresh-oauth-during-pause" },
    });
    expect(
      JSON.parse(await fs.readFile(path.join(dataDirectory, "native-auth-mode.json"), "utf8")),
    ).toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_B,
      operation: null,
    });
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: ACCOUNT_B,
      errorCode: null,
    });
  });

  it.each(["native-manual", "automatic-router"] as const)(
    "repairs the trust digest after a post-CAS state-write failure in %s",
    async (mode) => {
      let failNextStateWrite = false;
      const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture(
        { reconcileAccount: () => Promise.resolve("updated") },
        undefined,
        undefined,
        {
          beforeStateWrite: () => {
            if (failNextStateWrite) {
              failNextStateWrite = false;
              return Promise.reject(new Error("injected state-write failure"));
            }
            return Promise.resolve();
          },
        },
      );
      if (mode === "native-manual") await manager.activateAccountWhileStopped(ACCOUNT_A);
      else await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
      const statePath = path.join(dataDirectory, "native-auth-mode.json");
      const beforeState = await fs.readFile(statePath, "utf8");
      await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"));
      failNextStateWrite = true;

      await expect(manager.status()).resolves.toMatchObject({ errorCode: "operation-failed" });
      expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-native-rotated");
      expect(await fs.readFile(statePath, "utf8")).toBe(beforeState);
      const version = (await vault.get(ACCOUNT_A))?.tokenVersion;

      await expect(manager.status()).resolves.toMatchObject({ errorCode: null });
      expect((await vault.get(ACCOUNT_A))?.tokenVersion).toBe(version);
      const repaired = JSON.parse(await fs.readFile(statePath, "utf8")) as Record<string, unknown>;
      expect(repaired["trustedVaultCredentialDigest"]).not.toBe(
        (JSON.parse(beforeState) as Record<string, unknown>)["trustedVaultCredentialDigest"],
      );
    },
  );

  it("compensates a failed activation to the post-sync trusted state", async () => {
    let failNextBWrite = false;
    const { manager, vault, codexHome, dataDirectory } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("updated") },
      undefined,
      undefined,
      {
        beforeAuthWrite: (raw) => {
          if (failNextBWrite && raw.includes('"provider-b"')) {
            failNextBWrite = false;
            return Promise.reject(new Error("injected auth-write failure"));
          }
          return Promise.resolve();
        },
      },
    );
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-rotated"));
    failNextBWrite = true;

    await expect(manager.activateAccountWhileStopped(ACCOUNT_B)).rejects.toThrow(
      "injected auth-write failure",
    );
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-native-rotated");
    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_A,
      errorCode: null,
    });
    const state = JSON.parse(
      await fs.readFile(path.join(dataDirectory, "native-auth-mode.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(state["trustedVaultCredentialDigest"]).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("serializes matched import observation with a newer native status rotation", async () => {
    const entered = deferred();
    const release = deferred();
    const { manager, vault, codexHome } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("updated") },
      undefined,
      undefined,
      { accountRepository: accounts("codex-auth-file") },
    );
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    const originalCas = vault.putIfUnchanged.bind(vault);
    vault.putIfUnchanged = async (id, expected, next) => {
      if (next.accessToken === "access.native-old.token") {
        entered.resolve();
        await release.promise;
      }
      return originalCas(id, expected, next);
    };
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-old"));

    const importing = manager.importCurrentAccount();
    await entered.promise;
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-new"));
    const status = manager.status();
    try {
      release.resolve();
      await expect(importing).resolves.toMatchObject({ kind: "matched" });
      await expect(status).resolves.toMatchObject({ errorCode: null });
    } finally {
      release.resolve();
    }
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-native-new");
    await expect(manager.status()).resolves.toMatchObject({ errorCode: null });
  });

  it("does not let status overtake a matched import paused during observation", async () => {
    const entered = deferred();
    const release = deferred();
    const { manager, vault, codexHome } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("updated") },
      undefined,
      undefined,
      { accountRepository: accounts("codex-auth-file") },
    );
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    const originalGet = vault.get.bind(vault);
    let gateNextGet = true;
    vault.get = async (id) => {
      if (id === ACCOUNT_A && gateNextGet) {
        gateNextGet = false;
        entered.resolve();
        await release.promise;
      }
      return originalGet(id);
    };
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-old"));
    const importing = manager.importCurrentAccount();
    await entered.promise;
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "native-new"));
    let statusCompleted = false;
    const status = manager.status().then((result) => {
      statusCompleted = true;
      return result;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(statusCompleted).toBe(false);
    } finally {
      release.resolve();
    }
    await expect(importing).resolves.toMatchObject({ kind: "matched" });
    await expect(status).resolves.toMatchObject({ errorCode: null });
    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-native-new");
  });

  it("installs the selected account's latest vault credential after the background drain", async () => {
    const pauseEntered = deferred();
    const releasePause = deferred();
    const { manager, vault, background, codexHome } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("updated"),
    });
    background.pause.mockImplementation(() => {
      pauseEntered.resolve();
      return releasePause.promise;
    });

    const switchingToB = manager.activateAccountWhileStopped(ACCOUNT_B);
    await pauseEntered.promise;
    await vault.put(ACCOUNT_B, {
      ...credential("provider-b", "rotated-b"),
      tokenVersion: 2,
    });
    releasePause.resolve();
    await switchingToB;

    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-b", refresh_token: "refresh-rotated-b" },
    });
  });

  it("does not reinstall a stale interface token when Codex rotates it during the pause", async () => {
    const pauseEntered = deferred();
    const releasePause = deferred();
    const { manager, vault, background, codexHome } = await interfaceRaceFixture({
      reconcileAccount: () => Promise.resolve("updated"),
    });
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    background.pause.mockImplementation(() => {
      pauseEntered.resolve();
      return releasePause.promise;
    });

    const reinstallingA = manager.activateInterfaceAccountWhileStopped(ACCOUNT_A);
    await pauseEntered.promise;
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "rotated-a"), {
      mode: 0o600,
    });
    releasePause.resolve();
    await reinstallingA;

    expect((await vault.get(ACCOUNT_A))?.refreshToken).toBe("refresh-rotated-a");
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-a", refresh_token: "refresh-rotated-a" },
    });
  });

  it("restores an original account through ensureFreshCredential without acquiring the credential mutex recursively", async () => {
    const managerRef: { current?: NativeAuthModeManager } = {};
    const baseline = auth("provider-a", "a");
    const { manager, codexHome } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("updated") },
      undefined,
      undefined,
      {
        baselineAuth: baseline,
        ensureFreshCredential: async (id) => {
          if (managerRef.current === undefined)
            throw new Error("Native auth manager is unavailable");
          await managerRef.current.interfaceCredential(id);
          return true;
        },
      },
    );
    managerRef.current = manager;
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_B);

    await manager.restoreAutomaticBaselineWhileStopped();

    expect(manager.interfaceAccountId()).toBeNull();
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-a", refresh_token: "refresh-a" },
    });
  }, 3_000);

  it("refreshes an expired automatic baseline before pausing refresh admission", async () => {
    let paused = false;
    const fixtureVault: { current?: CredentialVault } = {};
    const ensureFreshCredential = vi.fn(async (id: AccountId) => {
      if (id !== ACCOUNT_A) return true;
      if (paused) return false;
      if (fixtureVault.current === undefined) throw new Error("Vault not ready");
      await fixtureVault.current.put(ACCOUNT_A, credential("provider-a", "fresh-baseline"));
      return true;
    });
    const { manager, vault, background, codexHome } = await interfaceRaceFixture(
      { reconcileAccount: () => Promise.resolve("updated") },
      undefined,
      undefined,
      {
        baselineAuth: auth("provider-a", "old-baseline"),
        ensureFreshCredential,
      },
    );
    fixtureVault.current = vault;
    await vault.put(ACCOUNT_A, {
      ...credential("provider-a", "old-baseline"),
      expiresAt: "2026-07-25T00:00:00.000Z",
    });
    await manager.activateInterfaceAccountWhileStopped(ACCOUNT_B);
    background.pause.mockImplementation(() => {
      paused = true;
      return Promise.resolve();
    });
    background.resume.mockImplementation(() => {
      paused = false;
    });

    await manager.restoreAutomaticBaselineWhileStopped();

    expect(ensureFreshCredential).toHaveBeenCalledWith(ACCOUNT_A);
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-a", refresh_token: "refresh-fresh-baseline" },
    });
  });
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
      putIfUnchanged: testVaultCas,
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

  it("does not match a different native user to the sole opaque saved credential in a shared context", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-opaque-context-"));
    tempDirectories.push(root);
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    const providerAccountId = "shared-provider-context";
    const savedEmail = "saved-k12@example.com";
    const otherEmail = "other-k12@example.com";
    const savedCredential = credential(providerAccountId, "opaque-old");
    const values = new Map<AccountId, OAuthCredentialSecret>([[ACCOUNT_A, savedCredential]]);
    const reconcileAccount = vi.fn().mockResolvedValue("updated");
    const vault: CredentialVault = {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      putIfUnchanged: testVaultCas,
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    await fs.writeFile(path.join(codexHome, "auth.json"), auth(providerAccountId, "opaque-old"), {
      mode: 0o600,
    });
    const manager = await NativeAuthModeManager.open({
      dataDirectory: path.join(root, "data"),
      codexHome,
      accounts: sharedContextAccounts(providerAccountId, [{ id: ACCOUNT_A, email: savedEmail }]),
      vault,
      metadata: { reconcileAccount },
      background: {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      },
      secureStorage,
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: ACCOUNT_A,
      observedAccount: { state: "matched", accountId: ACCOUNT_A },
    });
    await fs.writeFile(
      path.join(codexHome, "auth.json"),
      auth(providerAccountId, "opaque-rotated"),
      { mode: 0o600 },
    );
    await expect(manager.status()).resolves.toMatchObject({
      activeAccountId: ACCOUNT_A,
      observedAccount: { state: "matched", accountId: ACCOUNT_A },
    });
    const lastTrustedCredential = await vault.get(ACCOUNT_A);
    expect(lastTrustedCredential?.refreshToken).toBe("refresh-opaque-rotated");
    reconcileAccount.mockClear();

    const otherToken = jwt({
      email: otherEmail,
      sub: "subject-other",
      "https://api.openai.com/auth": { chatgpt_account_id: providerAccountId },
    });
    await fs.writeFile(
      path.join(codexHome, "auth.json"),
      `${JSON.stringify({
        OPENAI_API_KEY: null,
        auth_mode: "chatgpt",
        tokens: {
          access_token: otherToken,
          refresh_token: "refresh-other",
          id_token: otherToken,
          account_id: providerAccountId,
        },
      })}\n`,
      { mode: 0o600 },
    );

    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: null,
      observedAccount: { state: "unmanaged", accountId: null, email: otherEmail },
    });
    expect(await vault.get(ACCOUNT_A)).toEqual(lastTrustedCredential);
    expect(reconcileAccount).not.toHaveBeenCalled();
  });

  it("rejects an observed account switch whose native tokens do not match the vault", async () => {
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
      putIfUnchanged: testVaultCas,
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
      activeAccountId: null,
      observedAccount: null,
      errorCode: "native-auth-drift",
    });
    expect((await vault.get(ACCOUNT_B))?.refreshToken).toBe("refresh-b");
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
        putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
      [ACCOUNT_B, { ...credential("provider-b", "old"), expiresAt: "2026-07-25T00:00:00.000Z" }],
    ]);
    const vault: CredentialVault = {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      putIfUnchanged: testVaultCas,
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    let paused = false;
    const background = {
      pause: vi.fn(() => {
        paused = true;
        return Promise.resolve();
      }),
      resume: vi.fn(() => {
        paused = false;
      }),
      resumeQuota: vi.fn(() => {
        paused = false;
      }),
    };
    const ensureFreshCredential = vi.fn().mockResolvedValue(true);
    const ensureFreshNativeRestoreCredential = vi.fn((id: AccountId): Promise<boolean> => {
      if (id === ACCOUNT_B) {
        if (paused) return Promise.resolve(false);
        values.set(ACCOUNT_B, credential("provider-b", "fresh"));
      }
      return Promise.resolve(true);
    });
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      ensureFreshCredential,
      ensureFreshNativeRestoreCredential,
      background,
      secureStorage,
      platform: "darwin",
    });

    await manager.activateAccountWhileStopped(ACCOUNT_A);
    await manager.restoreAutomaticWhileStopped();

    expect(ensureFreshNativeRestoreCredential).toHaveBeenCalledExactlyOnceWith(ACCOUNT_B);
    expect(ensureFreshCredential).not.toHaveBeenCalledWith(ACCOUNT_B);
    expect(background.pause).toHaveBeenCalledTimes(2);
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: {
        account_id: "provider-b",
        refresh_token: "refresh-fresh",
      },
    });
  });

  it("defers an inactive native switch refresh until Codex is stopped", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-inactive-switch-"));
    tempDirectories.push(root);
    const dataDirectory = path.join(root, "data");
    const codexHome = path.join(root, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), auth("provider-a", "a"), {
      mode: 0o600,
    });
    const values = new Map<AccountId, OAuthCredentialSecret>([
      [ACCOUNT_A, credential("provider-a", "a")],
      [
        ACCOUNT_B,
        { ...credential("provider-b", "expired"), expiresAt: "2026-07-25T00:00:00.000Z" },
      ],
    ]);
    const vault: CredentialVault = {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      putIfUnchanged: testVaultCas,
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    let paused = false;
    const background = {
      pause: vi.fn(() => {
        paused = true;
        return Promise.resolve();
      }),
      resume: vi.fn(() => {
        paused = false;
      }),
      resumeQuota: vi.fn(() => {
        paused = false;
      }),
    };
    const ensureFreshCredential = vi.fn((id: AccountId) => Promise.resolve(id !== ACCOUNT_B));
    const ensureFreshNativeRestoreCredential = vi.fn((id: AccountId) => {
      if (id !== ACCOUNT_B || paused) return Promise.resolve(false);
      values.set(ACCOUNT_B, credential("provider-b", "fresh"));
      return Promise.resolve(true);
    });
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      ensureFreshCredential,
      ensureFreshNativeRestoreCredential,
      background,
      secureStorage,
      platform: "darwin",
    });
    await manager.activateAccountWhileStopped(ACCOUNT_A);

    await expect(manager.preflightAccount(ACCOUNT_B)).resolves.toBeUndefined();
    expect(ensureFreshCredential).not.toHaveBeenCalledWith(ACCOUNT_B);
    expect(ensureFreshNativeRestoreCredential).not.toHaveBeenCalled();
    await manager.activateAccountWhileStopped(ACCOUNT_B);

    expect(ensureFreshNativeRestoreCredential).toHaveBeenCalledExactlyOnceWith(ACCOUNT_B);
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-b", refresh_token: "refresh-fresh" },
    });
    await expect(manager.status()).resolves.toMatchObject({
      mode: "native-manual",
      activeAccountId: ACCOUNT_B,
      available: true,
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
      activeAccountId: null,
      errorCode: "native-auth-drift",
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
      [ACCOUNT_B, { ...credential("provider-b", "b"), expiresAt: "2026-07-25T00:00:00.000Z" }],
    ]);
    const vault: CredentialVault = {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      putIfUnchanged: testVaultCas,
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    const manager = await NativeAuthModeManager.open({
      dataDirectory,
      codexHome,
      accounts: accounts(),
      vault,
      ensureFreshCredential: (id) => Promise.resolve(id !== ACCOUNT_B),
      ensureFreshNativeRestoreCredential: async (id) => {
        if (id !== ACCOUNT_B) return false;
        await vault.put(id, credential("provider-b", "fresh-removal"));
        return true;
      },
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
    expect(JSON.parse(await fs.readFile(path.join(codexHome, "auth.json"), "utf8"))).toMatchObject({
      tokens: { account_id: "provider-b", refresh_token: "refresh-fresh-removal" },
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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

  it.each([undefined, "auto", "keyring", "ephemeral"])(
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
        putIfUnchanged: testVaultCas,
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
      expect((await manager.status({ readOnly: true })).fileStoreSetupAvailable).toBe(
        store === undefined || store === "auto" ? true : undefined,
      );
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
      putIfUnchanged: testVaultCas,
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
        putIfUnchanged: testVaultCas,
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
        putIfUnchanged: testVaultCas,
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
      putIfUnchanged: testVaultCas,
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

  it.each([
    ["installing", "automatic-router", null],
    ["restoring", "native-manual", ACCOUNT_A],
  ] as const)(
    "leaves an interrupted %s journal and valid backup untouched when restoration cannot be verified",
    async (operation, mode, activeAccountId) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-auth-interrupted-"));
      tempDirectories.push(root);
      const dataDirectory = path.join(root, "data");
      const codexHome = path.join(root, ".codex");
      await fs.mkdir(dataDirectory, { recursive: true });
      await fs.mkdir(codexHome, { recursive: true });
      const baseline = auth("native-original", "baseline");
      const current = auth("provider-a", "a");
      const state = `${JSON.stringify({
        schemaVersion: 1,
        mode,
        activeAccountId,
        interfaceAccountId: null,
        originalAuthCiphertext: secureStorage.encryptString(baseline).toString("base64"),
        installedAuthSha256: null,
        trustedVaultCredentialDigest: null,
        operation,
        updatedAt: "2026-07-26T00:00:00.000Z",
      })}\n`;
      const statePath = path.join(dataDirectory, "native-auth-mode.json");
      const authPath = path.join(codexHome, "auth.json");
      await fs.writeFile(statePath, state, { mode: 0o600 });
      await fs.writeFile(authPath, current, { mode: 0o600 });
      const savedCredential = credential("provider-a", "a");
      const put = vi.fn().mockResolvedValue(undefined);
      const putIfUnchanged = vi.fn().mockResolvedValue(false);
      const remove = vi.fn().mockResolvedValue(false);
      const background = {
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn(),
        resumeQuota: vi.fn(),
      };
      const manager = await NativeAuthModeManager.open({
        dataDirectory,
        codexHome,
        accounts: accounts(undefined, [account(ACCOUNT_A)]),
        vault: {
          has: () => true,
          get: () => Promise.resolve(savedCredential),
          put,
          putIfUnchanged,
          remove,
          close: () => Promise.resolve(),
        },
        background,
        secureStorage,
        platform: "darwin",
      });

      await expect(manager.status()).resolves.toMatchObject({ errorCode: "recovery-required" });
      await expect(manager.restoreAutomaticWhileStopped()).rejects.toMatchObject({
        code: "recovery-required",
      });
      expect(await fs.readFile(statePath, "utf8")).toBe(state);
      expect(await fs.readFile(authPath, "utf8")).toBe(current);
      expect(put).not.toHaveBeenCalled();
      expect(putIfUnchanged).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(background.resume).not.toHaveBeenCalled();
      expect(background.resumeQuota).not.toHaveBeenCalled();
    },
  );
});
