import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

/** Read existing negative records without importing or executing continuation handoff. */
export class SqliteContinuationDenyFenceReader {
  public constructor(private readonly database: MetadataDatabase) {}

  public hasScope(scopeHash: string): Promise<boolean> {
    return Promise.resolve().then(() => {
      if (!/^[0-9a-f]{64}$/u.test(scopeHash)) throw new TypeError("Invalid continuation scope");
      const row = getConnection(this.database)
        .prepare("SELECT 1 AS denied FROM continuation_deny_fences WHERE scope_hash = ?")
        .get(scopeHash);
      return row?.["denied"] === 1;
    });
  }
}
