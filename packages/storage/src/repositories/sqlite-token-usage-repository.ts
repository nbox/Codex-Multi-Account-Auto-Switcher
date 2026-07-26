import {
  accountId,
  createAsyncMutex,
  requestId,
  type AsyncMutex,
  type ResponseTokenUsage,
  type TokenUsageAggregate,
  type TokenUsageRepository,
  type TokenUsageTotals,
} from "@codex-switcher/core";
import type { DatabaseSync, StatementResultingChanges } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

const MAX_MODEL_LENGTH = 256;

function canonicalTimestamp(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function tokenCount(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function validate(value: ResponseTokenUsage): ResponseTokenUsage {
  const inputTokens = tokenCount(value.inputTokens, "inputTokens");
  const cachedInputTokens = tokenCount(value.cachedInputTokens, "cachedInputTokens");
  const outputTokens = tokenCount(value.outputTokens, "outputTokens");
  const reasoningOutputTokens = tokenCount(value.reasoningOutputTokens, "reasoningOutputTokens");
  const totalTokens = tokenCount(value.totalTokens, "totalTokens");
  if (
    value.model.length === 0 ||
    value.model.length > MAX_MODEL_LENGTH ||
    value.model.trim() !== value.model ||
    /[\u0000-\u001f\u007f]/u.test(value.model) ||
    !canonicalTimestamp(value.capturedAt) ||
    cachedInputTokens > inputTokens ||
    reasoningOutputTokens > outputTokens ||
    totalTokens < inputTokens + outputTokens
  ) {
    throw new TypeError("Response token usage is invalid");
  }
  return {
    requestId: requestId(value.requestId),
    accountId: accountId(value.accountId),
    model: value.model,
    capturedAt: value.capturedAt,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    totalTokens,
  };
}

function changes(result: StatementResultingChanges): number {
  return typeof result.changes === "bigint" ? Number(result.changes) : result.changes;
}

function number(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Token usage aggregate has invalid ${key}`);
  }
  return value;
}

function totals(row: Record<string, unknown> | undefined): TokenUsageTotals {
  const value = row ?? {};
  return {
    responseCount: number({ response_count: value["response_count"] ?? 0 }, "response_count"),
    inputTokens: number({ input_tokens: value["input_tokens"] ?? 0 }, "input_tokens"),
    cachedInputTokens: number(
      { cached_input_tokens: value["cached_input_tokens"] ?? 0 },
      "cached_input_tokens",
    ),
    outputTokens: number({ output_tokens: value["output_tokens"] ?? 0 }, "output_tokens"),
    reasoningOutputTokens: number(
      { reasoning_output_tokens: value["reasoning_output_tokens"] ?? 0 },
      "reasoning_output_tokens",
    ),
    totalTokens: number({ total_tokens: value["total_tokens"] ?? 0 }, "total_tokens"),
  };
}

const AGGREGATE_COLUMNS = `
  COUNT(*) AS response_count,
  COALESCE(SUM(input_tokens), 0) AS input_tokens,
  COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
  COALESCE(SUM(output_tokens), 0) AS output_tokens,
  COALESCE(SUM(reasoning_output_tokens), 0) AS reasoning_output_tokens,
  COALESCE(SUM(total_tokens), 0) AS total_tokens
`;

export class SqliteTokenUsageRepository implements TokenUsageRepository {
  readonly #connection: DatabaseSync;

  public constructor(
    database: MetadataDatabase,
    private readonly mutex: AsyncMutex = createAsyncMutex(),
  ) {
    this.#connection = getConnection(database);
  }

  public record(usage: ResponseTokenUsage): Promise<boolean> {
    return this.mutex.runExclusive(() => {
      const value = validate(usage);
      const result = this.#connection
        .prepare(
          `INSERT OR IGNORE INTO response_token_usage
            (request_id, account_id, model, captured_at, input_tokens, cached_input_tokens,
             output_tokens, reasoning_output_tokens, total_tokens)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          value.requestId,
          value.accountId,
          value.model,
          value.capturedAt,
          value.inputTokens,
          value.cachedInputTokens,
          value.outputTokens,
          value.reasoningOutputTokens,
          value.totalTokens,
        );
      return changes(result) === 1;
    });
  }

  public summarize(startAt: string, endAt: string): Promise<TokenUsageAggregate> {
    try {
      if (
        !canonicalTimestamp(startAt) ||
        !canonicalTimestamp(endAt) ||
        Date.parse(startAt) >= Date.parse(endAt)
      ) {
        throw new TypeError("Token usage interval is invalid");
      }
      const where = "captured_at >= ? AND captured_at < ?";
      const overall = this.#connection
        .prepare(`SELECT ${AGGREGATE_COLUMNS} FROM response_token_usage WHERE ${where}`)
        .get(startAt, endAt);
      const accountRows = this.#connection
        .prepare(
          `SELECT account_id, ${AGGREGATE_COLUMNS}
             FROM response_token_usage WHERE ${where}
            GROUP BY account_id ORDER BY account_id`,
        )
        .all(startAt, endAt);
      const modelRows = this.#connection
        .prepare(
          `SELECT model, ${AGGREGATE_COLUMNS}
             FROM response_token_usage WHERE ${where}
            GROUP BY model ORDER BY model`,
        )
        .all(startAt, endAt);
      const dayRows = this.#connection
        .prepare(
          `SELECT substr(captured_at, 1, 10) AS date, ${AGGREGATE_COLUMNS}
             FROM response_token_usage WHERE ${where}
            GROUP BY substr(captured_at, 1, 10) ORDER BY date`,
        )
        .all(startAt, endAt);
      return Promise.resolve({
        totals: totals(overall),
        accounts: accountRows.map((row) => ({
          accountId: accountId(String(row["account_id"])),
          ...totals(row),
        })),
        models: modelRows.map((row) => ({
          model: String(row["model"]),
          ...totals(row),
        })),
        days: dayRows.map((row) => ({
          date: String(row["date"]),
          ...totals(row),
        })),
      });
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error("Token usage summary failed"),
      );
    }
  }

  public clear(): Promise<number> {
    return this.mutex.runExclusive(() =>
      changes(this.#connection.prepare("DELETE FROM response_token_usage").run()),
    );
  }
}
