import {
  accountId,
  AccountAlreadyExistsError,
  RevisionConflictError,
  type ManagedAccount,
} from "@codex-switcher/core";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getConnection,
  openMetadataDatabase,
  type MetadataDatabase,
} from "../database/metadata-database.js";
import { SqliteAccountRepository } from "./sqlite-account-repository.js";

const ACCOUNT_A = accountId("018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e31");
const ACCOUNT_B = accountId("018f47c2-4f7b-7c2f-8d4a-2ea14e3c8e32");

function account(
  id: ManagedAccount["id"],
  email: string,
  overrides: Partial<ManagedAccount> = {},
): ManagedAccount {
  return {
    id,
    email,
    normalizedEmail: email.trim().toLocaleLowerCase("en-US"),
    status: "unknown",
    enabled: true,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: "2026-07-21T00:00:00.000Z",
    updatedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

describe("SqliteAccountRepository contract", () => {
  let database: MetadataDatabase;
  let repository: SqliteAccountRepository;

  beforeEach(async () => {
    database = await openMetadataDatabase(":memory:", {
      now: () => "2026-07-21T00:00:00.000Z",
    });
    repository = new SqliteAccountRepository(database);
  });

  afterEach(() => {
    database.close();
  });

  it("creates, reads, orders, and updates secret-free accounts with revisions", async () => {
    const alice = account(ACCOUNT_A, "Alice@Example.com", {
      authProvider: "password",
      displayName: "Alice",
      emailVerified: true,
      mfaRequired: true,
      subscriptionActiveUntil: "2026-09-13T10:53:35.000Z",
      subscriptionLastCheckedAt: "2026-08-30T13:35:27.669Z",
      subscriptionStartedAt: "2026-07-13T10:53:35.000Z",
      workspaceId: "workspace-a",
      workspaceRole: "account-owner",
    });
    const bob = account(ACCOUNT_B, "bob@example.com", {
      createdAt: "2026-07-21T00:00:01.000Z",
      updatedAt: "2026-07-21T00:00:01.000Z",
    });

    await expect(repository.create(alice)).resolves.toEqual({ entity: alice, revision: 0 });
    await repository.create(bob);
    await expect(repository.findById(ACCOUNT_A)).resolves.toEqual({
      entity: alice,
      revision: 0,
    });
    await expect(repository.findByNormalizedEmail(" ALICE@example.COM ")).resolves.toMatchObject({
      entity: { id: ACCOUNT_A },
    });
    await expect(repository.list()).resolves.toEqual([
      { entity: alice, revision: 0 },
      { entity: bob, revision: 0 },
    ]);

    const ready: ManagedAccount = {
      ...alice,
      status: "ready",
      plan: "plus",
      routingPriority: 5,
      updatedAt: "2026-07-21T00:02:00.000Z",
    };
    await expect(repository.update(ready, 0)).resolves.toEqual({
      entity: ready,
      revision: 1,
    });

    const columns = getConnection(database)
      .prepare("PRAGMA table_info(accounts)")
      .all()
      .map((row) => row["name"]);
    expect(columns).not.toEqual(
      expect.arrayContaining(["access_token", "refresh_token", "id_token", "secret"]),
    );
  });

  it("deduplicates normalized identity case-insensitively and rolls back the loser", async () => {
    const alice = account(ACCOUNT_A, "alice@example.com");
    const duplicate = account(ACCOUNT_B, "ALICE@EXAMPLE.COM");
    await repository.create(alice);

    await expect(repository.create(duplicate)).rejects.toBeInstanceOf(AccountAlreadyExistsError);
    await expect(repository.list()).resolves.toEqual([{ entity: alice, revision: 0 }]);
  });

  it("allows the same email in separate workspace scopes", async () => {
    const personal = account(ACCOUNT_A, "alice@example.com", { workspaceId: "personal" });
    const team = account(ACCOUNT_B, "ALICE@example.com", { workspaceId: "team" });
    await repository.create(personal);
    await expect(repository.create(team)).resolves.toMatchObject({
      entity: { id: ACCOUNT_B, workspaceId: "team" },
    });
    await expect(repository.list()).resolves.toHaveLength(2);
    await expect(repository.findByNormalizedEmail("alice@example.com")).resolves.toBeNull();
  });

  it("allows the same email and workspace metadata in separate provider contexts", async () => {
    const team = account(ACCOUNT_A, "alice@example.com", {
      providerAccountId: "provider-team",
      workspaceId: "shared-workspace-metadata",
    });
    const personal = account(ACCOUNT_B, "ALICE@example.com", {
      providerAccountId: "provider-personal",
      workspaceId: "shared-workspace-metadata",
    });

    await repository.create(team);
    await expect(repository.create(personal)).resolves.toMatchObject({
      entity: { id: ACCOUNT_B, providerAccountId: "provider-personal" },
    });
    await expect(repository.list()).resolves.toHaveLength(2);
  });

  it("round-trips bounded account issue diagnostics without storing credentials", async () => {
    const affected = account(ACCOUNT_A, "alice@example.com", {
      issue: {
        code: "refresh-rejected",
        httpStatus: 400,
        observedAt: "2026-07-21T00:02:00.000Z",
        providerCode: "invalid_grant",
        source: "credential-refresh",
      },
      status: "reauth-required",
    });

    await repository.create(affected);

    await expect(repository.findById(ACCOUNT_A)).resolves.toEqual({
      entity: affected,
      revision: 0,
    });
    const stored = getConnection(database)
      .prepare("SELECT issue_json FROM accounts WHERE id = ?")
      .get(ACCOUNT_A) as { issue_json: string };
    expect(stored.issue_json).toContain("invalid_grant");
    expect(stored.issue_json).not.toMatch(/access_token|refresh_token|password/iu);
  });

  it("allows exactly one concurrent update for a shared expected revision", async () => {
    const original = account(ACCOUNT_A, "alice@example.com");
    await repository.create(original);
    const first = {
      ...original,
      displayName: "First",
      updatedAt: "2026-07-21T00:01:00.000Z",
    };
    const second = {
      ...original,
      displayName: "Second",
      updatedAt: "2026-07-21T00:02:00.000Z",
    };

    const results = await Promise.allSettled([
      repository.update(first, 0),
      repository.update(second, 0),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected?.status !== "rejected") throw new Error("Expected one rejected update");
    const rejectionReason: unknown = rejected.reason;
    expect(rejectionReason).toBeInstanceOf(RevisionConflictError);

    const stored = await repository.findById(ACCOUNT_A);
    expect(stored?.revision).toBe(1);
    expect(["First", "Second"]).toContain(stored?.entity.displayName);
  });

  it("rolls back a conflicting identity update without changing either account", async () => {
    const alice = account(ACCOUNT_A, "alice@example.com");
    const bob = account(ACCOUNT_B, "bob@example.com");
    await repository.create(alice);
    await repository.create(bob);

    await expect(
      repository.update(
        {
          ...bob,
          email: "ALICE@example.com",
          normalizedEmail: "alice@example.com",
          updatedAt: "2026-07-21T00:01:00.000Z",
        },
        0,
      ),
    ).rejects.toBeInstanceOf(AccountAlreadyExistsError);
    await expect(repository.findById(ACCOUNT_B)).resolves.toEqual({ entity: bob, revision: 0 });
  });

  it("requires the current revision for removal and reports missing accounts", async () => {
    const alice = account(ACCOUNT_A, "alice@example.com");
    const created = await repository.create(alice);
    const updated = await repository.update(
      { ...alice, updatedAt: "2026-07-21T00:01:00.000Z" },
      created.revision,
    );

    await expect(repository.remove(ACCOUNT_A, 0)).rejects.toBeInstanceOf(RevisionConflictError);
    await expect(repository.remove(ACCOUNT_A, updated.revision)).resolves.toBe(true);
    await expect(repository.remove(ACCOUNT_A, updated.revision)).resolves.toBe(false);
  });

  it("atomically keeps at most one persisted global manual pin", async () => {
    await repository.create(account(ACCOUNT_A, "alice@example.com"));
    await repository.create(account(ACCOUNT_B, "bob@example.com"));

    await repository.setGlobalManualPin(ACCOUNT_A, "2026-07-21T00:01:00.000Z");
    await expect(repository.getGlobalManualPin()).resolves.toBe(ACCOUNT_A);
    await repository.setGlobalManualPin(ACCOUNT_B, "2026-07-21T00:02:00.000Z");
    await expect(repository.getGlobalManualPin()).resolves.toBe(ACCOUNT_B);
    expect((await repository.list()).filter((entry) => entry.entity.manuallyPinned)).toHaveLength(
      1,
    );

    await repository.setGlobalManualPin(null, "2026-07-21T00:03:00.000Z");
    await expect(repository.getGlobalManualPin()).resolves.toBeNull();
    expect((await repository.list()).every((entry) => !entry.entity.manuallyPinned)).toBe(true);
  });

  it("serializes concurrent global pin changes and rejects invalid targets", async () => {
    await repository.create(account(ACCOUNT_A, "alice@example.com"));
    await repository.create(account(ACCOUNT_B, "bob@example.com"));
    await Promise.all([
      repository.setGlobalManualPin(ACCOUNT_A, "2026-07-21T00:01:00.000Z"),
      repository.setGlobalManualPin(ACCOUNT_B, "2026-07-21T00:02:00.000Z"),
    ]);
    expect([ACCOUNT_A, ACCOUNT_B]).toContain(await repository.getGlobalManualPin());
    expect((await repository.list()).filter((entry) => entry.entity.manuallyPinned)).toHaveLength(
      1,
    );
    await expect(
      repository.setGlobalManualPin(
        accountId("00000000-0000-4000-8000-000000000099"),
        "2026-07-21T00:03:00.000Z",
      ),
    ).rejects.toThrow("not found");
    await expect(repository.setGlobalManualPin(null, "invalid")).rejects.toMatchObject({
      code: "INVALID_DOMAIN_VALUE",
    });
  });

  it("rejects invalid domain values and corrupt stored rows explicitly", async () => {
    await expect(
      repository.create(
        account(ACCOUNT_A, "alice@example.com", {
          status: "disabled",
          enabled: true,
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_DOMAIN_VALUE" });

    const alice = account(ACCOUNT_A, "alice@example.com");
    await repository.create(alice);
    getConnection(database)
      .prepare("UPDATE accounts SET updated_at = 'not-a-timestamp' WHERE id = ?")
      .run(ACCOUNT_A);
    await expect(repository.findById(ACCOUNT_A)).rejects.toThrow("Account metadata is invalid");
  });
});
