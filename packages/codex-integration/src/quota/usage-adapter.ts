import {
  accountId,
  type AccountId,
  type AccountQuotaSnapshot,
  type QuotaResetCredit,
  type QuotaResetCredits,
  type QuotaWindow,
} from "@codex-switcher/core";

import { QuotaProbeError } from "./protocol-adapter.js";

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const RESET_CREDITS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const RESET_CREDITS_CONSUME_URL = `${RESET_CREDITS_URL}/consume`;
const DEFAULT_STALE_AFTER_MS = 5 * 60_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_ADDITIONAL_LIMITS = 64;
const MAX_RESET_CREDITS = 256;
const MAX_LABEL_LENGTH = 1_024;

type JsonRecord = Record<string, unknown>;

export interface CodexUsageProbeOptions {
  readonly accountId: AccountId | string;
  readonly providerAccountId: string;
  readonly accessToken: string;
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
  readonly staleAfterMs?: number;
  readonly fetch?: typeof fetch;
}

export interface CodexUsageObservation {
  readonly snapshot: AccountQuotaSnapshot;
  readonly status: number;
}

export type CodexQuotaResetOutcome =
  "already-redeemed" | "no-credit" | "nothing-to-reset" | "reset";

export interface ConsumeCodexQuotaResetOptions {
  readonly providerAccountId: string;
  readonly accessToken: string;
  readonly idempotencyKey: string;
  readonly creditId?: string;
  readonly signal?: AbortSignal;
  readonly fetch?: typeof fetch;
}

export class CodexQuotaResetError extends Error {
  public constructor(
    public readonly code: "AUTH_REQUIRED" | "FAILED" | "INELIGIBLE" | "INVALID_RESPONSE",
    message: string,
  ) {
    super(message);
    this.name = "CodexQuotaResetError";
  }
}

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

function first(record: JsonRecord | undefined, ...keys: readonly string[]): unknown {
  if (record === undefined) return undefined;
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) return record[key];
  }
  return undefined;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function boundedPercent(value: unknown): number | undefined {
  const parsed = finiteNumber(value);
  return parsed !== undefined && parsed >= 0 && parsed <= 100 ? parsed : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  const parsed = finiteNumber(value);
  return parsed !== undefined && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  const parsed = finiteNumber(value);
  return parsed !== undefined && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function boundedText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_LABEL_LENGTH ? trimmed : undefined;
}

function timestamp(value: unknown): string | undefined {
  const numeric = finiteNumber(value);
  const parsed =
    numeric === undefined
      ? typeof value === "string"
        ? Date.parse(value)
        : Number.NaN
      : numeric < 10_000_000_000
        ? numeric * 1_000
        : numeric;
  return Number.isFinite(parsed) && parsed > 0 ? new Date(parsed).toISOString() : undefined;
}

function resetTimestamp(record: JsonRecord, nowMs: number): string | undefined {
  const direct = timestamp(first(record, "reset_at", "resets_at", "resetsAt"));
  if (direct !== undefined) return direct;
  const after = positiveInteger(first(record, "reset_after_seconds", "resetAfterSeconds"));
  return after === undefined ? undefined : new Date(nowMs + after * 1_000).toISOString();
}

function kindForDuration(durationSeconds: number | undefined): QuotaWindow["kind"] {
  if (durationSeconds === undefined) return "other";
  if (durationSeconds <= 24 * 60 * 60) return "short";
  if (durationSeconds <= 10_080 * 60) return "weekly";
  if (durationSeconds >= 27 * 24 * 60 * 60) return "monthly";
  return "other";
}

function normalizeWindow(
  value: unknown,
  input: {
    readonly observedAt: string;
    readonly nowMs: number;
    readonly limitId: string;
    readonly limitName?: string;
  },
): QuotaWindow | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const usedPercent = boundedPercent(first(record, "used_percent", "usedPercent"));
  const durationSeconds = positiveInteger(
    first(record, "limit_window_seconds", "window_seconds", "windowDurationSeconds"),
  );
  const durationMinutes = positiveInteger(first(record, "windowDurationMins"));
  const resolvedDurationSeconds =
    durationSeconds ?? (durationMinutes === undefined ? undefined : durationMinutes * 60);
  const resetsAt = resetTimestamp(record, input.nowMs);
  if (
    usedPercent === undefined &&
    resolvedDurationSeconds === undefined &&
    resetsAt === undefined
  ) {
    return undefined;
  }
  return {
    kind: kindForDuration(resolvedDurationSeconds),
    limitId: input.limitId,
    ...(input.limitName === undefined ? {} : { limitName: input.limitName }),
    ...(usedPercent === undefined
      ? {}
      : { usedPercent, remainingPercent: Math.max(0, 100 - usedPercent) }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(resolvedDurationSeconds === undefined ? {} : { durationSeconds: resolvedDurationSeconds }),
    observedAt: input.observedAt,
    source: "upstream",
    confidence:
      usedPercent !== undefined && resolvedDurationSeconds !== undefined && resetsAt !== undefined
        ? "exact"
        : "estimated",
  };
}

