import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  RefreshCoordinator,
  type OAuthCredentialVaultPort,
  type OAuthRefreshClient,
  type OAuthStoredCredential,
} from "../../packages/auth/src/index.js";
import {
  accountId,
  type AccountId,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
  type VersionedEntity,
} from "../../packages/core/src/index.js";
import {
  CodexIntegrationService,
  ConfigurationMutationLeaseManager,
  createBoundCodexConfig,
  type CodexBindingPaths,
} from "../../packages/codex-integration/src/index.js";
import { atomicWriteFile, withFileOperationRetry } from "../../packages/platform-node/src/index.js";
import {
  openMetadataDatabase,
  SqliteAccountRepository,
  type MetadataDatabase,
} from "../../packages/storage/src/index.js";
import { afterEach, describe, expect, it } from "vitest";

import { getConnection } from "../../packages/storage/src/database/metadata-database.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000721");
const NOW = "2026-07-23T00:00:00.000Z";
const CONNECTION = {
  baseUrl: "http://127.0.0.1:48537/v1",
  bearerToken: "chaos-local-router-token",
} as const;
const temporaryDirectories: string[] = [];
const databases = new Set<MetadataDatabase>();

function account(id: AccountId = ACCOUNT_ID): ManagedAccount {
  return {
    id,
    email: "chaos@example.com",
    normalizedEmail: "chaos@example.com",
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function paths(root: string): CodexBindingPaths {
  const integration = join(root, "integration");
  return {
    configPath: join(root, "config.toml"),
    statePath: join(integration, "binding-state.json"),
    backupPath: join(integration, "config-backup.json"),
    leasePath: join(integration, "configuration-mutation.lock"),
    backupDirectory: join(integration, "backups"),
  };
}

function integration(
  bindingPaths: CodexBindingPaths,
  fileSystem?: ConstructorParameters<typeof CodexIntegrationService>[0]["fileSystem"],
): CodexIntegrationService {
  return new CodexIntegrationService({
    paths: bindingPaths,
    leaseManager: new ConfigurationMutationLeaseManager({
      leasePath: bindingPaths.leasePath,
      owner: "desktop",
      leaseTtlMs: 250,
      waitTimeoutMs: 500,
      pollIntervalMs: 5,
    }),
    routerVerifier: { verify: () => Promise.resolve(true) },
    ...(fileSystem === undefined ? {} : { fileSystem }),
    now: () => Date.parse(NOW),
  });
}

class ChaosRepository implements AccountRepository {
  public readonly versioned: VersionedEntity<ManagedAccount> = {
    entity: account(),
    revision: 1,
  };
  public failUpdates = true;

  public list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([this.versioned]);
  }

  public findById(id: AccountId): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(id === ACCOUNT_ID ? this.versioned : null);
  }

  public findByNormalizedEmail(
    normalizedEmail: string,
  ): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(normalizedEmail === "chaos@example.com" ? this.versioned : null);
  }

  public create(entity: ManagedAccount): Promise<VersionedEntity<ManagedAccount>> {
    return Promise.resolve({ entity, revision: 1 });
  }

  public update(
    entity: ManagedAccount,
    expectedRevision: number,
  ): Promise<VersionedEntity<ManagedAccount>> {
    if (this.failUpdates) return Promise.reject(new Error("simulated metadata crash"));
    return Promise.resolve({ entity, revision: expectedRevision + 1 });
  }

  public remove(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

class ChaosVault implements OAuthCredentialVaultPort {
  public current: OAuthStoredCredential = {
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt: "2026-07-23T00:01:00.000Z",
    tokenVersion: 1,
  };
  public failWrites = false;

  public get(): Promise<OAuthStoredCredential> {
    return Promise.resolve(this.current);
  }

  public put(_id: AccountId, credential: OAuthStoredCredential): Promise<void> {
    if (this.failWrites) {
      return Promise.reject(new Error("simulated vault crash"));
    }
    this.current = credential;
    return Promise.resolve();
  }

  public remove(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

afterEach(async () => {
  for (const database of databases) database.close();
  databases.clear();
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe("chaos: transactional state and persistence", () => {
  it("rolls back a process failure during config replacement and preserves the original bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-switcher-config-chaos-"));
    temporaryDirectories.push(root);
    const bindingPaths = paths(root);
    const original = 'model_provider = "openai"\n';
    await atomicWriteFile(bindingPaths.configPath, original);
    let failConfigOnce = true;
    const service = integration(bindingPaths, {
      writeFile: async (target, content, signal) => {
        if (target === bindingPaths.configPath && failConfigOnce) {
          failConfigOnce = false;
          throw Object.assign(new Error("simulated process crash"), { code: "EBUSY" });
        }
        await atomicWriteFile(target, content, signal === undefined ? {} : { signal });
      },
    });

    await expect(service.connect({ consent: true, connection: CONNECTION })).rejects.toThrow(
      "simulated process crash",
    );
    await expect(readFile(bindingPaths.configPath, "utf8")).resolves.toBe(original);
    await expect(readFile(bindingPaths.statePath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(bindingPaths.backupPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("serializes two owners and recovers only an expired crashed-owner lease", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-switcher-lease-chaos-"));
    temporaryDirectories.push(root);
    const leasePath = join(root, "mutation.lock");
    const desktop = new ConfigurationMutationLeaseManager({
      leasePath,
      owner: "desktop",
      leaseTtlMs: 250,
      waitTimeoutMs: 500,
      pollIntervalMs: 5,
    });
    const recovery = new ConfigurationMutationLeaseManager({
      leasePath,
      owner: "codex-routerctl",
      leaseTtlMs: 250,
      waitTimeoutMs: 1_000,
      pollIntervalMs: 5,
    });
    const desktopLease = await desktop.acquire({ operation: "connect" });
    let secondEntered = false;
    const waiting = recovery.acquire({ operation: "disconnect" }).then((lease) => {
      secondEntered = true;
      return lease;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(secondEntered).toBe(false);
    await desktopLease.release();
    const recoveryLease = await waiting;
    await recoveryLease.release();

    const now = Date.now();
    await writeFile(
      leasePath,
      `${JSON.stringify({
        schemaVersion: 1,
        kind: "codex-configuration-mutation",
        leaseId: "crashed-lease",
        ownerInstanceId: "crashed-instance",
        owner: "desktop",
        operation: "connect",
        pid: 999_999,
        processStartedAt: now - 20_000,
        acquiredAt: now - 10_000,
        expiresAt: now - 5_000,
      })}\n`,
      { mode: 0o600 },
    );
    const recovered = await recovery.acquire({ operation: "repair" });
    expect(recovered.metadata.leaseId).not.toBe("crashed-lease");
    await recovered.release();
  });

  it("preserves corrupt ownership state for explicit recovery instead of guessing", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-switcher-corrupt-chaos-"));
    temporaryDirectories.push(root);
    const bindingPaths = paths(root);
    const service = integration(bindingPaths);
    await service.connect({ consent: true, connection: CONNECTION });
    await atomicWriteFile(bindingPaths.statePath, "{partial-state");

    await expect(service.inspect()).resolves.toMatchObject({
      code: "repair-required",
      bound: true,
    });
    await expect(service.repair()).rejects.toMatchObject({ code: "invalid-artifact" });
    expect(await readFile(bindingPaths.configPath, "utf8")).toContain("codex-switcher");
    await expect(readFile(bindingPaths.statePath, "utf8")).resolves.toBe("{partial-state");
  });

  it("keeps a rotated token after a metadata crash but not after a vault crash", async () => {
    const clock: Clock = { now: () => new Date(NOW) };
    const client: OAuthRefreshClient = {
      refresh: () =>
        Promise.resolve({
          accessToken: "new-access",
          refreshToken: "new-refresh",
          expiresInSeconds: 3_600,
        }),
    };

    const repository = new ChaosRepository();
    const vault = new ChaosVault();
    const coordinator = new RefreshCoordinator({
      repository,
      vault,
      client,
      clock,
      maxAttempts: 1,
    });
    await expect(coordinator.refresh(ACCOUNT_ID)).resolves.toMatchObject({ status: "refreshed" });
    expect(vault.current).toMatchObject({ refreshToken: "new-refresh", tokenVersion: 2 });
    await coordinator.dispose();

    const failingVault = new ChaosVault();
    failingVault.failWrites = true;
    const healthyRepository = new ChaosRepository();
    healthyRepository.failUpdates = false;
    const failingCoordinator = new RefreshCoordinator({
      repository: healthyRepository,
      vault: failingVault,
      client,
      clock,
      maxAttempts: 1,
    });
    await expect(failingCoordinator.refresh(ACCOUNT_ID)).resolves.toMatchObject({
      status: "failed",
    });
    expect(failingVault.current).toMatchObject({ refreshToken: "old-refresh", tokenVersion: 1 });
    await failingCoordinator.dispose();
  });

  it("bounds Windows-style locked-file retries and succeeds only after the lock clears", async () => {
    let attempts = 0;
    const delays: number[] = [];
    const result = await withFileOperationRetry(
      () => {
        attempts += 1;
        if (attempts < 6) {
          return Promise.reject(Object.assign(new Error("locked"), { code: "EBUSY" }));
        }
        return Promise.resolve("written");
      },
      {
        random: () => 0,
        sleep: (delayMs) => {
          delays.push(delayMs);
          return Promise.resolve();
        },
      },
    );

    expect(result).toBe("written");
    expect(attempts).toBe(6);
    expect(delays).toEqual([25, 50, 100, 200, 400]);
  });

  it("fails one SQLITE_BUSY transaction without partial data, then recovers after unlock", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-switcher-database-chaos-"));
    temporaryDirectories.push(root);
    const databasePath = join(root, "metadata.sqlite3");
    const database = await openMetadataDatabase(databasePath, { now: () => NOW });
    databases.add(database);
    getConnection(database).exec("PRAGMA busy_timeout = 25");
    const repository = new SqliteAccountRepository(database);
    const blocker = new DatabaseSync(databasePath, { timeout: 25 });
    blocker.exec("BEGIN IMMEDIATE");
    try {
      await expect(repository.create(account())).rejects.toThrow(/locked|busy/iu);
      await expect(repository.findById(ACCOUNT_ID)).resolves.toBeNull();
    } finally {
      blocker.exec("ROLLBACK");
      blocker.close();
    }

    await expect(repository.create(account())).resolves.toMatchObject({
      entity: { id: ACCOUNT_ID },
      revision: 0,
    });
  });

  it("keeps a valid unmanaged config recoverable after the app state disappears", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-switcher-orphan-chaos-"));
    temporaryDirectories.push(root);
    const bindingPaths = paths(root);
    await atomicWriteFile(
      bindingPaths.configPath,
      createBoundCodexConfig('[profiles.default]\nmodel = "gpt-5.6-sol"\n', CONNECTION),
    );
    const service = integration(bindingPaths);

    await expect(service.inspect()).resolves.toMatchObject({ code: "bound-but-unmanaged" });
    await expect(service.repair()).resolves.toMatchObject({
      status: { code: "not-connected" },
    });
    const restored = await readFile(bindingPaths.configPath, "utf8");
    expect(restored).toContain("[profiles.default]");
    expect(restored).not.toContain("codex-switcher");
  });
});
