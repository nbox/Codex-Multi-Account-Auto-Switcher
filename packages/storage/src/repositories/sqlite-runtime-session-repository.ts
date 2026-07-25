import {
  accountId,
  createAsyncMutex,
  DomainError,
  runtimeSessionId,
  type AccountId,
  type AsyncMutex,
  type ReplayBarrier,
  type RuntimeSession,
  type RuntimeSessionRepository,
} from "@codex-switcher/core";
import type { DatabaseSync } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

const CLIENT_KINDS = new Set<RuntimeSession["clientKind"]>([
  "desktop",
  "cli",
  "compatible-client",
  "unknown",
]);
const REPLAY_BARRIERS = new Set<ReplayBarrier>([
  "visible-output",
  "tool-observed",
  "side-effect-observed",
]);
const MAX_TEXT_LENGTH = 512;

function asError(value: unknown, message: string): Error {
  return value instanceof Error ? value : new Error(message, { cause: value });
}

function requiredString(value: unknown, message: string, maxLength = MAX_TEXT_LENGTH): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new DomainError("INVALID_DOMAIN_VALUE", message);
  }
  return value;
}

function canonicalTimestamp(value: unknown, message: string): string {
  const timestamp = requiredString(value, message, 64);
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== timestamp) {
    throw new DomainError("INVALID_DOMAIN_VALUE", message);
  }
  return timestamp;
}

function optionalText(value: unknown, message: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  return requiredString(value, message);
}

function decodeBarriers(value: unknown): readonly ReplayBarrier[] {
  if (typeof value !== "string") {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Replay barriers are invalid");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new DomainError(
      "INVALID_DOMAIN_VALUE",
      `Replay barriers JSON is invalid: ${asError(error, "parse failed").message}`,
    );
  }
  if (!Array.isArray(parsed) || parsed.length > REPLAY_BARRIERS.size) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Replay barriers must be bounded");
  }
  const barriers: ReplayBarrier[] = [];
  for (const item of parsed) {
    if (typeof item !== "string" || !REPLAY_BARRIERS.has(item as ReplayBarrier)) {
      throw new DomainError("INVALID_DOMAIN_VALUE", "Replay barrier kind is invalid");
    }
    const barrier = item as ReplayBarrier;
    if (barriers.includes(barrier)) {
      throw new DomainError("INVALID_DOMAIN_VALUE", "Replay barriers must be unique");
    }
    barriers.push(barrier);
  }
  return barriers;
}

function decodeRow(row: Record<string, unknown>): {
  readonly session: RuntimeSession;
  readonly revision: number;
} {
  const id = runtimeSessionId(requiredString(row["id"], "Runtime session ID is invalid"));
  const clientKind = requiredString(
    row["client_kind"],
    "Runtime client kind is invalid",
    32,
  ) as RuntimeSession["clientKind"];
  if (!CLIENT_KINDS.has(clientKind)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Runtime client kind is invalid");
  }
  const accountValue = row["account_id"];
  const account =
    accountValue === null
      ? undefined
      : accountId(requiredString(accountValue, "Runtime account ID is invalid"));
  const conversationKey = optionalText(
    row["conversation_key"],
    "Runtime conversation key is invalid",
  );
  const previousResponseId = optionalText(
    row["previous_response_id"],
    "Runtime response ID is invalid",
  );
  const createdAt = canonicalTimestamp(row["created_at"], "Runtime creation timestamp is invalid");
  const lastActivityAt = canonicalTimestamp(
    row["last_activity_at"],
    "Runtime activity timestamp is invalid",
  );
  const rawRevision = row["revision"];
  if (typeof rawRevision !== "number" || !Number.isSafeInteger(rawRevision) || rawRevision < 0) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Runtime session revision is invalid");
  }
  const session: RuntimeSession = {
    id,
    clientKind,
    ...(account === undefined ? {} : { accountId: account }),
    ...(conversationKey === undefined ? {} : { conversationKey }),
    ...(previousResponseId === undefined ? {} : { previousResponseId }),
    replayBarriers: decodeBarriers(row["replay_barriers_json"]),
    createdAt,
    lastActivityAt,
  };
  return { session, revision: rawRevision };
}

function validatedSession(session: RuntimeSession): RuntimeSession {
  const id = runtimeSessionId(session.id);
  if (!CLIENT_KINDS.has(session.clientKind)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Runtime client kind is invalid");
  }
  const account: AccountId | undefined =
    session.accountId === undefined ? undefined : accountId(session.accountId);
  const barriers = decodeBarriers(JSON.stringify(session.replayBarriers));
  const createdAt = canonicalTimestamp(session.createdAt, "Runtime creation timestamp is invalid");
  const lastActivityAt = canonicalTimestamp(
    session.lastActivityAt,
    "Runtime activity timestamp is invalid",
  );
  return {
    id,
    clientKind: session.clientKind,
    ...(account === undefined ? {} : { accountId: account }),
    ...(session.conversationKey === undefined
      ? {}
      : {
          conversationKey: requiredString(
            session.conversationKey,
            "Runtime conversation key is invalid",
          ),
        }),
    ...(session.previousResponseId === undefined
      ? {}
      : {
          previousResponseId: requiredString(
            session.previousResponseId,
            "Runtime response ID is invalid",
          ),
        }),
    replayBarriers: barriers,
    createdAt,
    lastActivityAt,
  };
}

