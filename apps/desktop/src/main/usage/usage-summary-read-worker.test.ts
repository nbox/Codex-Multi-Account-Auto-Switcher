import { openMetadataDatabase, type MetadataDatabase } from "@codex-switcher/storage";
import { build } from "esbuild";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LocalUsageReadWorker } from "./usage-summary-read-worker-client.js";
import type { LocalUsageReadRequest } from "./usage-summary-read-worker-protocol.js";

const ACCOUNT = "00000000-0000-4000-8000-000000000071";
const START = "2026-09-01T00:00:00.000Z";
const REQUEST: LocalUsageReadRequest = {
  startAt: START,
  endAt: "2026-10-01T00:00:00.000Z",
  budgetBytes: 100 * 1024 * 1024,
};
let directory: string;
let entry: string;

function createReader(databasePath: string): LocalUsageReadWorker {
  return new LocalUsageReadWorker(
    databasePath,
    (filename) => new Worker(entry, { workerData: { databasePath: filename } }),
  );
}

function insertAccount(connection: DatabaseSync): void {
  connection
    .prepare(
      `INSERT INTO accounts
    (id, email, normalized_email, status, enabled, manually_pinned, created_at, updated_at)
    VALUES (?, 'synthetic@example.invalid', 'synthetic@example.invalid', 'ready', 1, 0, ?, ?)`,
    )
    .run(ACCOUNT, START, START);
}

