import {
  accountId,
  createAsyncMutex,
  DomainError,
  type AccountId,
  type AccountQuotaSnapshot,
  type AsyncMutex,
  type AbsoluteQuota,
  type QuotaSnapshotRepository,
  type QuotaResetCredit,
  type QuotaResetCredits,
  type QuotaWindow,
} from "@codex-switcher/core";
import type { DatabaseSync } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

const WINDOW_KINDS = new Set<QuotaWindow["kind"]>(["short", "weekly", "monthly", "other"]);
const SOURCES = new Set<QuotaWindow["source"]>(["upstream", "response-headers", "derived"]);
const CONFIDENCE = new Set<QuotaWindow["confidence"]>(["exact", "estimated", "unknown"]);
const RESET_STATUSES = new Set<QuotaResetCredit["status"]>([
  "available",
  "redeeming",
  "redeemed",
  "unknown",
]);
const RESET_TYPES = new Set<QuotaResetCredit["resetType"]>(["codex-rate-limits", "unknown"]);
const MAX_TEXT_LENGTH = 1_024;

function asError(value: unknown, message: string): Error {
  return value instanceof Error ? value : new Error(message, { cause: value });
}

function canonicalTimestamp(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function requiredString(value: unknown, message: string): string {
  if (typeof value !== "string" || value.trim().length === 0)
    throw new DomainError("INVALID_DOMAIN_VALUE", message);
  return value;
}

function optionalString(value: unknown, message: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredString(value, message);
}

function boundedOptionalString(value: unknown, message: string): string | undefined {
  const parsed = optionalString(value, message);
  if (parsed !== undefined && parsed.length > MAX_TEXT_LENGTH) {
    throw new DomainError("INVALID_DOMAIN_VALUE", message);
  }
  return parsed;
}

function optionalFinite(value: unknown, message: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", message);
  }
  return value;
}

function decodeAbsolute(value: unknown): AbsoluteQuota | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || value === null) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota absolute value is invalid");
  }
  const record = value as Record<string, unknown>;
  const remaining = optionalFinite(record["remaining"], "Quota absolute remaining is invalid");
  if (remaining === undefined)
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota absolute remaining is required");
  const capacity = optionalFinite(record["capacity"], "Quota absolute capacity is invalid");
  const unit = requiredString(record["unit"], "Quota absolute unit is required");
  const comparabilityKey = requiredString(
    record["comparabilityKey"],
    "Quota comparability key is required",
  );
  if (remaining < 0 || (capacity !== undefined && (capacity < 0 || remaining > capacity))) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota absolute bounds are invalid");
  }
  return { remaining, ...(capacity === undefined ? {} : { capacity }), unit, comparabilityKey };
}

function decodeWindow(value: unknown): QuotaWindow {
  if (typeof value !== "object" || value === null) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota window is invalid");
  }
  const record = value as Record<string, unknown>;
  const kind = requiredString(
    record["kind"],
    "Quota window kind is required",
  ) as QuotaWindow["kind"];
  const source = requiredString(
    record["source"],
    "Quota window source is required",
  ) as QuotaWindow["source"];
  const confidence = requiredString(
    record["confidence"],
    "Quota window confidence is required",
  ) as QuotaWindow["confidence"];
  if (!WINDOW_KINDS.has(kind) || !SOURCES.has(source) || !CONFIDENCE.has(confidence)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota window enum is invalid");
  }
  const observedAt = requiredString(record["observedAt"], "Quota observed timestamp is required");
  if (!canonicalTimestamp(observedAt))
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota observed timestamp is invalid");
  const resetsAt = optionalString(record["resetsAt"], "Quota reset timestamp is invalid");
  if (resetsAt !== undefined && !canonicalTimestamp(resetsAt)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota reset timestamp is invalid");
  }
  const usedPercent = optionalFinite(record["usedPercent"], "Quota used percent is invalid");
  const remainingPercent = optionalFinite(
    record["remainingPercent"],
    "Quota remaining percent is invalid",
  );
  const absolute = decodeAbsolute(record["absolute"]);
  const durationSeconds = optionalFinite(record["durationSeconds"], "Quota duration is invalid");
  const limitId = boundedOptionalString(record["limitId"], "Quota limit ID is invalid");
  const limitName = boundedOptionalString(record["limitName"], "Quota limit name is invalid");
  const window: QuotaWindow = {
    kind,
    ...(limitId === undefined ? {} : { limitId }),
    ...(limitName === undefined ? {} : { limitName }),
    ...(usedPercent === undefined ? {} : { usedPercent }),
    ...(remainingPercent === undefined ? {} : { remainingPercent }),
    ...(absolute === undefined ? {} : { absolute }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
    observedAt,
    source,
    confidence,
  };
  if (window.usedPercent !== undefined && (window.usedPercent < 0 || window.usedPercent > 100)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota used percent is out of range");
  }
  if (
    window.remainingPercent !== undefined &&
    (window.remainingPercent < 0 || window.remainingPercent > 100)
  ) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota remaining percent is out of range");
  }
  if (window.durationSeconds !== undefined && window.durationSeconds < 0) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota duration is out of range");
  }
  return window;
}

