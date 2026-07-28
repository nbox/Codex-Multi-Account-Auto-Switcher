import {
  accountId,
  createAsyncMutex,
  DomainError,
  requestId,
  runtimeSessionId,
  type AccountId,
  type AsyncMutex,
  type RoutingDecision,
  type RoutingEvent,
  type RoutingHistoryRepository,
  type RequestId,
  type RoutingOperationKind,
  type RoutingStrategy,
} from "@codex-switcher/core";
import type { DatabaseSync } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

const MAX_REASON_LENGTH = 256;
const MAX_REASON_CODE_LENGTH = 96;
const MAX_ALTERNATIVES = 1_024;
const MAX_EVENTS_PER_REQUEST = 4_096;
const MAX_RECENT_EVENTS = 10_000;
const ROUTING_STRATEGIES = new Set<RoutingStrategy>([
  "manual",
  "sticky",
  "quota-aware",
  "round-robin",
  "active-first",
]);
const ROUTING_EVENT_KINDS = new Set<RoutingEvent["kind"]>([
  "request-accepted",
  "account-selected",
  "active-account-changed",
  "upstream-started",
  "visible-output",
  "tool-observed",
  "side-effect-observed",
  "request-completed",
  "request-cancelled",
  "request-interrupted",
  "request-failed",
]);
const ROUTING_OPERATION_KINDS = new Set<RoutingOperationKind>([
  "user-generation",
  "service-compact",
  "service-prewarm",
  "unknown",
]);

function requiredString(value: unknown, message: string, maxLength: number): string {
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

function canonicalTimestamp(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function validatedTimestamp(value: string, message: string): string {
  const timestamp = requiredString(value, message, 64);
  if (!canonicalTimestamp(timestamp)) throw new DomainError("INVALID_DOMAIN_VALUE", message);
  return timestamp;
}

function validatedReason(value: string): string {
  return requiredString(value, "Routing reason is invalid", MAX_REASON_LENGTH);
}

function validatedReasonCode(value: string): string {
  const reasonCode = requiredString(
    value,
    "Routing reason code is invalid",
    MAX_REASON_CODE_LENGTH,
  );
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(reasonCode)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Routing reason code is invalid");
  }
  return reasonCode;
}

function validatedAlternatives(value: readonly AccountId[]): readonly AccountId[] {
  if (value.length > MAX_ALTERNATIVES) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Routing alternatives are unbounded");
  }
  const result: AccountId[] = [];
  const seen = new Set<AccountId>();
  for (const candidate of value) {
    const id = accountId(candidate);
    if (seen.has(id))
      throw new DomainError("INVALID_DOMAIN_VALUE", "Routing alternatives duplicate");
    seen.add(id);
    result.push(id);
  }
  return result;
}

function validatedDecision(request: RequestId, decision: RoutingDecision): RoutingDecision {
  requestId(request);
  const selected = accountId(decision.accountId);
  if (!ROUTING_STRATEGIES.has(decision.strategy)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Routing strategy is invalid");
  }
  return {
    accountId: selected,
    strategy: decision.strategy,
    reason: validatedReason(decision.reason),
    alternativesConsidered: validatedAlternatives(decision.alternativesConsidered),
    decidedAt: validatedTimestamp(decision.decidedAt, "Routing decision timestamp is invalid"),
  };
}

function validatedEvent(event: RoutingEvent): RoutingEvent {
  const eventRequestId = requestId(event.requestId);
  if (!ROUTING_EVENT_KINDS.has(event.kind)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Routing event kind is invalid");
  }
  const account = event.accountId === undefined ? undefined : accountId(event.accountId);
  const session = event.sessionId === undefined ? undefined : runtimeSessionId(event.sessionId);
  const reasonCode =
    event.reasonCode === undefined ? undefined : validatedReasonCode(event.reasonCode);
  const operationKind = event.operationKind;
  if (operationKind !== undefined && !ROUTING_OPERATION_KINDS.has(operationKind)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Routing operation kind is invalid");
  }
  return {
    requestId: eventRequestId,
    kind: event.kind,
    ...(session === undefined ? {} : { sessionId: session }),
    ...(account === undefined ? {} : { accountId: account }),
    occurredAt: validatedTimestamp(event.occurredAt, "Routing event timestamp is invalid"),
    ...(reasonCode === undefined ? {} : { reasonCode }),
    ...(operationKind === undefined ? {} : { operationKind }),
  };
}

