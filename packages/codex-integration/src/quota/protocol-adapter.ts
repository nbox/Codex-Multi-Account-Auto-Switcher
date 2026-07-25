import {
  accountId,
  type AccountId,
  type AccountQuotaSnapshot,
  type HeaderReader,
  type QuotaConfidence,
  type QuotaWindow,
} from "@codex-switcher/core";

const MAX_WINDOW_MINUTES = 31 * 24 * 60;
const DEFAULT_STALE_AFTER_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 60_000;
const QUOTA_PROBE_URL = "https://chatgpt.com/backend-api/codex/responses";

export const DEFAULT_QUOTA_PROBE_MODELS = Object.freeze(["gpt-5.6-sol", "gpt-5.5"]);

export interface QuotaHeaderParseInput {
  readonly accountId: AccountId;
  readonly headers: HeaderReader;
  readonly status: number;
  readonly observedAt: Date;
  readonly modelFamily?: string;
  readonly staleAfterMs?: number;
}

export interface QuotaHeaderParseResult {
  readonly httpStatus: number;
  readonly snapshot: AccountQuotaSnapshot;
  readonly unknownHeaders: readonly string[];
}

export interface QuotaProbeHttpRequest {
  readonly accessToken: string;
  readonly model: string;
  readonly signal: AbortSignal;
}

export interface QuotaProbeHttpResponse {
  readonly status: number;
  readonly headers: HeaderReader;
}

export interface QuotaProbeHttpClient {
  request(input: QuotaProbeHttpRequest): Promise<QuotaProbeHttpResponse>;
}

export interface CreateQuotaProbeHttpClientOptions {
  readonly providerAccountId: string;
  readonly fetch?: typeof fetch;
}

