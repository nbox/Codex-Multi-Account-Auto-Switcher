import { readFile } from "node:fs/promises";

import {
  accountId,
  type AccountModelCapability,
  type AccountModelCapabilityRepository,
  type AccountRepository,
  type ManagedAccount,
} from "@codex-switcher/core";
import type { AccountCredentialPort } from "@codex-switcher/router";
import { describe, expect, it, vi } from "vitest";

import { DesktopAccountModelCatalog } from "./account-model-catalog.js";

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn().mockRejectedValue(new Error("cache unavailable")),
}));

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000772");
const NOW = new Date("2026-09-08T00:00:00.000Z");

// Non-secret client metadata observed in the Codex CLI 0.159.2 catalog.
// Keep this fixture independent of the production emergency entry.
const SOL_61_MODEL = {
  slug: "gpt-6.1-sol",
  display_name: "GPT-6.1-Sol",
  default_reasoning_level: "low",
  supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", "ultra"].map((effort) => ({
    effort,
    description: effort,
  })),
  context_window: 272_000,
  max_context_window: 872_000,
  effective_context_window_percent: 95,
  shell_type: "unified_exec",
  tool_mode: "code_mode_only",
  multi_agent_version: "v2",
  multi_agent_reasoning_effort: "xhigh",
  use_responses_lite: true,
  comp_hash: "3000",
  supports_reasoning_effort_updates: true,
  node_repl_auto_review_required: true,
  node_repl_disabled: false,
  experimental_supported_tools: ["send_user_message_async", "clock"],
  truncation_policy: { mode: "tokens", limit: 10_000 },
  service_tiers: [{ id: "priority", name: "Fast", description: "2x speed, increased usage" }],
  additional_speed_tiers: ["fast"],
  include_skills_usage_instructions: false,
  include_plugin_usage_instructions: false,
  include_apps_usage_instructions: false,
  input_modalities: ["text", "image"],
} as const;

