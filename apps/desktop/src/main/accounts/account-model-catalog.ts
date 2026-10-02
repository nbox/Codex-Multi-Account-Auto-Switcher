import { readFile } from "node:fs/promises";

import type {
  AccountId,
  AccountModelCapabilityRepository,
  AccountRepository,
  Clock,
  ModelAccessState,
} from "@codex-switcher/core";
import {
  createModelCatalogProvider,
  type AccountCredentialPort,
  type ModelCatalogProvider,
  type ProxyModelsResponse,
} from "@codex-switcher/router";

import { GPT_61_SOL_CODEX_MODEL } from "../router/codex-emergency-models.js";

const LIVE_MODELS_URL = "https://chatgpt.com/backend-api/codex/models";
const LIVE_TTL_MS = 5 * 60_000;
const CAPABILITY_EVIDENCE_TTL_MS = 24 * 60 * 60_000;
const REJECTION_TTL_MS = 15 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_CACHE_BYTES = 2 * 1024 * 1024;

export const EMERGENCY_CODEX_MODELS = [
  {
    id: "gpt-6-astra",
    slug: "gpt-6-astra",
    display_name: "GPT-6 Astra",
    description: "OpenAI flagship model for complex coding work.",
    context_window: 272_000,
    max_context_window: 872_000,
    supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max"].map((effort) => ({
      effort,
      description: effort,
    })),
    default_reasoning_level: "low",
    visibility: "list",
  },
  ...["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"].map((id) => ({
    id,
    slug: id,
    display_name: id,
    description: id,
    context_window: 272_000,
    visibility: "list",
  })),
  GPT_61_SOL_CODEX_MODEL,
] as const;

interface CachedAccountCatalog {
  readonly expiresAtMs: number;
  readonly entries: readonly unknown[];
  readonly modelIds: ReadonlySet<string>;
}

export interface AccountModelAccessPort {
  access(accountId: AccountId, model: string, signal?: AbortSignal): Promise<ModelAccessState>;
  observedAccess?(accountId: AccountId, model: string): Promise<ModelAccessState>;
  recordUnsupported(accountId: AccountId, model: string, providerCode?: string): Promise<void>;
}

export interface AccountAwareModelCatalog extends ModelCatalogProvider, AccountModelAccessPort {}

function modelId(entry: unknown): string | null {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  const value = record["id"] ?? record["slug"];
  return typeof value === "string" && value.length > 0 && value.length <= 256 ? value : null;
}

function catalogEntries(payload: unknown): readonly unknown[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return [];
  const record = payload as Record<string, unknown>;
  if (Array.isArray(record["models"])) return record["models"];
  return Array.isArray(record["data"]) ? record["data"] : [];
}

function mergeCatalogs(catalogs: readonly (readonly unknown[])[]): readonly unknown[] {
  const merged = new Map<string, unknown>();
  for (const entries of catalogs) {
    for (const entry of entries) {
      const id = modelId(entry);
      if (id !== null && !merged.has(id)) merged.set(id, entry);
    }
  }
  return [...merged.values()];
}

export class DesktopAccountModelCatalog implements AccountAwareModelCatalog {
  readonly #cache = new Map<AccountId, CachedAccountCatalog>();
  readonly #inFlight = new Map<AccountId, Promise<CachedAccountCatalog>>();
  readonly #shutdown = new AbortController();
  readonly #capabilityWrites = new Set<Promise<void>>();

  public async close(): Promise<void> {
    this.#shutdown.abort();
    await Promise.allSettled(this.#capabilityWrites);
  }

  #writeCapability(operation: () => Promise<void>): Promise<void> {
    const pending = operation();
    this.#capabilityWrites.add(pending);
    void pending.finally(() => this.#capabilityWrites.delete(pending)).catch(() => undefined);
    return pending;
  }

  #assertOpen(signal?: AbortSignal): void {
    if (this.#shutdown.signal.aborted || signal?.aborted === true) {
      throw new Error("Model catalog is stopped");
    }
  }

  public constructor(
    private readonly options: {
      readonly accounts: AccountRepository;
      readonly capabilities: AccountModelCapabilityRepository;
      readonly credentials: AccountCredentialPort;
      readonly clock: Clock;
      readonly localCachePath: string;
      readonly emergencyModels?: readonly unknown[];
      readonly fetchImpl?: typeof fetch;
      readonly liveEndpoint?: string;
    },
  ) {}

  public async list(input: {
    readonly clientVersion?: string;
    readonly oneRunAccountId?: AccountId;
  }): Promise<ProxyModelsResponse> {
    this.#assertOpen();
    const records = await this.options.accounts.list();
    this.#assertOpen();
    const selected = records.filter(
      ({ entity }) =>
        entity.enabled &&
        (input.oneRunAccountId === undefined || entity.id === input.oneRunAccountId),
    );
    const live = await Promise.all(
      selected.map(({ entity }) =>
        this.#accountCatalog(entity.id, input.clientVersion).catch(() => null),
      ),
    );
    this.#assertOpen();
    let entries = mergeCatalogs(live.flatMap((value) => (value === null ? [] : [value.entries])));
    if (entries.length === 0) entries = await this.#localFallback();
    if (entries.length === 0) entries = this.options.emergencyModels ?? EMERGENCY_CODEX_MODELS;
    return createModelCatalogProvider(() => Promise.resolve(entries)).list(input);
  }

