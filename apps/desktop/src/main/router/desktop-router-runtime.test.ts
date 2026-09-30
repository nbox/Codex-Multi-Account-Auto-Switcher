import { describe, expect, it } from "vitest";

import { EMERGENCY_CODEX_MODELS } from "../accounts/account-model-catalog.js";
import { LOCAL_MODELS } from "./desktop-router-runtime.js";

describe("desktop router model catalog", () => {
  it("contains the current visible Codex models with complete WebSocket metadata", () => {
    expect(LOCAL_MODELS.map((model) => model.id)).toEqual([
      "gpt-6-astra",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-5.5",
      "gpt-6.1-sol",
    ]);
    for (const model of LOCAL_MODELS) {
      expect(model).toMatchObject({
        slug: model.id,
        prefer_websockets: true,
        visibility: "list",
        input_modalities: ["text", "image"],
        truncation_policy: { mode: "tokens", limit: 10_000 },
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

  it("shares the GPT-6.1 Sol emergency entry without changing legacy fallback metadata", () => {
    const sol = LOCAL_MODELS.find((model) => model.id === "gpt-6.1-sol");
    expect(sol).toBeDefined();
    expect(sol).toBe(EMERGENCY_CODEX_MODELS.find((model) => model.id === "gpt-6.1-sol"));
    expect(sol).toMatchObject({
      minimal_client_version: "0.159.1",
      default_reasoning_level: "low",
      context_window: 272_000,
      max_context_window: 872_000,
      shell_type: "unified_exec",
      tool_mode: "code_mode_only",
      multi_agent_version: "v2",
      use_responses_lite: true,
      experimental_supported_tools: ["send_user_message_async", "clock"],
      available_in_plans: [],
    });
    expect(sol?.supported_reasoning_levels.map(({ effort }) => effort)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
    ]);
    for (const legacy of LOCAL_MODELS.filter((model) => model.id !== "gpt-6.1-sol")) {
      expect(legacy.experimental_supported_tools).toEqual([]);
    }
  });
});