function account(): ManagedAccount {
  return {
    id: ACCOUNT,
    email: "catalog@example.com",
    normalizedEmail: "catalog@example.com",
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

function dependencies() {
  const saved = new Map<string, AccountModelCapability>();
  const capabilities: AccountModelCapabilityRepository = {
    find: (_accountId, model) => Promise.resolve(saved.get(model) ?? null),
    listForAccount: () => Promise.resolve([...saved.values()]),
    replaceLiveCatalog: (input) => {
      for (const model of input.models) {
        saved.set(model, {
          accountId: input.accountId,
          model,
          state: "supported",
          source: "live-catalog",
          observedAt: input.observedAt,
          expiresAt: input.expiresAt,
        });
      }
      return Promise.resolve();
    },
    recordRejection: (value) => {
      saved.set(value.model, value);
      return Promise.resolve();
    },
  };
  const accounts: AccountRepository = {
    list: () => Promise.resolve([{ entity: account(), revision: 0 }]),
    findById: () => Promise.resolve(null),
    findByNormalizedEmail: () => Promise.resolve(null),
    create: () => Promise.reject(new Error("not used")),
    update: () => Promise.reject(new Error("not used")),
    remove: () => Promise.reject(new Error("not used")),
  };
  const credentials: AccountCredentialPort = {
    get: () => Promise.resolve({ accessToken: "live-secret", providerAccountId: "workspace-a" }),
  };
  return { accounts, capabilities, credentials, saved };
}

describe("desktop account-aware model catalog", () => {
  it("stops without waiting for a hostile catalog fetch and never persists its late result", async () => {
    const state = dependencies();
    const persist = vi.spyOn(state.capabilities, "replaceLiveCatalog");
    const find = vi.spyOn(state.capabilities, "find");
    let release!: () => void;
    const fetchImpl = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          release = () =>
            resolve(new Response(JSON.stringify({ models: [SOL_61_MODEL] }), { status: 200 }));
        }),
    );
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/cache-unavailable",
      fetchImpl,
    });
    const pending = catalog.access(ACCOUNT, "gpt-6.1-sol");
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    await catalog.close();
    const readsBeforeRelease = find.mock.calls.length;
    release();
    await expect(pending).resolves.toBe("unknown");
    expect(find).toHaveBeenCalledTimes(readsBeforeRelease);
    expect(persist).not.toHaveBeenCalled();
  });

  it("drains an admitted local capability write without reopening catalog admission", async () => {
    const state = dependencies();
    let release!: () => void;
    const persist = vi.spyOn(state.capabilities, "replaceLiveCatalog").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/cache-unavailable",
      fetchImpl: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ models: [SOL_61_MODEL] }), { status: 200 }),
        ),
    });
    const pending = catalog.access(ACCOUNT, "gpt-6.1-sol");
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    let stopped = false;
    const stop = catalog.close().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    await expect(catalog.list({})).rejects.toThrow("Model catalog is stopped");
    release();
    await stop;
    await pending;
    expect(stopped).toBe(true);
    expect(persist).toHaveBeenCalledOnce();
  });

  it("preserves GPT-6.1 Sol client metadata from the live catalog", async () => {
    const state = dependencies();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ models: [SOL_61_MODEL] }), { status: 200 }));
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/catalog-cache.json",
      fetchImpl,
    });

    const listed = await catalog.list({ clientVersion: "0.159.2" });
    expect(listed.models).toEqual([expect.objectContaining(SOL_61_MODEL)]);
    expect(listed.data[0]?.id).toBe("gpt-6.1-sol");
    await expect(catalog.access(ACCOUNT, "gpt-6.1-sol")).resolves.toBe("supported");
    expect(readFile).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledOnce();
    const requestUrl = fetchImpl.mock.calls[0]?.[0];
    expect(requestUrl instanceof URL ? requestUrl.searchParams.get("client_version") : null).toBe(
      "0.159.2",
    );
  });

  it("shows cached GPT-6.1 Sol without treating another account's cache as access evidence", async () => {
    const state = dependencies();
    vi.mocked(readFile).mockResolvedValueOnce(
      JSON.stringify({ client_version: "0.159.2", models: [SOL_61_MODEL] }),
    );
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/catalog-cache.json",
      fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline")),
    });

    expect((await catalog.list({ clientVersion: "0.159.2" })).models).toEqual([
      expect.objectContaining(SOL_61_MODEL),
    ]);
    expect(readFile).toHaveBeenCalledWith("/catalog-cache.json", "utf8");
    await expect(catalog.access(ACCOUNT, "gpt-6.1-sol")).resolves.toBe("unknown");
    expect(state.saved.size).toBe(0);
  });

  it("shows GPT-6.1 Sol in the emergency catalog without granting account access", async () => {
    const state = dependencies();
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/unavailable-cache.json",
      fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline")),
    });

    const listed = await catalog.list({ clientVersion: "0.159.2" });
    expect(listed.models?.find((model) => model["slug"] === "gpt-6.1-sol")).toMatchObject({
      ...SOL_61_MODEL,
      supported_reasoning_levels: SOL_61_MODEL.supported_reasoning_levels.map(({ effort }) => ({
        effort,
      })),
      available_in_plans: [],
      prefer_websockets: true,
      minimal_client_version: "0.159.1",
    });
    await expect(catalog.access(ACCOUNT, "gpt-6.1-sol")).resolves.toBe("unknown");
    expect(state.saved.size).toBe(0);
  });

  it("loads the live account catalog, normalizes slug-only entries and records capability", async () => {
    const state = dependencies();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          models: [
            {
              slug: "gpt-6-astra",
              display_name: "GPT-6 Astra",
              context_window: 272000,
              max_context_window: 872000,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/path/that/does/not/exist",
      fetchImpl,
    });

    await expect(catalog.list({ clientVersion: "0.153.4" })).resolves.toMatchObject({
      data: [{ id: "gpt-6-astra" }],
      models: [{ slug: "gpt-6-astra", context_window: 272000 }],
    });
    await expect(catalog.access(ACCOUNT, "gpt-6-astra")).resolves.toBe("supported");
    await expect(catalog.access(ACCOUNT, "gpt-5.4")).resolves.toBe("unsupported");
    expect(fetchImpl).toHaveBeenCalledOnce();
    const request = fetchImpl.mock.calls[0];
    const requestInput = request?.[0];
    const requestUrl =
      typeof requestInput === "string"
        ? requestInput
        : requestInput instanceof URL
          ? requestInput.href
          : requestInput?.url;
    expect(requestUrl).toContain("client_version=0.153.4");
    expect((request?.[1]?.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer live-secret",
    );
  });

  it("uses fresh persisted evidence when the live endpoint is unavailable", async () => {
    const state = dependencies();
    state.saved.set("gpt-6-astra", {
      accountId: ACCOUNT,
      model: "gpt-6-astra",
      state: "supported",
      source: "live-catalog",
      observedAt: NOW.toISOString(),
      expiresAt: "2026-09-08T00:05:00.000Z",
    });
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/path/that/does/not/exist",
      fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline")),
    });

    await expect(catalog.access(ACCOUNT, "gpt-6-astra")).resolves.toBe("supported");
  });

  it.each(["gpt-6-astra", "gpt-6.1-sol"])(
    "keeps a fresh observed %s rejection authoritative over a cached live catalog",
    async (model) => {
      const state = dependencies();
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ models: [{ id: model }] }), { status: 200 }),
        );
      const catalog = new DesktopAccountModelCatalog({
        ...state,
        clock: { now: () => NOW },
        localCachePath: "/path/that/does/not/exist",
        fetchImpl,
      });

      await expect(catalog.access(ACCOUNT, model)).resolves.toBe("supported");
      await catalog.recordUnsupported(ACCOUNT, model, "model_not_available");
      await expect(catalog.access(ACCOUNT, model)).resolves.toBe("unsupported");
      expect(fetchImpl).toHaveBeenCalledOnce();
    },
  );

  it("does not fetch a text catalog for image-only compatibility checks", async () => {
    const state = dependencies();
    state.saved.set("gpt-image-1", {
      accountId: ACCOUNT,
      model: "gpt-image-1",
      state: "unsupported",
      source: "observed-rejection",
      observedAt: NOW.toISOString(),
      expiresAt: "2026-09-08T00:05:00.000Z",
    });
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("must not fetch"));
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/path/that/does/not/exist",
      fetchImpl,
    });

    await expect(catalog.observedAccess(ACCOUNT, "gpt-image-1")).resolves.toBe("unsupported");
    await expect(catalog.observedAccess(ACCOUNT, "gpt-image-2")).resolves.toBe("unknown");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
