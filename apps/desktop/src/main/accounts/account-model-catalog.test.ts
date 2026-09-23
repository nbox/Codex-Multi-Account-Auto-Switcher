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

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000772");
const NOW = new Date("2026-09-08T00:00:00.000Z");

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

  it("keeps a fresh observed rejection authoritative over a cached live catalog", async () => {
    const state = dependencies();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ models: [{ id: "gpt-6-astra" }] }), { status: 200 }),
      );
    const catalog = new DesktopAccountModelCatalog({
      ...state,
      clock: { now: () => NOW },
      localCachePath: "/path/that/does/not/exist",
      fetchImpl,
    });

    await expect(catalog.access(ACCOUNT, "gpt-6-astra")).resolves.toBe("supported");
    await catalog.recordUnsupported(ACCOUNT, "gpt-6-astra", "model_not_available");
    await expect(catalog.access(ACCOUNT, "gpt-6-astra")).resolves.toBe("unsupported");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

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