function decodeResetCredit(value: unknown): QuotaResetCredit {
  if (typeof value !== "object" || value === null) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota reset credit is invalid");
  }
  const record = value as Record<string, unknown>;
  const id = boundedOptionalString(record["id"], "Quota reset credit ID is invalid");
  const status = requiredString(
    record["status"],
    "Quota reset credit status is required",
  ) as QuotaResetCredit["status"];
  const resetType = requiredString(
    record["resetType"],
    "Quota reset credit type is required",
  ) as QuotaResetCredit["resetType"];
  const grantedAt = requiredString(
    record["grantedAt"],
    "Quota reset credit grant timestamp is required",
  );
  const expiresAt = optionalString(
    record["expiresAt"],
    "Quota reset credit expiry timestamp is invalid",
  );
  if (
    id === undefined ||
    !RESET_STATUSES.has(status) ||
    !RESET_TYPES.has(resetType) ||
    !canonicalTimestamp(grantedAt) ||
    (expiresAt !== undefined && !canonicalTimestamp(expiresAt))
  ) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota reset credit is invalid");
  }
  const title = boundedOptionalString(record["title"], "Quota reset credit title is invalid");
  const description = boundedOptionalString(
    record["description"],
    "Quota reset credit description is invalid",
  );
  return {
    id,
    resetType,
    status,
    grantedAt,
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
  };
}

function decodeResetCredits(value: unknown): QuotaResetCredits | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object") {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota reset credits are invalid");
  }
  const record = value as Record<string, unknown>;
  const availableCount = record["availableCount"];
  if (!Number.isSafeInteger(availableCount) || Number(availableCount) < 0) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota reset credit count is invalid");
  }
  const rawCredits = record["credits"];
  if (rawCredits !== undefined && (!Array.isArray(rawCredits) || rawCredits.length > 256)) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota reset credit details are invalid");
  }
  return {
    availableCount: Number(availableCount),
    ...(rawCredits === undefined ? {} : { credits: rawCredits.map(decodeResetCredit) }),
  };
}

function decodeSnapshot(row: Record<string, unknown>): AccountQuotaSnapshot {
  const account = accountId(requiredString(row["account_id"], "Quota account ID is required"));
  const capturedAt = requiredString(row["captured_at"], "Quota captured timestamp is required");
  const staleAfter = requiredString(row["stale_after"], "Quota stale timestamp is required");
  if (
    !canonicalTimestamp(capturedAt) ||
    !canonicalTimestamp(staleAfter) ||
    staleAfter <= capturedAt
  ) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota snapshot timestamps are invalid");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(requiredString(row["windows_json"], "Quota windows are required"));
  } catch (error) {
    throw new DomainError(
      "INVALID_DOMAIN_VALUE",
      `Quota windows JSON is invalid: ${asError(error, "parse failed").message}`,
    );
  }
  if (!Array.isArray(parsed) || parsed.length > 256) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota windows must be a bounded array");
  }
  const modelFamily = optionalString(row["model_family"], "Quota model family is invalid");
  let resetCredits: QuotaResetCredits | undefined;
  const resetCreditsJson = row["reset_credits_json"];
  if (resetCreditsJson !== undefined && resetCreditsJson !== null) {
    try {
      resetCredits = decodeResetCredits(
        JSON.parse(requiredString(resetCreditsJson, "Quota reset credits are required")),
      );
    } catch (error) {
      throw new DomainError(
        "INVALID_DOMAIN_VALUE",
        `Quota reset credits JSON is invalid: ${asError(error, "parse failed").message}`,
      );
    }
  }
  return {
    accountId: account,
    ...(modelFamily === undefined ? {} : { modelFamily }),
    windows: parsed.map(decodeWindow),
    ...(resetCredits === undefined ? {} : { resetCredits }),
    capturedAt,
    staleAfter,
  };
}

