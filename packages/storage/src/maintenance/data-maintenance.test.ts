import { accountId } from "@codex-switcher/core";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { getConnection, openMetadataDatabase } from "../database/metadata-database.js";
import { openEncryptedCredentialVault, parseVaultDocument } from "../vault/encrypted-vault.js";
import { FileVaultDocumentStore } from "../vault/file-vault-document-store.js";
import type { VaultDocument, VaultDocumentStore } from "../vault/vault-document.js";
import type { MasterKeyProtector } from "../vault/vault-types.js";
import { DataMaintenanceError, DataMaintenanceService } from "./data-maintenance.js";

const TEST_ACCOUNT_ID = accountId("018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e31");
const TEST_ACCESS_TOKEN = "access-token-maintenance-fixture";
const timestamp = "2026-07-21T00:00:00.000Z";
const temporaryDirectories: string[] = [];

const keyProtector: MasterKeyProtector = {
  isAvailable: () => true,
  protect: (bytes) => Promise.resolve(Uint8Array.from(bytes, (byte) => byte ^ 0xa5)),
  unprotect: (bytes) => Promise.resolve(Uint8Array.from(bytes, (byte) => byte ^ 0xa5)),
};

async function createHarness(options: { readonly maxBackups?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-maintenance-"));
  temporaryDirectories.push(root);
  const database = await openMetadataDatabase(path.join(root, "metadata.sqlite"), {
    now: () => timestamp,
  });
  const vaultStore = new FileVaultDocumentStore(path.join(root, "credentials.vault.json"), {
    platform: "darwin",
  });
  const opened = await openEncryptedCredentialVault({ store: vaultStore, keyProtector });
  if (opened.state !== "ready") throw new Error(`Vault setup failed: ${opened.state}`);
  await opened.vault.put(TEST_ACCOUNT_ID, { accessToken: TEST_ACCESS_TOKEN, tokenVersion: 1 });
  await opened.vault.close();
  seedMetadata(database);

  let sequence = 0;
  const service = new DataMaintenanceService({
    database,
    vaultStore,
    backupRoot: path.join(root, "backups"),
    platform: "darwin",
    ...(options.maxBackups === undefined ? {} : { maxBackups: options.maxBackups }),
    now: () => `2026-07-21T00:00:0${sequence}.000Z`,
    createId: () => `backup-${(sequence += 1).toString().padStart(8, "0")}`,
  });
  return { root, database, vaultStore, service };
}

function seedMetadata(database: Awaited<ReturnType<typeof openMetadataDatabase>>): void {
  const connection = getConnection(database);
  connection
    .prepare(
      `INSERT INTO accounts
        (id, email, normalized_email, status, enabled, manually_pinned, created_at, updated_at)
       VALUES (?, ?, ?, 'ready', 1, 0, ?, ?)`,
    )
    .run(TEST_ACCOUNT_ID, "owner@example.com", "owner@example.com", timestamp, timestamp);
  connection
    .prepare(
      `INSERT INTO quota_snapshots
        (account_id, windows_json, captured_at, stale_after)
       VALUES (?, '[]', ?, ?)`,
    )
    .run(TEST_ACCOUNT_ID, timestamp, timestamp);
  connection
    .prepare(
      `INSERT INTO runtime_sessions
        (id, client_kind, account_id, replay_barriers_json, created_at, last_activity_at)
       VALUES ('session-1', 'cli', ?, '[]', ?, ?)`,
    )
    .run(TEST_ACCOUNT_ID, timestamp, timestamp);
  connection
    .prepare(
      `INSERT INTO routing_decisions
        (request_id, account_id, strategy, reason, alternatives_json, decided_at)
       VALUES ('request-1', ?, 'manual', 'test', '[]', ?)`,
    )
    .run(TEST_ACCOUNT_ID, timestamp);
  connection
    .prepare(
      `INSERT INTO response_token_usage
        (request_id, account_id, model, captured_at, input_tokens, cached_input_tokens,
         output_tokens, reasoning_output_tokens, total_tokens)
       VALUES ('request-1', ?, 'gpt-5', ?, 10, 0, 5, 0, 15)`,
    )
    .run(TEST_ACCOUNT_ID, timestamp);
  connection
    .prepare(
      `INSERT INTO request_events
        (request_id, session_id, account_id, kind, occurred_at)
       VALUES ('request-1', 'session-1', ?, 'completed', ?)`,
    )
    .run(TEST_ACCOUNT_ID, timestamp);
}

function rowCount(
  database: Awaited<ReturnType<typeof openMetadataDatabase>>,
  table: string,
): number {
  const supportedTables = new Set([
    "accounts",
    "quota_snapshots",
    "response_token_usage",
    "routing_decisions",
    "request_events",
    "runtime_sessions",
  ]);
  if (!supportedTables.has(table)) throw new TypeError("Unsupported test table");
  const row = getConnection(database).prepare(`SELECT COUNT(*) AS count FROM ${table}`).get();
  if (typeof row?.["count"] !== "number") throw new TypeError("Invalid row count");
  return row["count"];
}

async function loadVault(store: VaultDocumentStore): Promise<VaultDocument> {
  const document = parseVaultDocument(await store.load());
  if (document === null) throw new TypeError("Expected encrypted vault document");
  return document;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("data maintenance", () => {
  it("creates a private restorable snapshot without plaintext credentials", async () => {
    const { database, service } = await createHarness();

    const backup = await service.createBackup("application", {
      storageState: "quiesced",
      integrationState: "disconnected",
    });

    expect(backup.manifest.scope).toBe("application");
    expect(backup.manifest.files.encryptedVault).toBeDefined();
    const files = await readdir(backup.directory);
    const combined = Buffer.concat(
      await Promise.all(files.map((file) => readFile(path.join(backup.directory, file)))),
    );
    expect(combined.includes(Buffer.from(TEST_ACCESS_TOKEN))).toBe(false);
    expect((await stat(backup.directory)).mode & 0o777).toBe(0o700);
    for (const file of files) {
      expect((await stat(path.join(backup.directory, file))).mode & 0o777).toBe(0o600);
    }
    database.close();
  });

  it("backs up then clears usage data while preserving accounts, sessions, and vault", async () => {
    const { database, vaultStore, service } = await createHarness();

    const result = await service.resetUsageHistory({ storageState: "quiesced" });

    expect(result.scope).toBe("usage-history");
    expect(rowCount(database, "accounts")).toBe(1);
    expect(rowCount(database, "runtime_sessions")).toBe(1);
    expect(rowCount(database, "quota_snapshots")).toBe(1);
    expect(rowCount(database, "response_token_usage")).toBe(0);
    expect(rowCount(database, "routing_decisions")).toBe(0);
    expect(rowCount(database, "request_events")).toBe(0);
    expect(Object.keys((await loadVault(vaultStore)).records)).toEqual([TEST_ACCOUNT_ID]);
    database.close();
  });

  it("requires disconnect, then resets metadata and encrypted credentials together", async () => {
    const { database, vaultStore, service } = await createHarness();

    await expect(
      service.resetApplication({ storageState: "quiesced", integrationState: "connected" }),
    ).rejects.toMatchObject({ code: "RESET_BLOCKED" });
    expect(rowCount(database, "accounts")).toBe(1);

    const result = await service.resetApplication({
      storageState: "quiesced",
      integrationState: "disconnected",
    });

    expect(result.scope).toBe("application");
    expect(rowCount(database, "accounts")).toBe(0);
    expect(rowCount(database, "runtime_sessions")).toBe(0);
    expect(Object.keys((await loadVault(vaultStore)).records)).toEqual([]);
    expect(await stat(path.join(result.backup.directory, "encrypted-vault.json"))).toBeDefined();
    database.close();
  });

  it("rolls back metadata and restores the encrypted vault when reset fails", async () => {
    const harness = await createHarness();
    let rejectNextEmptySave = true;
    const failingStore: VaultDocumentStore = {
      load: () => harness.vaultStore.load(),
      save: (document) => {
        if (rejectNextEmptySave && Object.keys(document.records).length === 0) {
          rejectNextEmptySave = false;
          return Promise.reject(new Error("simulated vault lock"));
        }
        return harness.vaultStore.save(document);
      },
    };
    const service = new DataMaintenanceService({
      database: harness.database,
      vaultStore: failingStore,
      backupRoot: path.join(harness.root, "failure-backups"),
      platform: "darwin",
      now: () => timestamp,
      createId: () => "failure-00000001",
    });

    await expect(
      service.resetApplication({
        storageState: "quiesced",
        integrationState: "disconnected",
      }),
    ).rejects.toEqual(expect.objectContaining({ code: "RESET_FAILED" }));
    expect(rowCount(harness.database, "accounts")).toBe(1);
    expect(Object.keys((await loadVault(harness.vaultStore)).records)).toEqual([TEST_ACCOUNT_ID]);
    await expect(
      stat(path.join(harness.root, "failure-backups", "reset-transaction.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    harness.database.close();
  });

  it("recovers a vault cleared before the metadata commit", async () => {
    const { database, vaultStore, service, root } = await createHarness();
    const backup = await service.createBackup("application", {
      storageState: "quiesced",
      integrationState: "disconnected",
    });
    const originalVault = await loadVault(vaultStore);
    await vaultStore.save({ ...originalVault, records: {} });
    await writeFile(
      path.join(root, "backups", "reset-transaction.json"),
      `${JSON.stringify({
        version: 1,
        scope: "application",
        state: "prepared",
        backupId: backup.manifest.id,
        backupDirectory: backup.directory,
      })}\n`,
      { mode: 0o600 },
    );

    await expect(
      service.recoverPendingReset({
        storageState: "quiesced",
        integrationState: "disconnected",
      }),
    ).resolves.toBe("restored");
    expect(Object.keys((await loadVault(vaultStore)).records)).toEqual([TEST_ACCOUNT_ID]);
    database.close();
  });

  it("finishes a commit-intent journal without resurrecting cleared credentials", async () => {
    const { database, vaultStore, service, root } = await createHarness();
    const backup = await service.createBackup("application", {
      storageState: "quiesced",
      integrationState: "connected",
    });
    const originalVault = await loadVault(vaultStore);
    await vaultStore.save({ ...originalVault, records: {} });
    const connection = getConnection(database);
    connection.exec(`
      DELETE FROM request_events;
      DELETE FROM routing_decisions;
      DELETE FROM quota_snapshots;
      DELETE FROM runtime_sessions;
      DELETE FROM accounts;
      DELETE FROM integration_backups;
    `);
    await writeFile(
      path.join(root, "backups", "reset-transaction.json"),
      `${JSON.stringify({
        version: 1,
        scope: "application",
        state: "commit-intent",
        backupId: backup.manifest.id,
        backupDirectory: backup.directory,
      })}\n`,
      { mode: 0o600 },
    );

    await expect(
      service.recoverPendingReset({
        storageState: "quiesced",
        integrationState: "disconnected",
      }),
    ).resolves.toBe("completed");
    expect(Object.keys((await loadVault(vaultStore)).records)).toEqual([]);
    database.close();
  });

  it("rejects maintenance while storage writers are running", async () => {
    const { database, service } = await createHarness();

    await expect(
      service.createBackup("usage-history", { storageState: "running" }),
    ).rejects.toMatchObject({ code: "INVALID_PRECONDITION" });
    database.close();
  });

  it("keeps only the configured number of valid snapshots", async () => {
    const { database, service, root } = await createHarness({ maxBackups: 2 });

    for (let index = 0; index < 3; index += 1) {
      await service.createBackup("usage-history", { storageState: "quiesced" });
    }

    const entries = await readdir(path.join(root, "backups"));
    expect(entries.filter((entry) => entry.startsWith("data-"))).toHaveLength(2);
    database.close();
  });

  it("surfaces a typed repair state if vault rollback itself is unavailable", async () => {
    const harness = await createHarness();
    const unavailableStore: VaultDocumentStore = {
      load: () => harness.vaultStore.load(),
      save: () => Promise.reject(new Error("storage unavailable")),
    };
    const service = new DataMaintenanceService({
      database: harness.database,
      vaultStore: unavailableStore,
      backupRoot: path.join(harness.root, "unavailable-backups"),
      platform: "darwin",
      now: () => timestamp,
      createId: () => "unavailable-00000001",
    });

    const failure = await service
      .resetApplication({
        storageState: "quiesced",
        integrationState: "disconnected",
      })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DataMaintenanceError);
    expect(failure).toMatchObject({ code: "RESTORE_REQUIRED" });
    harness.database.close();
  });
});