function insertRequest(connection: DatabaseSync, index: number): void {
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  connection.exec("BEGIN");
  try {
    for (const kind of ["request-accepted", "request-completed"]) {
      connection
        .prepare(
          `INSERT INTO request_events
        (request_id, account_id, kind, occurred_at, operation_kind)
        VALUES (?, ?, ?, ?, 'user-generation')`,
        )
        .run(id, ACCOUNT, kind, START);
    }
    connection
      .prepare(
        `INSERT INTO response_token_usage
      (request_id, account_id, model, captured_at, input_tokens, cached_input_tokens,
       output_tokens, reasoning_output_tokens, total_tokens)
      VALUES (?, ?, 'synthetic-model', ?, 100, 50, 20, 5, 120)`,
      )
      .run(id, ACCOUNT, START);
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "codex-usage-read-worker-test-"));
  entry = path.join(directory, "read-worker.mjs");
  const workspace = fileURLToPath(new URL("../../../../../", import.meta.url));
  // Compile only this worker into a disposable directory. No workspace dist or
  // running application artifacts are rebuilt, including in source-mode Vitest.
  await build({
    entryPoints: [fileURLToPath(new URL("./usage-summary-read-worker.ts", import.meta.url))],
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "esm",
    alias: {
      "@codex-switcher/storage": path.join(workspace, "packages/storage/src/index.ts"),
      "@codex-switcher/core": path.join(workspace, "packages/core/src/index.ts"),
      "@codex-switcher/platform-node": path.join(workspace, "packages/platform-node/src/index.ts"),
    },
  });
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("Local usage read-only worker integration", () => {
  it("reads an existing database without migrating, chmod or creating journal files", async () => {
    const filename = path.join(directory, "existing.sqlite3");
    const writer: MetadataDatabase = await openMetadataDatabase(filename);
    writer.close();
    const connection = new DatabaseSync(filename);
    try {
      connection.exec("PRAGMA journal_mode = DELETE");
      insertAccount(connection);
      insertRequest(connection, 1);
    } finally {
      connection.close();
      writer.close();
    }
    const before = await readFile(filename);
    const beforeMode = (await stat(filename)).mode;
    const beforeFiles = await readdir(directory);
    const reader = createReader(filename);
    try {
      const snapshot = await reader.read(REQUEST);
      expect(snapshot.routingUsage).toMatchObject({ requestCount: 1, completedCount: 1 });
      expect(snapshot.tokenUsage.totals).toMatchObject({ responseCount: 1, totalTokens: 120 });
      expect(snapshot.storage).toMatchObject({
        requestCount: 1,
        eventCount: 2,
        tokenRecordCount: 1,
      });
      await expect(reader.readStorage(REQUEST.budgetBytes)).resolves.toEqual({
        storage: snapshot.storage,
      });
      // Invalid reads roll back their transaction and do not poison the next read.
      await expect(reader.read({ ...REQUEST, startAt: "invalid" })).rejects.toMatchObject({
        code: "FAILED",
      });
      expect((await reader.read(REQUEST)).routingUsage.requestCount).toBe(1);
    } finally {
      await reader.close();
    }
    expect(await readFile(filename)).toEqual(before);
    expect((await stat(filename)).mode).toBe(beforeMode);
    expect(await readdir(directory)).toEqual(beforeFiles);
    await expect(reader.read(REQUEST)).rejects.toMatchObject({ code: "CLOSED" });
  });

  it("does not create a missing database and can recover after the file becomes available", async () => {
    const filename = path.join(directory, "not-yet-created.sqlite3");
    const reader = createReader(filename);
    try {
      await expect(reader.read(REQUEST)).rejects.toMatchObject({ code: "FAILED" });
      await expect(stat(filename)).rejects.toMatchObject({ code: "ENOENT" });
      const writer = await openMetadataDatabase(filename);
      try {
        expect((await reader.read(REQUEST)).storage.requestCount).toBe(0);
      } finally {
        await reader.close();
        writer.close();
      }
    } finally {
      await reader.close();
    }
  });

  it("refuses a dormant WAL database rather than creating WAL or SHM files", async () => {
    const filename = path.join(directory, "dormant.sqlite3");
    const writer = await openMetadataDatabase(filename);
    writer.close();
    const beforeFiles = await readdir(directory);
    const reader = createReader(filename);
    try {
      await expect(reader.read(REQUEST)).rejects.toMatchObject({ code: "FAILED" });
    } finally {
      await reader.close();
    }
    expect(await readdir(directory)).toEqual(beforeFiles);
  });

  it("terminates an in-flight read on shutdown before the writer is closed", async () => {
    const filename = path.join(directory, "shutdown.sqlite3");
    const writer = await openMetadataDatabase(filename);
    const reader = createReader(filename);
    try {
      const reading = reader.read(REQUEST);
      const rejected = expect(reading).rejects.toMatchObject({ code: "CLOSED" });
      await reader.close();
      await rejected;
      await expect(reader.read(REQUEST)).rejects.toMatchObject({ code: "CLOSED" });
    } finally {
      await reader.close();
      writer.close();
    }
  });

  it("uses a consistent WAL snapshot while the main thread remains able to write", async () => {
    const filename = path.join(directory, "concurrent.sqlite3");
    const writer = await openMetadataDatabase(filename);
    const connection = new DatabaseSync(filename);
    insertAccount(connection);
    connection.exec(`
      CREATE TEMP TABLE seeds (request_id TEXT);
      WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 5000)
      INSERT INTO seeds SELECT printf('00000000-0000-4000-8000-%012d', n) FROM seq;
      BEGIN;
      INSERT INTO request_events (request_id, account_id, kind, occurred_at, operation_kind)
        SELECT request_id, '${ACCOUNT}', 'request-accepted', '${START}', 'user-generation' FROM seeds
        UNION ALL
        SELECT request_id, '${ACCOUNT}', 'request-completed', '${START}', 'user-generation' FROM seeds;
      INSERT INTO response_token_usage
        (request_id, account_id, model, captured_at, input_tokens, cached_input_tokens,
         output_tokens, reasoning_output_tokens, total_tokens)
        SELECT request_id, '${ACCOUNT}', 'synthetic-model', '${START}', 100, 50, 20, 5, 120 FROM seeds;
      COMMIT;
    `);
    const reader = createReader(filename);
    let updates = 0;
    let updatesAfterWarmup = 0;
    const writing = setInterval(() => {
      updates += 1;
      insertRequest(connection, 5000 + updates);
    }, 5);
    try {
      for (let index = 0; index < 3; index += 1) {
        const snapshot = await reader.read(REQUEST);
        const count = snapshot.routingUsage.requestCount;
        expect(snapshot.tokenUsage.totals.responseCount).toBe(count);
        expect(snapshot.storage.requestCount).toBe(count);
        expect(snapshot.storage.tokenRecordCount).toBe(count);
        expect(snapshot.storage.eventCount).toBe(count * 2);
        if (index === 0) updatesAfterWarmup = updates;
      }
      expect(updates).toBeGreaterThan(updatesAfterWarmup);
    } finally {
      clearInterval(writing);
      await reader.close();
      connection.close();
      writer.close();
    }
  });
});
