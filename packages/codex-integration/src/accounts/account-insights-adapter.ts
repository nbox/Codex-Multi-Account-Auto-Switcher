const ACCOUNT_CHECK_URL = "https://chatgpt.com/backend-api/wham/accounts/check";
const PROFILE_URL = "https://chatgpt.com/backend-api/wham/profiles/me";
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_TEXT_LENGTH = 1_024;
const MAX_ACCOUNT_CANDIDATES = 256;
const MAX_TOP_INVOCATIONS = 20;
const MAX_DAILY_USAGE_BUCKETS = 400;
const DEFAULT_TIMEOUT_MS = 10_000;

type JsonRecord = Record<string, unknown>;

export interface CodexAccountAccessInsights {
  readonly role?: string;
  readonly structure?: string;
  readonly plan?: string;
  readonly residencyRegion?: string;
  readonly canAccessWithSession?: boolean;
  readonly deactivated?: boolean;
  readonly accountSwitchingEnabled?: boolean;
  readonly zeroDataRetention?: boolean;
  readonly internal?: boolean;
  readonly fedRamp?: boolean;
}

export interface CodexAccountProfileInsights {
  readonly username?: string;
  readonly displayName?: string;
  readonly lifetimeTokens?: number;
  readonly peakDailyTokens?: number;
  readonly currentStreakDays?: number;
  readonly longestStreakDays?: number;
  readonly totalThreads?: number;
  readonly longestRunningTurnSeconds?: number;
  readonly fastModeUsagePercent?: number;
  readonly totalSkillsUsed?: number;
  readonly uniqueSkillsUsed?: number;
  readonly reasoningEffort?: string;
  readonly reasoningEffortPercent?: number;
  readonly statsAsOf?: string;
  readonly generatedAt?: string;
  readonly dailyUsageBuckets?: readonly CodexAccountTokenUsageBucket[];
  readonly topInvocations?: {
    readonly name: string;
    readonly kind?: string;
    readonly count: number;
  }[];
}

export interface CodexAccountTokenUsageBucket {
  readonly startDate: string;
  readonly tokens: number;
}

export interface CodexAccountInsights {
  readonly access?: CodexAccountAccessInsights;
  readonly profile?: CodexAccountProfileInsights;
}

export interface CodexAccountInsightsOptions {
  readonly providerAccountId: string;
  readonly accessToken: string;
  readonly signal?: AbortSignal;
  readonly fetch?: typeof fetch;
  /** Usage needs profile statistics, not a second account-access request. */
  readonly profileOnly?: boolean;
  readonly timeoutMs?: number;
}