export interface QuotaProbeOptions {
  readonly accountId: AccountId | string;
  readonly accessToken: string;
  readonly model?: string;
  readonly fallbackModels?: readonly string[];
  readonly now?: () => Date;
  readonly staleAfterMs?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface QuotaProbeObservation {
  readonly model: string;
  readonly status: number;
  readonly snapshot: AccountQuotaSnapshot;
  readonly unknownHeaders: readonly string[];
}

export type QuotaProbeErrorCode =
  "ABORTED" | "AUTH_REQUIRED" | "ENTITLEMENT_REQUIRED" | "FAILED" | "NO_QUOTA_DATA" | "TIMED_OUT";

export class QuotaProbeError extends Error {
  public constructor(
    public readonly code: QuotaProbeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "QuotaProbeError";
  }
}

/** Build the compatibility-proven Codex Responses probe without persisting its credential. */
export function createCodexQuotaProbeHttpClient(
  options: CreateQuotaProbeHttpClientOptions,
): QuotaProbeHttpClient {
  const providerAccountId = options.providerAccountId.trim();
  if (providerAccountId.length === 0 || providerAccountId.length > 1_024) {
    throw new TypeError("Provider account ID is invalid");
  }
  const requestFetch = options.fetch ?? globalThis.fetch;
  return {
    async request(input) {
      const headers = new Headers({
        accept: "text/event-stream",
        authorization: `Bearer ${input.accessToken}`,
        "chatgpt-account-id": providerAccountId,
        "content-type": "application/json",
        "openai-beta": "responses=experimental",
        originator: "codex_cli_rs",
      });
      const response = await requestFetch(QUOTA_PROBE_URL, {
        method: "POST",
        headers,
        signal: input.signal,
        body: JSON.stringify({
          model: input.model,
          stream: true,
          store: false,
          include: ["reasoning.encrypted_content"],
          instructions: "Return a minimal response for a local availability check.",
          input: [
            {
              role: "user",
              type: "message",
              content: [{ type: "input_text", text: "quota check" }],
            },
          ],
          reasoning: { effort: "low", summary: "auto" },
          text: { verbosity: "low" },
        }),
      });
      try {
        await response.body?.cancel();
      } catch {
        // The response headers remain sufficient even if cancellation races completion.
      }
      return { headers: response.headers, status: response.status };
    },
  };
}

function parseFinite(value: string | null): number | undefined {
  if (value === null || !/^(?:\d+)(?:\.\d+)?$/u.test(value.trim())) return undefined;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parsePositiveInteger(value: string | null, maximum: number): number | undefined {
  const parsed = parseFinite(value);
  return parsed !== undefined && Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum
    ? parsed
    : undefined;
}

function parsePercent(value: string | null): number | undefined {
  const parsed = parseFinite(value);
  return parsed !== undefined && parsed >= 0 && parsed <= 100 ? parsed : undefined;
}

function parseEpochOrDate(value: string | null, nowMs: number): string | undefined {
  if (value === null || value.trim().length === 0) return undefined;
  const trimmed = value.trim();
  const numeric = /^\d+$/u.test(trimmed) ? Number(trimmed) : undefined;
  const epochMs =
    numeric !== undefined && Number.isSafeInteger(numeric)
      ? numeric < 10_000_000_000
        ? numeric * 1_000
        : numeric
      : Date.parse(trimmed);
  if (!Number.isSafeInteger(epochMs) || epochMs <= nowMs) return undefined;
  return new Date(epochMs).toISOString();
}

function parseResetAt(headers: HeaderReader, prefix: string, nowMs: number): string | undefined {
  const afterSeconds = parsePositiveInteger(
    headers.get(`${prefix}-reset-after-seconds`),
    MAX_WINDOW_MINUTES * 60,
  );
  if (afterSeconds !== undefined) {
    return new Date(nowMs + afterSeconds * 1_000).toISOString();
  }
  return parseEpochOrDate(headers.get(`${prefix}-reset-at`), nowMs);
}

function kindForDuration(durationSeconds: number | undefined): QuotaWindow["kind"] {
  if (durationSeconds === undefined) return "other";
  if (durationSeconds <= 24 * 60 * 60) return "short";
  if (durationSeconds <= 10_080 * 60) return "weekly";
  if (durationSeconds >= 27 * 24 * 60 * 60) return "monthly";
  return "other";
}

function parseWindow(
  headers: HeaderReader,
  prefix: string,
  observedAt: string,
  nowMs: number,
  modelFamily: string | undefined,
): QuotaWindow | undefined {
  const usedPercent = parsePercent(headers.get(`${prefix}-used-percent`));
  const durationMinutes = parsePositiveInteger(
    headers.get(`${prefix}-window-minutes`),
    MAX_WINDOW_MINUTES,
  );
  const durationSeconds = durationMinutes === undefined ? undefined : durationMinutes * 60;
  const resetsAt = parseResetAt(headers, prefix, nowMs);
  const remaining = parseFinite(headers.get(`${prefix}-remaining`));
  const capacity = parseFinite(headers.get(`${prefix}-limit`));
  const unit = headers.get(`${prefix}-unit`)?.trim().toLowerCase();
  const absolute =
    remaining !== undefined &&
    remaining >= 0 &&
    (capacity === undefined || capacity >= remaining) &&
    unit !== undefined &&
    unit.length > 0
      ? {
          remaining,
          ...(capacity === undefined ? {} : { capacity }),
          unit,
          comparabilityKey:
            headers.get(`${prefix}-comparability-key`)?.trim().toLowerCase() ||
            `${modelFamily ?? "unknown"}:${unit}`,
        }
      : undefined;
  if (
    usedPercent === undefined &&
    durationSeconds === undefined &&
    resetsAt === undefined &&
    absolute === undefined
  ) {
    return undefined;
  }
  const confidence: QuotaConfidence =
    absolute !== undefined && resetsAt !== undefined ? "exact" : "estimated";
  return {
    kind: kindForDuration(durationSeconds),
    ...(usedPercent === undefined ? {} : { usedPercent, remainingPercent: 100 - usedPercent }),
    ...(absolute === undefined ? {} : { absolute }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
    observedAt,
    source: "response-headers",
    confidence,
  };
}

function unknownHeaderNames(headers: HeaderReader): readonly string[] {
  const keys = headers.keys?.();
  if (keys === undefined) return [];
  const known =
    /^(?:x-codex-(?:primary|secondary|additional)-(?:used-percent|window-minutes|reset-at|reset-after-seconds|remaining|limit|unit|comparability-key)|x-codex-(?:plan-type|active-limit))$/u;
  return [...keys]
    .map((key) => key.toLowerCase())
    .filter((key) => key.startsWith("x-codex-") && !known.test(key))
    .filter((key, index, all) => all.indexOf(key) === index)
    .sort();
}

/** Normalize observed quota headers into the runtime-neutral core snapshot. */
export function parseQuotaHeaders(input: QuotaHeaderParseInput): QuotaHeaderParseResult | null {
  const observedMs = input.observedAt.getTime();
  if (!Number.isSafeInteger(observedMs)) return null;
  const observedAt = input.observedAt.toISOString();
  const primary = parseWindow(
    input.headers,
    "x-codex-primary",
    observedAt,
    observedMs,
    input.modelFamily,
  );
  const secondary = parseWindow(
    input.headers,
    "x-codex-secondary",
    observedAt,
    observedMs,
    input.modelFamily,
  );
  const additional = parseWindow(
    input.headers,
    "x-codex-additional",
    observedAt,
    observedMs,
    input.modelFamily,
  );
  const unknownHeaders = unknownHeaderNames(input.headers);
  if (
    primary === undefined &&
    secondary === undefined &&
    additional === undefined &&
    unknownHeaders.length === 0
  ) {
    return null;
  }
  const staleAfterMs = Math.max(
    1_000,
    Math.min(input.staleAfterMs ?? DEFAULT_STALE_AFTER_MS, 31 * 86_400_000),
  );
  return {
    httpStatus: input.status,
    snapshot: {
      accountId: input.accountId,
      ...(input.modelFamily === undefined ? {} : { modelFamily: input.modelFamily }),
      windows: [primary, secondary, additional].filter(
        (window): window is QuotaWindow => window !== undefined,
      ),
      capturedAt: observedAt,
      staleAfter: new Date(observedMs + staleAfterMs).toISOString(),
    },
    unknownHeaders,
  };
}

function normalizeModels(
  preferred: string | undefined,
  fallbacks: readonly string[] | undefined,
): readonly string[] {
  return [...new Set([preferred, ...(fallbacks ?? DEFAULT_QUOTA_PROBE_MODELS)])]
    .map((model) => model?.trim())
    .filter((model): model is string => model !== undefined && model.length > 0);
}

function timeoutFor(value: number | undefined): number {
  const timeout = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1_000) return DEFAULT_TIMEOUT_MS;
  return Math.min(timeout, MAX_TIMEOUT_MS);
}

/** Probe models sequentially; the injected client owns HTTP and the access token never leaves it. */
export async function probeQuota(
  client: QuotaProbeHttpClient,
  options: QuotaProbeOptions,
): Promise<QuotaProbeObservation> {
  const models = normalizeModels(options.model, options.fallbackModels);
  const now = options.now ?? (() => new Date());
  const account = accountId(options.accountId);
  const timeoutMs = timeoutFor(options.timeoutMs);
  let sawNoQuotaData = false;
  for (const model of models) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) controller.abort();
    try {
      const request = client.request({
        accessToken: options.accessToken,
        model,
        signal: controller.signal,
      });
      const response = await new Promise<QuotaProbeHttpResponse>((resolve, reject) => {
        const onRequestAbort = () => {
          controller.signal.removeEventListener("abort", onRequestAbort);
          reject(
            new QuotaProbeError(
              timedOut ? "TIMED_OUT" : "ABORTED",
              timedOut ? "Quota probe timed out" : "Quota probe was cancelled",
            ),
          );
        };
        if (controller.signal.aborted) {
          onRequestAbort();
        } else {
          controller.signal.addEventListener("abort", onRequestAbort, { once: true });
        }
        request.then(
          (value) => {
            controller.signal.removeEventListener("abort", onRequestAbort);
            resolve(value);
          },
          () => {
            controller.signal.removeEventListener("abort", onRequestAbort);
            reject(new QuotaProbeError("FAILED", "Quota probe request failed"));
          },
        );
      });
      if (options.signal?.aborted) {
        throw new QuotaProbeError("ABORTED", "Quota probe was cancelled");
      }
      if (timedOut) throw new QuotaProbeError("TIMED_OUT", "Quota probe timed out");
      if (response.status === 401 || response.status === 403) {
        throw new QuotaProbeError("AUTH_REQUIRED", "Quota probe requires authentication");
      }
      const parsed = parseQuotaHeaders({
        accountId: account,
        headers: response.headers,
        observedAt: now(),
        status: response.status,
        ...(options.staleAfterMs === undefined ? {} : { staleAfterMs: options.staleAfterMs }),
        modelFamily: model,
      });
      if (parsed !== null) {
        return {
          model,
          snapshot: parsed.snapshot,
          status: parsed.httpStatus,
          unknownHeaders: parsed.unknownHeaders,
        };
      }
      sawNoQuotaData = true;
      if (response.status >= 400 && response.status < 500 && response.status !== 429) continue;
    } catch (error) {
      if (error instanceof QuotaProbeError) throw error;
      if (options.signal?.aborted)
        throw new QuotaProbeError("ABORTED", "Quota probe was cancelled");
      if (timedOut) throw new QuotaProbeError("TIMED_OUT", "Quota probe timed out");
      throw new QuotaProbeError("FAILED", "Quota probe request failed");
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }
  if (sawNoQuotaData) {
    throw new QuotaProbeError("NO_QUOTA_DATA", "Quota response did not include recognized windows");
  }
  throw new QuotaProbeError("ENTITLEMENT_REQUIRED", "No supported quota probe model is available");
}