  public async access(
    accountId: AccountId,
    model: string,
    signal?: AbortSignal,
  ): Promise<ModelAccessState> {
    const cancelled = () => this.#shutdown.signal.aborted || signal?.aborted === true;
    if (cancelled()) return "unknown";
    const persistedBeforeRefresh = await this.options.capabilities.find(accountId, model);
    if (cancelled()) return "unknown";
    if (
      persistedBeforeRefresh?.source === "observed-rejection" &&
      Date.parse(persistedBeforeRefresh.expiresAt) > this.options.clock.now().getTime()
    ) {
      return "unsupported";
    }
    try {
      const catalog = await this.#accountCatalog(accountId, undefined, signal);
      return catalog.modelIds.has(model) ? "supported" : "unsupported";
    } catch {
      if (cancelled()) return "unknown";
      const persisted = await this.options.capabilities.find(accountId, model);
      if (
        persisted === null ||
        Date.parse(persisted.expiresAt) <= this.options.clock.now().getTime()
      ) {
        return "unknown";
      }
      return persisted.state;
    }
  }

  public async observedAccess(accountId: AccountId, model: string): Promise<ModelAccessState> {
    if (this.#shutdown.signal.aborted) return "unknown";
    const persisted = await this.options.capabilities.find(accountId, model);
    if (
      persisted?.source === "observed-rejection" &&
      Date.parse(persisted.expiresAt) > this.options.clock.now().getTime()
    ) {
      return "unsupported";
    }
    return "unknown";
  }

  public async recordUnsupported(
    accountId: AccountId,
    model: string,
    providerCode?: string,
  ): Promise<void> {
    this.#assertOpen();
    const observedAt = this.options.clock.now();
    await this.#writeCapability(() =>
      this.options.capabilities.recordRejection({
        accountId,
        model,
        state: "unsupported",
        source: "observed-rejection",
        observedAt: observedAt.toISOString(),
        expiresAt: new Date(observedAt.getTime() + REJECTION_TTL_MS).toISOString(),
        ...(providerCode === undefined ? {} : { providerCode }),
      }),
    );
    this.#cache.delete(accountId);
  }

  async #accountCatalog(
    accountId: AccountId,
    clientVersion?: string,
    signal?: AbortSignal,
  ): Promise<CachedAccountCatalog> {
    this.#assertOpen(signal);
    const nowMs = this.options.clock.now().getTime();
    const cached = this.#cache.get(accountId);
    if (cached !== undefined && cached.expiresAtMs > nowMs) return cached;
    const pending = this.#inFlight.get(accountId);
    if (pending !== undefined) return pending;
    const refresh = this.#fetchAccountCatalog(accountId, clientVersion, signal).finally(() => {
      this.#inFlight.delete(accountId);
    });
    this.#inFlight.set(accountId, refresh);
    return refresh;
  }

  async #fetchAccountCatalog(
    accountId: AccountId,
    clientVersion?: string,
    signal?: AbortSignal,
  ): Promise<CachedAccountCatalog> {
    this.#assertOpen(signal);
    const lifetimeSignal =
      signal === undefined
        ? this.#shutdown.signal
        : AbortSignal.any([signal, this.#shutdown.signal]);
    const credential = await this.options.credentials.get(accountId, {
      signal: lifetimeSignal,
      trigger: "request",
    });
    this.#assertOpen(lifetimeSignal);
    if (credential === null) throw new Error("Model catalog credential is unavailable");
    const url = new URL(this.options.liveEndpoint ?? LIVE_MODELS_URL);
    if (clientVersion !== undefined && clientVersion.length <= 128) {
      url.searchParams.set("client_version", clientVersion);
    }
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const requestSignal = AbortSignal.any([lifetimeSignal, timeout]);
    const response = await (this.options.fetchImpl ?? globalThis.fetch)(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${credential.accessToken}`,
        "chatgpt-account-id": credential.providerAccountId,
        originator: "codex_cli_rs",
      },
      redirect: "error",
      signal: requestSignal,
    });
    this.#assertOpen(lifetimeSignal);
    if (!response.ok) throw new Error(`Model catalog returned HTTP ${String(response.status)}`);
    const text = await response.text();
    this.#assertOpen(lifetimeSignal);
    if (Buffer.byteLength(text, "utf8") > MAX_CACHE_BYTES) {
      throw new Error("Model catalog exceeded the response limit");
    }
    const entries = catalogEntries(JSON.parse(text) as unknown);
    if (entries.length === 0) throw new Error("Model catalog is empty");
    const modelIds = new Set(entries.flatMap((entry) => modelId(entry) ?? []));
    const observedAt = this.options.clock.now();
    const expiresAtMs = observedAt.getTime() + LIVE_TTL_MS;
    await this.#writeCapability(() =>
      this.options.capabilities.replaceLiveCatalog({
        accountId,
        models: [...modelIds],
        observedAt: observedAt.toISOString(),
        // Keep the last verified capability usable through short catalog outages.
        // A live refresh still runs every five minutes, while an actual provider
        // rejection invalidates this evidence immediately.
        expiresAt: new Date(observedAt.getTime() + CAPABILITY_EVIDENCE_TTL_MS).toISOString(),
      }),
    );
    const cached = { entries, modelIds, expiresAtMs };
    this.#cache.set(accountId, cached);
    return cached;
  }

  async #localFallback(): Promise<readonly unknown[]> {
    try {
      const text = await readFile(this.options.localCachePath, "utf8");
      if (Buffer.byteLength(text, "utf8") > MAX_CACHE_BYTES) return [];
      return catalogEntries(JSON.parse(text) as unknown);
    } catch {
      return [];
    }
  }
}