function normalizeRateLimit(
  value: unknown,
  input: {
    readonly observedAt: string;
    readonly nowMs: number;
    readonly limitId: string;
    readonly limitName?: string;
  },
): readonly QuotaWindow[] {
  const record = asRecord(value);
  if (record === undefined) return [];
  return [
    normalizeWindow(first(record, "primary_window", "primaryWindow", "primary"), input),
    normalizeWindow(first(record, "secondary_window", "secondaryWindow", "secondary"), input),
  ].filter((window): window is QuotaWindow => window !== undefined);
}

function normalizeResetCredit(value: unknown): QuotaResetCredit | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const id = boundedText(record["id"]);
  const grantedAt = timestamp(first(record, "granted_at", "grantedAt"));
  if (id === undefined || grantedAt === undefined) return undefined;
  const rawStatus = boundedText(record["status"])?.toLowerCase();
  const status: QuotaResetCredit["status"] =
    rawStatus === "available" || rawStatus === "redeeming" || rawStatus === "redeemed"
      ? rawStatus
      : "unknown";
  const rawType = boundedText(first(record, "reset_type", "resetType"));
  const resetType: QuotaResetCredit["resetType"] =
    rawType === "codexRateLimits" ||
    rawType === "codex_rate_limits" ||
    rawType === "codex-rate-limits"
      ? "codex-rate-limits"
      : "unknown";
  const expiresAt = timestamp(first(record, "expires_at", "expiresAt"));
  const title = boundedText(record["title"]);
  const description = boundedText(record["description"]);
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

function normalizeResetCredits(value: unknown): QuotaResetCredits | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const availableCount = nonNegativeInteger(first(record, "available_count", "availableCount"));
  if (availableCount === undefined) return undefined;
  const rawCredits = first(record, "credits");
  const credits =
    Array.isArray(rawCredits) && rawCredits.length <= MAX_RESET_CREDITS
      ? rawCredits
          .map((credit) => normalizeResetCredit(credit))
          .filter((credit): credit is QuotaResetCredit => credit !== undefined)
      : undefined;
  return {
    availableCount,
    ...(credits === undefined ? {} : { credits }),
  };
}

function normalizeUsage(
  account: AccountId,
  value: unknown,
  resetCreditValue: unknown,
  observedAt: Date,
  staleAfterMs: number,
): AccountQuotaSnapshot | null {
  const root = asRecord(value);
  if (root === undefined) return null;
  const nowMs = observedAt.getTime();
  const observed = observedAt.toISOString();
  const windows: QuotaWindow[] = [
    ...normalizeRateLimit(first(root, "rate_limit", "rateLimits"), {
      observedAt: observed,
      nowMs,
      limitId: "codex",
    }),
  ];
  const additional = first(root, "additional_rate_limits", "additionalRateLimits");
  if (Array.isArray(additional) && additional.length <= MAX_ADDITIONAL_LIMITS) {
    for (const item of additional) {
      const record = asRecord(item);
      const limitId = boundedText(first(record, "metered_feature", "limit_id", "limitId"));
      if (record === undefined || limitId === undefined) continue;
      const limitName = boundedText(first(record, "limit_name", "limitName"));
      windows.push(
        ...normalizeRateLimit(first(record, "rate_limit", "rateLimits"), {
          observedAt: observed,
          nowMs,
          limitId,
          ...(limitName === undefined ? {} : { limitName }),
        }),
      );
    }
  }
  const resetCredits =
    normalizeResetCredits(resetCreditValue) ??
    normalizeResetCredits(first(root, "rate_limit_reset_credits", "rateLimitResetCredits"));
  if (windows.length === 0) return null;
  return {
    accountId: account,
    windows,
    ...(resetCredits === undefined ? {} : { resetCredits }),
    capturedAt: observed,
    staleAfter: new Date(nowMs + staleAfterMs).toISOString(),
  };
}

function requestHeaders(accessToken: string, providerAccountId: string): Headers {
  if (accessToken.trim().length === 0) throw new TypeError("Access token is required");
  const normalizedAccountId = providerAccountId.trim();
  if (normalizedAccountId.length === 0 || normalizedAccountId.length > MAX_LABEL_LENGTH) {
    throw new TypeError("Provider account ID is invalid");
  }
  return new Headers({
    accept: "application/json",
    authorization: `Bearer ${accessToken}`,
    "cache-control": "no-cache, no-store",
    "chatgpt-account-id": normalizedAccountId,
    "oai-product-sku": "CODEX",
    "openai-beta": "codex-1",
    originator: "codex_cli_rs",
  });
}

