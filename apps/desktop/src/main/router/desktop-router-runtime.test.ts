import { describe, expect, it } from "vitest";

import { LOCAL_MODELS } from "./desktop-router-runtime.js";

describe("desktop router model catalog", () => {
  it("contains the current visible Codex models with complete WebSocket metadata", () => {
    expect(LOCAL_MODELS.map((model) => model.id)).toEqual([
      "gpt-6-astra",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-5.5",
    ]);
    for (const model of LOCAL_MODELS) {
      expect(model).toMatchObject({
        slug: model.id,
        prefer_websockets: true,
        visibility: "list",
        input_modalities: ["text", "image"],
        truncation_policy: { mode: "tokens", limit: 10_000 },
        experimental_supported_tools: [],
      });
      expect(model.supported_reasoning_levels.length).toBeGreaterThan(0);
      expect(model.available_in_plans).toEqual([]);
    }
    expect(LOCAL_MODELS[0]).toMatchObject({
      id: "gpt-6-astra",
      context_window: 272_000,
      max_context_window: 872_000,
      tool_mode: "code_mode_only",
      multi_agent_version: "v2",
      use_responses_lite: true,
      additional_speed_tiers: ["fast"],
    });
    expect(LOCAL_MODELS[0].supported_reasoning_levels.at(-1)?.effort).toBe("max");
  });
});