export class CodexAccountInsightsError extends Error {
  public constructor(
    public readonly code: "AUTH_REQUIRED" | "FAILED" | "NO_DATA" | "INVALID_RESPONSE",
    message: string,
  ) {
    super(message);
    this.name = "CodexAccountInsightsError";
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

function boundedText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_TEXT_LENGTH ? trimmed : undefined;
}

function finiteNonNegative(value: unknown): number | undefined {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function nonNegativeSafeInteger(value: unknown): number | undefined {
  const parsed = finiteNonNegative(value);
  return parsed !== undefined && Number.isSafeInteger(parsed) ? parsed : undefined;
}

function boundedPercent(value: unknown): number | undefined {
  const parsed = finiteNonNegative(value);
  return parsed !== undefined && parsed <= 100 ? parsed : undefined;
}

function booleanValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true") return true;
  if (value === 0 || value === "0" || value === "false") return false;
  return undefined;
}

function timestamp(value: unknown): string | undefined {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function calendarDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return undefined;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
    ? value
    : undefined;
}

function firstAcross(records: readonly (JsonRecord | undefined)[], ...keys: readonly string[]) {
  for (const record of records) {
    const value = first(record, ...keys);
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function compact<T extends object>(value: T): T | undefined {
  return Object.keys(value).length === 0 ? undefined : value;
}

function accountRecord(value: unknown, providerAccountId: string): JsonRecord | undefined {
  const root = asRecord(value);
  if (root === undefined) return undefined;
  const direct = asRecord(first(root, "account", "current_account", "currentAccount"));
  if (direct !== undefined) return direct;
  const accounts = first(root, "accounts", "items");
  if (Array.isArray(accounts) && accounts.length <= MAX_ACCOUNT_CANDIDATES) {
    return accounts.map(asRecord).find((candidate) => {
      return boundedText(first(candidate, "id", "account_id", "accountId")) === providerAccountId;
    });
  }
  const keyed = asRecord(accounts)?.[providerAccountId];
  return asRecord(keyed) ?? root;
}

function normalizeAccess(
  value: unknown,
  providerAccountId: string,
): CodexAccountAccessInsights | undefined {
  const record = accountRecord(value, providerAccountId);
  if (record === undefined) return undefined;
  const role = boundedText(first(record, "role", "account_role", "accountRole"));
  const structure = boundedText(
    first(record, "structure", "account_structure", "accountStructure"),
  );
  const plan = boundedText(first(record, "plan", "plan_type", "planType"));
  const residencyRegion = boundedText(first(record, "residency_region", "residencyRegion"));
  const canAccessWithSession = booleanValue(
    first(record, "can_access_with_session", "canAccessWithSession"),
  );
  const deactivated = booleanValue(first(record, "is_deactivated", "deactivated"));
  const accountSwitchingEnabled = booleanValue(
    first(record, "enable_account_switching", "accountSwitchingEnabled"),
  );
  const zeroDataRetention = booleanValue(
    first(record, "is_zdr", "zero_data_retention", "zeroDataRetention"),
  );
  const internal = booleanValue(first(record, "is_internal", "internal"));
  const fedRamp = booleanValue(first(record, "is_fedramp", "fedramp", "fedRamp"));
  return compact({
    ...(role === undefined ? {} : { role }),
    ...(structure === undefined ? {} : { structure }),
    ...(plan === undefined ? {} : { plan }),
    ...(residencyRegion === undefined ? {} : { residencyRegion }),
    ...(canAccessWithSession === undefined ? {} : { canAccessWithSession }),
    ...(deactivated === undefined ? {} : { deactivated }),
    ...(accountSwitchingEnabled === undefined ? {} : { accountSwitchingEnabled }),
    ...(zeroDataRetention === undefined ? {} : { zeroDataRetention }),
    ...(internal === undefined ? {} : { internal }),
    ...(fedRamp === undefined ? {} : { fedRamp }),
  });
}

function normalizeTopInvocations(value: unknown): CodexAccountProfileInsights["topInvocations"] {
  if (!Array.isArray(value) || value.length > 256) return undefined;
  const normalized = value
    .map((item) => {
      const record = asRecord(item);
      const name = boundedText(first(record, "name", "invocation", "label"));
      const count = finiteNonNegative(first(record, "count", "usage_count", "usageCount"));
      const kind = boundedText(first(record, "type", "kind"));
      return name === undefined || count === undefined
        ? undefined
        : { name, count, ...(kind === undefined ? {} : { kind }) };
    })
    .filter((item): item is NonNullable<typeof item> => item !== undefined)
    .slice(0, MAX_TOP_INVOCATIONS);
  return normalized.length === 0 ? undefined : normalized;
}

function normalizeDailyUsageBuckets(
  value: unknown,
): readonly CodexAccountTokenUsageBucket[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length === 0) return [];
  const byDate = new Map<string, number>();
  for (const item of value.slice(0, MAX_DAILY_USAGE_BUCKETS)) {
    const record = asRecord(item);
    const startDate = calendarDate(first(record, "start_date", "startDate", "date"));
    const tokens = nonNegativeSafeInteger(first(record, "tokens", "token_count", "tokenCount"));
    if (startDate === undefined || tokens === undefined) continue;
    byDate.set(startDate, Math.max(tokens, byDate.get(startDate) ?? 0));
  }
  const buckets = [...byDate]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([startDate, tokens]) => ({ startDate, tokens }));
  return buckets.length === 0 ? undefined : buckets;
}

function normalizeProfile(value: unknown): CodexAccountProfileInsights | undefined {
  const root = asRecord(value);
  if (root === undefined) return undefined;
  const profile = asRecord(first(root, "profile", "user")) ?? root;
  const stats = asRecord(first(root, "stats", "statistics")) ?? asRecord(profile["stats"]) ?? root;
  const metadata = asRecord(first(root, "metadata", "meta"));
  const statSources = [stats, root, profile] as const;
  const username = boundedText(first(profile, "username", "user_name", "handle"));
  const displayName = boundedText(first(profile, "display_name", "displayName", "name"));
  const lifetimeTokens = nonNegativeSafeInteger(
    firstAcross(statSources, "lifetime_tokens", "lifetimeTokens"),
  );
  const peakDailyTokens = nonNegativeSafeInteger(
    firstAcross(statSources, "peak_daily_tokens", "peakDailyTokens"),
  );
  const currentStreakDays = finiteNonNegative(
    first(stats, "current_streak", "current_streak_days", "currentStreakDays"),
  );
  const longestStreakDays = finiteNonNegative(
    first(stats, "longest_streak", "longest_streak_days", "longestStreakDays"),
  );
  const totalThreads = finiteNonNegative(first(stats, "total_threads", "totalThreads"));
  const longestRunningTurnSeconds = finiteNonNegative(
    first(stats, "longest_running_turn_sec", "longestRunningTurnSeconds"),
  );
  const fastModeUsagePercent = boundedPercent(
    first(stats, "fast_mode_usage_percentage", "fastModeUsagePercent"),
  );
  const totalSkillsUsed = finiteNonNegative(first(stats, "total_skills_used", "totalSkillsUsed"));
  const uniqueSkillsUsed = finiteNonNegative(
    first(stats, "unique_skills_used", "uniqueSkillsUsed"),
  );
  const reasoningEffort = boundedText(
    first(stats, "most_used_reasoning_effort", "reasoningEffort"),
  );
  const reasoningEffortPercent = boundedPercent(
    first(stats, "most_used_reasoning_effort_percentage", "reasoningEffortPercent"),
  );
  const statsAsOf = timestamp(firstAcross([metadata, stats, root], "stats_as_of", "statsAsOf"));
  const generatedAt = timestamp(firstAcross([metadata, root], "generated_at", "generatedAt"));
  const topInvocations = normalizeTopInvocations(first(stats, "top_invocations", "topInvocations"));
  const dailyUsageBuckets = normalizeDailyUsageBuckets(
    firstAcross(statSources, "daily_usage_buckets", "dailyUsageBuckets"),
  );
  return compact({
    ...(username === undefined ? {} : { username }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(lifetimeTokens === undefined ? {} : { lifetimeTokens }),
    ...(peakDailyTokens === undefined ? {} : { peakDailyTokens }),
    ...(currentStreakDays === undefined ? {} : { currentStreakDays }),
    ...(longestStreakDays === undefined ? {} : { longestStreakDays }),
    ...(totalThreads === undefined ? {} : { totalThreads }),
    ...(longestRunningTurnSeconds === undefined ? {} : { longestRunningTurnSeconds }),
    ...(fastModeUsagePercent === undefined ? {} : { fastModeUsagePercent }),
    ...(totalSkillsUsed === undefined ? {} : { totalSkillsUsed }),
    ...(uniqueSkillsUsed === undefined ? {} : { uniqueSkillsUsed }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    ...(reasoningEffortPercent === undefined ? {} : { reasoningEffortPercent }),
    ...(statsAsOf === undefined ? {} : { statsAsOf }),
    ...(generatedAt === undefined ? {} : { generatedAt }),
    ...(dailyUsageBuckets === undefined ? {} : { dailyUsageBuckets }),
    ...(topInvocations === undefined ? {} : { topInvocations }),
  });
}

function requestHeaders(accessToken: string, providerAccountId: string): Headers {
  if (accessToken.trim().length === 0) throw new TypeError("Access token is required");
  if (providerAccountId.trim().length === 0 || providerAccountId.length > MAX_TEXT_LENGTH) {
    throw new TypeError("Provider account ID is invalid");
  }
  return new Headers({
    accept: "application/json",
    authorization: `Bearer ${accessToken}`,
    "cache-control": "no-cache, no-store",
    "chatgpt-account-id": providerAccountId,
    "oai-product-sku": "CODEX",
    "openai-beta": "codex-1",
    originator: "codex_cli_rs",
  });
}

function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new CodexAccountInsightsError("FAILED", "Account read cancelled"));
    if (signal.aborted) {
      abort();
      void operation.catch(() => undefined);
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (response.body === null) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await abortable(reader.read(), signal);
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        throw new CodexAccountInsightsError("INVALID_RESPONSE", "Account response is too large");
      }
      chunks.push(chunk.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const body = new TextDecoder().decode(bytes);
  try {
    return body.length === 0 ? undefined : JSON.parse(body);
  } catch {
    throw new CodexAccountInsightsError("INVALID_RESPONSE", "Account response is invalid JSON");
  }
}

async function requestJson(
  requestFetch: typeof fetch,
  url: string,
  headers: Headers,
  signal: AbortSignal,
): Promise<unknown> {
  let response: Response;
  try {
    signal.throwIfAborted();
    const pending = requestFetch(url, {
      method: "GET",
      headers,
      signal,
    });
    void pending.then(
      (lateResponse) => {
        if (signal.aborted) void lateResponse.body?.cancel().catch(() => undefined);
      },
      () => undefined,
    );
    response = await abortable(pending, signal);
  } catch {
    throw new CodexAccountInsightsError("FAILED", "Account insights request failed");
  }
  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch(() => undefined);
    throw new CodexAccountInsightsError("AUTH_REQUIRED", "Account insights require authentication");
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new CodexAccountInsightsError("FAILED", "Account insights request was rejected");
  }
  return readJson(response, signal);
}

/** Read non-secret account and profile metadata without creating a model response. */
export async function probeCodexAccountInsights(
  options: CodexAccountInsightsOptions,
): Promise<CodexAccountInsights> {
  const requestFetch = options.fetch ?? globalThis.fetch;
  const headers = requestHeaders(options.accessToken, options.providerAccountId);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new TypeError("Invalid insights timeout");
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted === true) controller.abort();
  else options.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  let accessResult: PromiseSettledResult<unknown>;
  let profileResult: PromiseSettledResult<unknown>;
  try {
    [accessResult, profileResult] = await Promise.allSettled([
      options.profileOnly === true
        ? Promise.resolve(undefined)
        : requestJson(requestFetch, ACCOUNT_CHECK_URL, headers, controller.signal),
      requestJson(requestFetch, PROFILE_URL, headers, controller.signal),
    ]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
  if (options.signal?.aborted === true) {
    throw new CodexAccountInsightsError("FAILED", "Account read cancelled");
  }
  const access =
    accessResult.status === "fulfilled"
      ? normalizeAccess(accessResult.value, options.providerAccountId)
      : undefined;
  const profile =
    profileResult.status === "fulfilled" ? normalizeProfile(profileResult.value) : undefined;
  if (access === undefined && profile === undefined) {
    const failures = [accessResult, profileResult].filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    for (const failure of failures) {
      const reason: unknown = failure.reason;
      if (reason instanceof CodexAccountInsightsError && reason.code === "AUTH_REQUIRED") {
        throw reason;
      }
    }
    throw new CodexAccountInsightsError("NO_DATA", "Account insights did not include known data");
  }
  return {
    ...(access === undefined ? {} : { access }),
    ...(profile === undefined ? {} : { profile }),
  };
}
