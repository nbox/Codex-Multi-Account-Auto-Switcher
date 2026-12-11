import {
  MetadataDatabase,
  SqliteRoutingUsageRepository,
  SqliteTokenUsageRepository,
  SqliteUsageHistoryMaintenance,
} from "@codex-switcher/storage";
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

import type {
  LocalUsageReadMessage,
  LocalUsageReadReply,
  LocalUsageReadSnapshot,
  LocalUsageStorageSnapshot,
} from "./usage-summary-read-worker-protocol.js";

const port = parentPort;
if (port === null) throw new Error("Local usage reader requires a worker");
const data = workerData as { readonly databasePath: string };
if (!path.isAbsolute(data.databasePath)) throw new Error("Local usage database path is invalid");

// SQLite can create WAL/SHM sidecars even for a read-only connection if their
// directory is writable. The owning writer remains open until this reader is
// closed; fail closed rather than create sidecars for a dormant WAL database.
if (!lstatSync(data.databasePath).isFile()) throw new Error("Local usage database is not a file");
const descriptor = openSync(data.databasePath, "r");
const header = Buffer.alloc(20);
try {
  readSync(descriptor, header, 0, header.length, 0);
} finally {
  closeSync(descriptor);
}
if (header[18] === 2 || header[19] === 2) {
  for (const suffix of ["-wal", "-shm"]) {
    if (!lstatSync(`${data.databasePath}${suffix}`).isFile()) {
      throw new Error("Local usage WAL files are unavailable");
    }
  }
}

// This deliberately does not call openMetadataDatabase: the reader must never
// migrate, chmod, create a database, or change its journal mode.
const connection = new DatabaseSync(data.databasePath, {
  readOnly: true,
  allowExtension: false,
  enableDoubleQuotedStringLiterals: false,
  timeout: 5_000,
});
connection.exec("PRAGMA query_only = ON");
connection.exec("PRAGMA trusted_schema = OFF");
const database = new MetadataDatabase(connection, [], () => new Date().toISOString());
const routing = new SqliteRoutingUsageRepository(database);
const tokens = new SqliteTokenUsageRepository(database);
const history = new SqliteUsageHistoryMaintenance(database);

async function read(
  message: LocalUsageReadMessage,
): Promise<LocalUsageReadSnapshot | LocalUsageStorageSnapshot> {
  connection.exec("BEGIN");
  try {
    if (!("startAt" in message.request)) {
      const storage = await history.inspect(message.request.budgetBytes);
      connection.exec("COMMIT");
      return { storage };
    }
    const routingUsage = await routing.summarize(message.request.startAt, message.request.endAt);
    const tokenUsage = await tokens.summarize(message.request.startAt, message.request.endAt);
    const storage = await history.inspect(message.request.budgetBytes);
    connection.exec("COMMIT");
    return { routingUsage, tokenUsage, storage };
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

port.on("message", (message: LocalUsageReadMessage) => {
  void read(message).then(
    (snapshot) => port.postMessage({ id: message.id, snapshot } satisfies LocalUsageReadReply),
    () => port.postMessage({ id: message.id, failed: true } satisfies LocalUsageReadReply),
  );
});
port.on("close", () => database.close());