function validatedSnapshot(snapshot: AccountQuotaSnapshot): AccountQuotaSnapshot {
  if (
    !canonicalTimestamp(snapshot.capturedAt) ||
    !canonicalTimestamp(snapshot.staleAfter) ||
    snapshot.staleAfter <= snapshot.capturedAt ||
    snapshot.windows.length > 256
  ) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota snapshot metadata is invalid");
  }
  if (snapshot.modelFamily !== undefined && snapshot.modelFamily.trim().length === 0) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Quota model family must not be empty");
  }
  const resetCredits =
    snapshot.resetCredits === undefined ? undefined : decodeResetCredits(snapshot.resetCredits);
  return {
    accountId: accountId(snapshot.accountId),
    ...(snapshot.modelFamily === undefined ? {} : { modelFamily: snapshot.modelFamily }),
    windows: snapshot.windows.map(decodeWindow),
    ...(resetCredits === undefined ? {} : { resetCredits }),
    capturedAt: snapshot.capturedAt,
    staleAfter: snapshot.staleAfter,
  };
}

export class SqliteQuotaSnapshotRepository implements QuotaSnapshotRepository {
  static readonly retainedSnapshotsPerAccountAndModel = 8;

  readonly #connection: DatabaseSync;
  readonly #writeMutex: AsyncMutex;

  public constructor(database: MetadataDatabase, writeMutex: AsyncMutex = createAsyncMutex()) {
    this.#connection = getConnection(database);
    this.#writeMutex = writeMutex;
  }

  public latestForAccount(
    account: AccountId,
    modelFamily?: string,
  ): Promise<AccountQuotaSnapshot | null> {
    try {
      const row = this.#connection
        .prepare(
          `SELECT account_id, model_family, windows_json, reset_credits_json, captured_at, stale_after
             FROM quota_snapshots
            WHERE account_id = ? AND (? IS NULL OR model_family = ?)
            ORDER BY captured_at DESC, id DESC LIMIT 1`,
        )
        .get(account, modelFamily ?? null, modelFamily ?? null);
      return Promise.resolve(row === undefined ? null : decodeSnapshot(row));
    } catch (error) {
      return Promise.reject(asError(error, "Quota snapshot lookup failed"));
    }
  }

  public save(snapshot: AccountQuotaSnapshot): Promise<void> {
    return this.#writeMutex.runExclusive(() => {
      const validated = validatedSnapshot(snapshot);
      this.#connection.exec("BEGIN IMMEDIATE");
      try {
        this.#connection
          .prepare(
            `INSERT INTO quota_snapshots
              (account_id, model_family, windows_json, reset_credits_json, captured_at, stale_after)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            validated.accountId,
            validated.modelFamily ?? null,
            JSON.stringify(validated.windows),
            validated.resetCredits === undefined ? null : JSON.stringify(validated.resetCredits),
            validated.capturedAt,
            validated.staleAfter,
          );
        this.#connection
          .prepare(
            `DELETE FROM quota_snapshots
              WHERE id IN (
                SELECT id
                  FROM quota_snapshots
                 WHERE account_id = ? AND model_family IS ?
                 ORDER BY captured_at DESC, id DESC
                 LIMIT -1 OFFSET ?
              )`,
          )
          .run(
            validated.accountId,
            validated.modelFamily ?? null,
            SqliteQuotaSnapshotRepository.retainedSnapshotsPerAccountAndModel,
          );
        this.#connection.exec("COMMIT");
      } catch (error) {
        try {
          this.#connection.exec("ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError(
            [
              asError(error, "Quota snapshot write failed"),
              asError(rollbackError, "Quota snapshot rollback failed"),
            ],
            "Quota snapshot transaction failed",
          );
        }
        throw asError(error, "Quota snapshot write failed");
      }
    });
  }
}
