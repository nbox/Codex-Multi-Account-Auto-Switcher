import type { ProxyModel, ProxyModelsResponse } from "../server/loopback-proxy-server.js";
import type { AccountId } from "@codex-switcher/core";

const DEFAULT_OWNED_BY = "codex-switcher";
const DEFAULT_TRUNCATION_POLICY = Object.freeze({ mode: "tokens", limit: 114_688 });
const MAX_MODELS = 256;
const MAX_MODEL_ID_LENGTH = 256;
const MAX_STRING_LENGTH = 16_384;
const SENSITIVE_KEYS = new Set([
  "access_token",
  "api_key",
  "authorization",
  "credential",
  "password",
  "raw_headers",
  "refresh_token",
  "secret",
  "token",
]);

export interface ModelCatalogOptions {
  readonly ownedBy?: string;
  readonly maxModels?: number;
}

function safeString(value: unknown, maximum = MAX_STRING_LENGTH): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= maximum
    ? value
    : undefined;
}

function sanitize(value: unknown, key?: string): unknown {
  if (key !== undefined && SENSITIVE_KEYS.has(key.toLowerCase())) return undefined;
  if (typeof value === "string") return value.length <= MAX_STRING_LENGTH ? value : undefined;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_MODELS)
      .map((item) => sanitize(item))
      .filter((item) => item !== undefined);
  }
  if (typeof value === "object" && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [entryKey, entryValue] of Object.entries(value)) {
      const sanitized = sanitize(entryValue, entryKey);
      if (sanitized !== undefined) result[entryKey] = sanitized;
    }
    return result;
  }
  return undefined;
}

function compatibleTruncationPolicy(value: unknown): {
  readonly mode: "bytes" | "tokens";
  readonly limit: number;
} {
  if (typeof value !== "object" || value === null) return DEFAULT_TRUNCATION_POLICY;
  const record = value as Record<string, unknown>;
  const mode = record["mode"];
  const limit = record["limit"];
  return (mode === "bytes" || mode === "tokens") &&
    typeof limit === "number" &&
    Number.isSafeInteger(limit) &&
    limit > 0
    ? { mode, limit }
    : DEFAULT_TRUNCATION_POLICY;
}

function compatibleTools(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_MODELS)
    .map((item) => safeString(item, 256))
    .filter((item): item is string => item !== undefined);
}

function maxModels(value: number | undefined): number {
  if (value === undefined) return MAX_MODELS;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_MODELS) {
    throw new RangeError("Model catalog limit must be between 1 and 256");
  }
  return value;
}

/** Normalize an upstream catalog without inventing model IDs or leaking metadata secrets. */
export function normalizeModelCatalog(
  entries: readonly unknown[],
  options: ModelCatalogOptions = {},
): ProxyModelsResponse {
  const ownedBy = safeString(options.ownedBy, 256) ?? DEFAULT_OWNED_BY;
  const limit = maxModels(options.maxModels);
  const seen = new Set<string>();
  const data: ProxyModel[] = [];
  for (const entry of entries) {
    if (data.length >= limit) break;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const sanitized = sanitize(entry);
    if (typeof sanitized !== "object" || sanitized === null || Array.isArray(sanitized)) continue;
    const record = sanitized as Record<string, unknown>;
    const id =
      safeString(record["id"], MAX_MODEL_ID_LENGTH) ??
      safeString(record["slug"], MAX_MODEL_ID_LENGTH);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    data.push({
      ...record,
      id,
      object: "model",
      owned_by: safeString(record["owned_by"], 256) ?? ownedBy,
      truncation_policy: compatibleTruncationPolicy(record["truncation_policy"]),
      experimental_supported_tools: compatibleTools(record["experimental_supported_tools"]),
    });
  }
  return { object: "list", data };
}

export interface ModelCatalogProvider {
  list(input: {
    readonly clientVersion?: string;
    readonly oneRunAccountId?: AccountId;
  }): Promise<ProxyModelsResponse>;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_MODELS)
    .map((item) => safeString(item, 256))
    .filter((item): item is string => item !== undefined);
}

function reasoningLevels(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const effort = safeString(record["effort"], 64);
    if (effort === undefined) return [];
    return [
      {
        effort,
        description: safeString(record["description"], 1_024) ?? effort,
      },
    ];
  });
}

function codexModel(model: ProxyModel): Readonly<Record<string, unknown>> {
  const slug = safeString(model["slug"], MAX_MODEL_ID_LENGTH) ?? model.id;
  const displayName = safeString(model["display_name"], 256) ?? slug;
  const description = safeString(model["description"], 2_048) ?? displayName;
  return {
    ...model,
    slug,
    display_name: displayName,
    description,
    base_instructions: safeString(model["base_instructions"]) ?? "",
    default_reasoning_level: safeString(model["default_reasoning_level"], 64) ?? null,
    supported_reasoning_levels: reasoningLevels(model["supported_reasoning_levels"]),
    supported_in_api: booleanValue(model["supported_in_api"], true),
    priority:
      typeof model["priority"] === "number" && Number.isSafeInteger(model["priority"])
        ? model["priority"]
        : 0,
    minimal_client_version: safeString(model["minimal_client_version"], 128) ?? null,
    supports_reasoning_summaries: booleanValue(model["supports_reasoning_summaries"], false),
    support_verbosity: booleanValue(model["support_verbosity"], false),
    default_verbosity: safeString(model["default_verbosity"], 64) ?? null,
    supports_parallel_tool_calls: booleanValue(model["supports_parallel_tool_calls"], false),
    context_window: positiveInteger(model["context_window"], 114_688),
    input_modalities: stringArray(model["input_modalities"]),
    available_in_plans: stringArray(model["available_in_plans"]),
    prefer_websockets: booleanValue(model["prefer_websockets"], false),
    visibility: safeString(model["visibility"], 64) ?? "list",
    truncation_policy: compatibleTruncationPolicy(model["truncation_policy"]),
    experimental_supported_tools: compatibleTools(model["experimental_supported_tools"]),
  };
}

export function createModelCatalogProvider(
  source: (input: { readonly clientVersion?: string }) => Promise<readonly unknown[]>,
  options: ModelCatalogOptions = {},
): ModelCatalogProvider {
  return {
    async list(input) {
      const catalog = normalizeModelCatalog(await source(input), options);
      return input.clientVersion === undefined
        ? catalog
        : { ...catalog, models: catalog.data.map(codexModel) };
    },
  };
}