async function readJson(response: Response): Promise<unknown> {
  const body = await response.text();
  if (body.length > MAX_RESPONSE_BYTES) throw new Error("Quota response is too large");
  return body.length === 0 ? undefined : JSON.parse(body);
}

async function bestEffortResetCredits(
  requestFetch: typeof fetch,
  headers: Headers,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  try {
    const response = await requestFetch(RESET_CREDITS_URL, {
      method: "GET",
      headers,
      ...(signal === undefined ? {} : { signal }),
    });
    return response.ok ? await readJson(response) : undefined;
  } catch {
    return undefined;
  }
}

/** Read current account-scoped Codex limits without creating a model response. */
export async function probeCodexUsage(
  options: CodexUsageProbeOptions,
): Promise<CodexUsageObservation> {
  const requestFetch = options.fetch ?? globalThis.fetch;
  const headers = requestHeaders(options.accessToken, options.providerAccountId);
  let response: Response;
  try {
    response = await requestFetch(USAGE_URL, {
      method: "GET",
      headers,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch {
    if (options.signal?.aborted) {
      throw new QuotaProbeError("ABORTED", "Quota probe was cancelled");
    }
    throw new QuotaProbeError("FAILED", "Quota usage request failed");
  }
  if (response.status === 401 || response.status === 403) {
    throw new QuotaProbeError("AUTH_REQUIRED", "Quota usage requires authentication");
  }
  if (!response.ok) {
    throw new QuotaProbeError(
      response.status >= 500 ? "FAILED" : "NO_QUOTA_DATA",
      "Quota usage request was rejected",
    );
  }
  let body: unknown;
  try {
    body = await readJson(response);
  } catch {
    throw new QuotaProbeError("NO_QUOTA_DATA", "Quota usage response was invalid");
  }
  const resetCredits = await bestEffortResetCredits(requestFetch, headers, options.signal);
  const observedAt = (options.now ?? (() => new Date()))();
  const staleAfterMs = Math.max(
    1_000,
    Math.min(options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS, 31 * 86_400_000),
  );
  const snapshot = normalizeUsage(
    accountId(options.accountId),
    body,
    resetCredits,
    observedAt,
    staleAfterMs,
  );
  if (snapshot === null) {
    throw new QuotaProbeError("NO_QUOTA_DATA", "Quota usage did not include recognized windows");
  }
  return { snapshot, status: response.status };
}

function resetOutcome(value: unknown): CodexQuotaResetOutcome | undefined {
  const record = asRecord(value);
  const raw = boundedText(first(record, "outcome", "status"))
    ?.replaceAll("_", "")
    .toLowerCase();
  if (raw === "reset" || raw === "success" || raw === "redeemed") return "reset";
  if (raw === "alreadyredeemed") return "already-redeemed";
  if (raw === "nothingtoreset") return "nothing-to-reset";
  if (raw === "nocredit") return "no-credit";
  return undefined;
}

/** Consume one earned reset credit. Callers must obtain explicit user confirmation first. */
export async function consumeCodexQuotaReset(
  options: ConsumeCodexQuotaResetOptions,
): Promise<CodexQuotaResetOutcome> {
  if (options.idempotencyKey.trim().length === 0 || options.idempotencyKey.length > 256) {
    throw new TypeError("Reset idempotency key is invalid");
  }
  if (options.creditId !== undefined && options.creditId.trim().length === 0) {
    throw new TypeError("Reset credit ID is invalid");
  }
  const requestFetch = options.fetch ?? globalThis.fetch;
  const headers = requestHeaders(options.accessToken, options.providerAccountId);
  headers.set("content-type", "application/json");
  let response: Response;
  try {
    response = await requestFetch(RESET_CREDITS_CONSUME_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({
        redeem_request_id: options.idempotencyKey,
        ...(options.creditId === undefined ? {} : { credit_id: options.creditId }),
      }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch {
    throw new CodexQuotaResetError("FAILED", "Quota reset request failed");
  }
  if (response.status === 401) {
    throw new CodexQuotaResetError("AUTH_REQUIRED", "Quota reset requires authentication");
  }
  if (response.status === 403) {
    throw new CodexQuotaResetError("INELIGIBLE", "Account is not eligible for a quota reset");
  }
  if (!response.ok) {
    throw new CodexQuotaResetError("FAILED", "Quota reset request was rejected");
  }
  let body: unknown;
  try {
    body = await readJson(response);
  } catch {
    throw new CodexQuotaResetError("INVALID_RESPONSE", "Quota reset response was invalid");
  }
  return resetOutcome(body) ?? "reset";
}
