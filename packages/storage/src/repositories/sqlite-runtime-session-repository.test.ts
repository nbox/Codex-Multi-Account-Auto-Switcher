import { accountId, runtimeSessionId, type RuntimeSession } from "@codex-switcher/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getConnection,
  openMetadataDatabase,
  type MetadataDatabase,
} from "../database/metadata-database.js";
import { SqliteAccountRepository } from "./sqlite-account-repository.js";
import { SqliteRuntimeSessionRepository } from "./sqlite-runtime-session-repository.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000131");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000132");
const SESSION = runtimeSessionId("00000000-0000-4000-8000-000000000133");
const CREATED = "2026-07-22T00:00:00.000Z";
const LATER = "2026-07-22T00:00:01.000Z";

function session(overrides: Partial<RuntimeSession> = {}): RuntimeSession {
  return {
    id: SESSION,
    clientKind: "cli",
    accountId: ACCOUNT_A,
    conversationKey: "conversation-a",
    previousResponseId: "response-a",
    replayBarriers: [],
    createdAt: CREATED,
    lastActivityAt: CREATED,
    ...overrides,
  };
}

describe("SqliteRuntimeSessionRepository", () => {
  let database: MetadataDatabase;
  let repository: SqliteRuntimeSessionRepository;

  beforeEach(async () => {
    database = await openMetadataDatabase(":memory:", { now: () => CREATED });
    const accounts = new SqliteAccountRepository(database);
    await accounts.create({
      id: ACCOUNT_A,
      email: "a@example.com",
      normalizedEmail: "a@example.com",
      status: "ready",
      enabled: true,
      manuallyPinned: false,
      routingPriority: 3,
      createdAt: CREATED,
      updatedAt: CREATED,
    });
    await accounts.create({
      id: ACCOUNT_B,
      email: "b@example.com",
      normalizedEmail: "b@example.com",
      status: "ready",
      enabled: true,
      manuallyPinned: false,
      routingPriority: 3,
      createdAt: CREATED,
      updatedAt: CREATED,
    });
    repository = new SqliteRuntimeSessionRepository(database);
  });

  afterEach(() => database.close());

  it("persists and reads a secret-free runtime session", async () => {
    await repository.save(session());
    await expect(repository.findById(SESSION)).resolves.toEqual(session());
    await expect(repository.findByPreviousResponseId("response-a")).resolves.toEqual(session());
    await expect(repository.findByPreviousResponseId("missing")).resolves.toBeNull();
  });

  it("enforces one durable owner for each upstream response anchor", async () => {
    await repository.save(session());
    await expect(
      repository.save(
        session({
          id: runtimeSessionId("00000000-0000-4000-8000-000000000134"),
          accountId: ACCOUNT_B,
        }),
      ),
    ).rejects.toThrow();
    await expect(repository.findByPreviousResponseId("response-a")).resolves.toMatchObject({
      accountId: ACCOUNT_A,
    });
  });

  it("unions replay barriers and never permits an older write to remove one", async () => {
    await repository.save(session({ replayBarriers: ["visible-output"], lastActivityAt: LATER }));
    await repository.save(session({ replayBarriers: [], lastActivityAt: CREATED }));
    await expect(repository.findById(SESSION)).resolves.toMatchObject({
      replayBarriers: ["visible-output"],
      lastActivityAt: LATER,
    });
    await repository.save(session({ replayBarriers: ["tool-observed"], lastActivityAt: LATER }));
    await expect(repository.findById(SESSION)).resolves.toMatchObject({
      replayBarriers: ["visible-output", "tool-observed"],
    });
  });

  it("rejects continuity-owner conflicts and rolls back the write", async () => {
    await repository.save(session());
    await expect(repository.save(session({ accountId: ACCOUNT_B }))).rejects.toMatchObject({
      code: "INVALID_DOMAIN_VALUE",
    });
    await expect(repository.findById(SESSION)).resolves.toMatchObject({ accountId: ACCOUNT_A });
  });

  it("fails closed on corrupt or unknown persisted barrier state", async () => {
    await repository.save(session());
    getConnection(database)
      .prepare("UPDATE runtime_sessions SET replay_barriers_json = ? WHERE id = ?")
      .run('["unknown-barrier"]', SESSION);
    await expect(repository.findById(SESSION)).rejects.toMatchObject({
      code: "INVALID_DOMAIN_VALUE",
    });
    await expect(repository.save(session({ replayBarriers: [] }))).rejects.toMatchObject({
      code: "INVALID_DOMAIN_VALUE",
    });
  });

  it("rejects duplicate barriers, invalid timestamps and unbounded text", async () => {
    await expect(
      repository.save(session({ replayBarriers: ["visible-output", "visible-output"] })),
    ).rejects.toMatchObject({ code: "INVALID_DOMAIN_VALUE" });
    await expect(repository.save(session({ createdAt: "not-a-date" }))).rejects.toMatchObject({
      code: "INVALID_DOMAIN_VALUE",
    });
    await expect(
      repository.save(session({ previousResponseId: "x".repeat(513) })),
    ).rejects.toMatchObject({ code: "INVALID_DOMAIN_VALUE" });
  });
});
