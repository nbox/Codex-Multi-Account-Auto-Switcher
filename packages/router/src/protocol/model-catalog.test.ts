import { describe, expect, it, vi } from "vitest";

import { createModelCatalogProvider, normalizeModelCatalog } from "./model-catalog.js";

describe("model catalog", () => {
  it("normalizes bounded unique entries and supplies Codex-compatible defaults", () => {
    const result = normalizeModelCatalog([
      {
        id: "model-a",
        display_name: "Model A",
        metadata: { capability: "reasoning", access_token: "must-not-cross" },
        experimental_supported_tools: ["computer", 42, "web"],
        truncation_policy: { mode: "tokens", limit: 100_000 },
      },
      { id: "model-a", display_name: "duplicate" },
      { id: "model-b", owned_by: "provider" },
      { id: 42 },
      null,
    ]);

    expect(result).toEqual({
      object: "list",
      data: [
        {
          id: "model-a",
          object: "model",
          owned_by: "codex-switcher",
          display_name: "Model A",
          metadata: { capability: "reasoning" },
          experimental_supported_tools: ["computer", "web"],
          truncation_policy: { mode: "tokens", limit: 100_000 },
        },
        {
          id: "model-b",
          object: "model",
          owned_by: "provider",
          truncation_policy: { mode: "tokens", limit: 114_688 },
          experimental_supported_tools: [],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("must-not-cross");
  });

  it("fails closed for malformed compatibility metadata and bounds the catalog", () => {
    const result = normalizeModelCatalog(
      [
        { id: "a", truncation_policy: null, experimental_supported_tools: "bad" },
        { id: "b", truncation_policy: { mode: "words", limit: 1 } },
        { id: "c", truncation_policy: { mode: "bytes", limit: 1.5 } },
      ],
      { maxModels: 2, ownedBy: "local" },
    );
    expect(result.data).toHaveLength(2);
    expect(result.data[0]).toMatchObject({
      id: "a",
      owned_by: "local",
      truncation_policy: { mode: "tokens", limit: 114_688 },
      experimental_supported_tools: [],
    });
    expect(result.data[1]?.["truncation_policy"]).toEqual({ mode: "tokens", limit: 114_688 });
    expect(() => normalizeModelCatalog([], { maxModels: 257 })).toThrow();
  });

  it("passes client version to the injected source", async () => {
    const source = vi.fn().mockResolvedValue([
      {
        id: "model-a",
        display_name: "Model A",
        prefer_websockets: true,
        use_responses_lite: true,
      },
    ]);
    const provider = createModelCatalogProvider(source, { ownedBy: "test" });
    await expect(provider.list({ clientVersion: "0.145.0" })).resolves.toMatchObject({
      data: [{ id: "model-a", owned_by: "test" }],
      models: [
        {
          slug: "model-a",
          display_name: "Model A",
          prefer_websockets: true,
          use_responses_lite: true,
          truncation_policy: { mode: "tokens", limit: 114_688 },
        },
      ],
    });
    expect(source).toHaveBeenCalledWith({ clientVersion: "0.145.0" });
  });

  it("keeps the generic model endpoint in OpenAI list shape", async () => {
    const provider = createModelCatalogProvider(() => Promise.resolve([{ id: "model-a" }]));

    await expect(provider.list({})).resolves.toEqual({
      object: "list",
      data: [
        {
          id: "model-a",
          object: "model",
          owned_by: "codex-switcher",
          truncation_policy: { mode: "tokens", limit: 114_688 },
          experimental_supported_tools: [],
        },
      ],
    });
  });
});