function mergeSession(existing: RuntimeSession, incoming: RuntimeSession): RuntimeSession {
  if (existing.clientKind !== incoming.clientKind) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Runtime client kind cannot change");
  }
  if (
    existing.accountId !== undefined &&
    incoming.accountId !== undefined &&
    existing.accountId !== incoming.accountId
  ) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Runtime continuity owner conflict");
  }
  const barriers: ReplayBarrier[] = [...existing.replayBarriers];
  for (const barrier of incoming.replayBarriers) {
    if (!barriers.includes(barrier)) barriers.push(barrier);
  }
  const lastActivityAt =
    Date.parse(incoming.lastActivityAt) >= Date.parse(existing.lastActivityAt)
      ? incoming.lastActivityAt
      : existing.lastActivityAt;
  return {
    id: existing.id,
    clientKind: existing.clientKind,
    ...(incoming.accountId === undefined && existing.accountId === undefined
      ? {}
      : { accountId: incoming.accountId ?? existing.accountId }),
    ...(incoming.conversationKey === undefined && existing.conversationKey === undefined
      ? {}
      : { conversationKey: incoming.conversationKey ?? existing.conversationKey }),
    ...(incoming.previousResponseId === undefined && existing.previousResponseId === undefined
      ? {}
      : { previousResponseId: incoming.previousResponseId ?? existing.previousResponseId }),
    replayBarriers: barriers,
    createdAt: existing.createdAt,
    lastActivityAt,
  };
}

export class SqliteRuntimeSessionRepository implements RuntimeSessionRepository {
  readonly #connection: DatabaseSync;
  readonly #writeMutex: AsyncMutex;

  public constructor(database: MetadataDatabase, writeMutex: AsyncMutex = createAsyncMutex()) {
    this.#connection = getConnection(database);
    this.#writeMutex = writeMutex;
  }

  public findById(id: RuntimeSession["id"]): Promise<RuntimeSession | null> {
    try {
      const sessionId = runtimeSessionId(id);
      const row = this.#connection
        .prepare(
          `SELECT id, client_kind, account_id, conversation_key, previous_response_id,
                  replay_barriers_json, created_at, last_activity_at, revision
             FROM runtime_sessions WHERE id = ?`,
        )
        .get(sessionId) as Record<string, unknown> | undefined;
      return Promise.resolve(row === undefined ? null : decodeRow(row).session);
    } catch (error) {
      return Promise.reject(asError(error, "Runtime session lookup failed"));
    }
  }

  public findByPreviousResponseId(previousResponseId: string): Promise<RuntimeSession | null> {
    try {
      const normalized = requiredString(previousResponseId, "Runtime response ID is invalid");
      const row = this.#connection
        .prepare(
          `SELECT id, client_kind, account_id, conversation_key, previous_response_id,
                  replay_barriers_json, created_at, last_activity_at, revision
             FROM runtime_sessions WHERE previous_response_id = ?`,
        )
        .get(normalized) as Record<string, unknown> | undefined;
      return Promise.resolve(row === undefined ? null : decodeRow(row).session);
    } catch (error) {
      return Promise.reject(asError(error, "Runtime response-owner lookup failed"));
    }
  }

  public save(session: RuntimeSession): Promise<void> {
    return this.#writeMutex
      .runExclusive(() => {
        const incoming = validatedSession(session);
        this.#connection.exec("BEGIN IMMEDIATE");
        try {
          const row = this.#connection
            .prepare(
              `SELECT id, client_kind, account_id, conversation_key, previous_response_id,
                      replay_barriers_json, created_at, last_activity_at, revision
                 FROM runtime_sessions WHERE id = ?`,
            )
            .get(incoming.id) as Record<string, unknown> | undefined;
          if (row === undefined) {
            this.#connection
              .prepare(
                `INSERT INTO runtime_sessions
                  (id, client_kind, account_id, conversation_key, previous_response_id,
                   replay_barriers_json, created_at, last_activity_at, revision)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
              )
              .run(
                incoming.id,
                incoming.clientKind,
                incoming.accountId ?? null,
                incoming.conversationKey ?? null,
                incoming.previousResponseId ?? null,
                JSON.stringify(incoming.replayBarriers),
                incoming.createdAt,
                incoming.lastActivityAt,
              );
          } else {
            const existing = decodeRow(row);
            const merged = mergeSession(existing.session, incoming);
            this.#connection
              .prepare(
                `UPDATE runtime_sessions
                    SET account_id = ?, conversation_key = ?, previous_response_id = ?,
                        replay_barriers_json = ?, created_at = ?, last_activity_at = ?, revision = ?
                  WHERE id = ? AND revision = ?`,
              )
              .run(
                merged.accountId ?? null,
                merged.conversationKey ?? null,
                merged.previousResponseId ?? null,
                JSON.stringify(merged.replayBarriers),
                merged.createdAt,
                merged.lastActivityAt,
                existing.revision + 1,
                merged.id,
                existing.revision,
              );
          }
          this.#connection.exec("COMMIT");
        } catch (error) {
          try {
            this.#connection.exec("ROLLBACK");
          } catch (rollbackError) {
            throw new AggregateError(
              [
                asError(error, "Runtime session write failed"),
                asError(rollbackError, "Runtime session rollback failed"),
              ],
              "Runtime session transaction failed",
            );
          }
          throw error;
        }
      })
      .catch((error: unknown) => Promise.reject(asError(error, "Runtime session write failed")));
  }
}
