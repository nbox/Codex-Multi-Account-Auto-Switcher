import { afterEach, describe, expect, it } from "vitest";
import {
  getConnection,
  openMetadataDatabase,
  type MetadataDatabase,
} from "../database/metadata-database.js";
import { SqliteContinuationDenyFenceReader } from "./sqlite-continuation-deny-fence-reader.js";

let database: MetadataDatabase | undefined;
afterEach(() => {
  database?.close();
  database = undefined;
});

describe("read-only legacy continuation fences", () => {
  it("reads 72 preserved negative records with SQLite query_only enabled", async () => {
    database = await openMetadataDatabase(":memory:");
    const connection = getConnection(database);
    for (let index = 1; index <= 72; index++)
      connection
        .prepare("INSERT INTO continuation_deny_fences VALUES (?, ?, ?)")
        .run(index.toString(16).padStart(64, "0"), "019f0000-0000-7000-8000-000000000003", index);
    const before = connection
      .prepare("SELECT * FROM continuation_deny_fences ORDER BY scope_hash")
      .all();
    connection.exec("PRAGMA query_only = ON");
    const reader = new SqliteContinuationDenyFenceReader(database);
    expect(await reader.hasScope("1".padStart(64, "0"))).toBe(true);
    expect(await reader.hasScope("f".repeat(64))).toBe(false);
    await expect(reader.hasScope("invalid")).rejects.toThrow("Invalid continuation scope");
    expect(
      connection.prepare("SELECT * FROM continuation_deny_fences ORDER BY scope_hash").all(),
    ).toEqual(before);
  });
  it("does not turn a failed storage read into an absent fence", async () => {
    database = await openMetadataDatabase(":memory:");
    const reader = new SqliteContinuationDenyFenceReader(database);
    database.close();
    database = undefined;
    await expect(reader.hasScope("a".repeat(64))).rejects.toThrow();
  });
});