function asError(value: unknown, message: string): Error {
  return value instanceof Error ? value : new Error(message, { cause: value });
}

export class SqliteRoutingHistoryRepository implements RoutingHistoryRepository {
  readonly #connection: DatabaseSync;
  readonly #writeMutex: AsyncMutex;

  public constructor(database: MetadataDatabase, writeMutex: AsyncMutex = createAsyncMutex()) {
    this.#connection = getConnection(database);
    this.#writeMutex = writeMutex;
  }

  public appendDecision(request: RequestId, decision: RoutingDecision): Promise<void> {
    return this.#writeMutex
      .runExclusive(() => {
        const requestIdentifier = requestId(request);
        const validated = validatedDecision(requestIdentifier, decision);
        this.#connection
          .prepare(
            `INSERT INTO routing_decisions
            (request_id, account_id, strategy, reason, alternatives_json, decided_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            requestIdentifier,
            validated.accountId,
            validated.strategy,
            validated.reason,
            JSON.stringify(validated.alternativesConsidered),
            validated.decidedAt,
          );
      })
      .catch((error: unknown) => Promise.reject(asError(error, "Routing decision write failed")));
  }

  public appendEvent(event: RoutingEvent): Promise<void> {
    return this.#writeMutex
      .runExclusive(() => {
        const validated = validatedEvent(event);
        this.#connection
          .prepare(
            `INSERT INTO request_events
            (request_id, session_id, account_id, kind, occurred_at, reason_code, operation_kind)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            validated.requestId,
            validated.sessionId ?? null,
            validated.accountId ?? null,
            validated.kind,
            validated.occurredAt,
            validated.reasonCode ?? null,
            validated.operationKind ?? null,
          );
      })
      .catch((error: unknown) => Promise.reject(asError(error, "Routing event write failed")));
  }

  public listEvents(request: RequestId): Promise<readonly RoutingEvent[]> {
    try {
      const requestIdentifier = requestId(request);
      const rows = this.#connection
        .prepare(
          `SELECT request_id, session_id, account_id, kind, occurred_at, reason_code,
                  operation_kind
             FROM request_events
            WHERE request_id = ?
            ORDER BY id ASC
            LIMIT ?`,
        )
        .all(requestIdentifier, MAX_EVENTS_PER_REQUEST) as readonly Record<string, unknown>[];
      return Promise.resolve(rows.map(decodeEvent));
    } catch (error) {
      return Promise.reject(asError(error, "Routing event lookup failed"));
    }
  }

  public listRecentEvents(limit: number): Promise<readonly RoutingEvent[]> {
    try {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RECENT_EVENTS) {
        throw new DomainError("INVALID_DOMAIN_VALUE", "Recent routing event limit is invalid");
      }
      const rows = this.#connection
        .prepare(
          `SELECT request_id, session_id, account_id, kind, occurred_at, reason_code,
                  operation_kind
             FROM request_events
            ORDER BY id DESC
            LIMIT ?`,
        )
        .all(limit) as readonly Record<string, unknown>[];
      return Promise.resolve([...rows].reverse().map(decodeEvent));
    } catch (error) {
      return Promise.reject(asError(error, "Recent routing event lookup failed"));
    }
  }
}

function decodeEvent(row: Record<string, unknown>): RoutingEvent {
  const sessionValue = row["session_id"];
  const accountValue = row["account_id"];
  return validatedEvent({
    requestId: requestId(requiredString(row["request_id"], "Routing request ID is invalid", 64)),
    ...(sessionValue === null
      ? {}
      : {
          sessionId: runtimeSessionId(
            requiredString(sessionValue, "Routing session ID is invalid", 64),
          ),
        }),
    ...(accountValue === null
      ? {}
      : {
          accountId: accountId(requiredString(accountValue, "Routing account ID is invalid", 64)),
        }),
    kind: requiredString(row["kind"], "Routing event kind is invalid", 64) as RoutingEvent["kind"],
    occurredAt: requiredString(row["occurred_at"], "Routing event timestamp is invalid", 64),
    ...(row["reason_code"] === null
      ? {}
      : { reasonCode: requiredString(row["reason_code"], "Routing reason code is invalid", 96) }),
    ...(row["operation_kind"] === null
      ? {}
      : {
          operationKind: requiredString(
            row["operation_kind"],
            "Routing operation kind is invalid",
            32,
          ) as RoutingOperationKind,
        }),
  });
}
