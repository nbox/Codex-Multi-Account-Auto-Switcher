import { createHash } from "node:crypto";

export interface ContinuationFenceLookup {
  hasScope(scopeHash: string): Promise<boolean>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const HEADER = "x-codex-turn-metadata";
// The persisted writer uses this stable principal, including across token rotation.
const PRINCIPAL = "desktop-local-client-v1";

/** Negative admission only: no claim, proof, rebuild, account transfer or fence writes. */
export class PersistedContinuationGuard {
  public constructor(private readonly reader: ContinuationFenceLookup) {}

  public async allows(metadata: string | undefined, startupPrewarm = false): Promise<boolean> {
    try {
      if (metadata === undefined || Buffer.byteLength(metadata) > 8_192) return false;
      const value = JSON.parse(metadata) as unknown;
      if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      const thread = record["thread_id"],
        turn = record["turn_id"];
      if (typeof thread !== "string" || thread.length !== 36 || !UUID.test(thread)) return false;
      if (startupPrewarm && turn === "" && record["request_kind"] === "prewarm") return true;
      if (typeof turn !== "string" || turn.length !== 36 || !UUID.test(turn)) return false;
      const scope = createHash("sha256")
        .update(JSON.stringify([PRINCIPAL, thread.toLowerCase(), turn.toLowerCase()]))
        .digest("hex");
      return !(await this.reader.hasScope(scope));
    } catch {
      // Unreadable data or ambiguous scope cannot authorize an upstream attempt.
      return false;
    }
  }

  public async allowsPrewarm(
    payload: string,
    headers: Readonly<Record<string, string>>,
  ): Promise<boolean> {
    try {
      const value = JSON.parse(payload) as Record<string, unknown>;
      if (
        value === null ||
        Array.isArray(value) ||
        value["type"] !== "response.create" ||
        value["generate"] !== false
      )
        return false;
      let metadata = headers[HEADER];
      const client = value["client_metadata"];
      if (client !== undefined) {
        if (client === null || typeof client !== "object" || Array.isArray(client)) return false;
        let seen = false;
        for (const [key, entry] of Object.entries(client)) {
          if (key.toLowerCase() !== HEADER) continue;
          if (seen || typeof entry !== "string") return false;
          seen = true;
          metadata = entry;
        }
      }
      // The empty-turn startup exception must not carry an old server anchor.
      const anchored = value["previous_response_id"] !== undefined;
      return this.allows(metadata, !anchored);
    } catch {
      return false;
    }
  }
}

export function blockedContinuationResponse() {
  return {
    status: 409,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify({
      error: {
        code: "continuation_state_unsupported",
        type: "invalid_request_error",
        message:
          "This stopped turn cannot be continued. Start a new message; do not retry tools that already ran.",
      },
    }),
  };
}
