import { describe, expect, it } from "vitest";

import {
  COMPATIBILITY_PROTOCOL_FEATURE_FLAGS,
  createProtocolFeatureFlags,
  DEFAULT_PROTOCOL_FEATURE_FLAGS,
  isProtocolCompatibilityMode,
  PROTOCOL_FEATURE_PROFILE_VERSION,
  protocolFeaturesForMode,
} from "./protocol-features.js";

describe("protocol feature flags", () => {
  it("uses an immutable, versioned standard profile", () => {
    expect(PROTOCOL_FEATURE_PROFILE_VERSION).toBe("1");
    expect(createProtocolFeatureFlags()).toEqual({
      quotaProbes: true,
      webSocketResponses: false,
    });
    expect(Object.isFrozen(DEFAULT_PROTOCOL_FEATURE_FLAGS)).toBe(true);
    expect(Object.isFrozen(createProtocolFeatureFlags())).toBe(true);
  });

  it("allows each fragile boundary to be disabled independently", () => {
    expect(createProtocolFeatureFlags({ quotaProbes: false })).toEqual({
      quotaProbes: false,
      webSocketResponses: false,
    });
    expect(createProtocolFeatureFlags({ webSocketResponses: false })).toEqual({
      quotaProbes: true,
      webSocketResponses: false,
    });
  });

  it("rejects unknown keys and non-boolean runtime values", () => {
    expect(() =>
      createProtocolFeatureFlags({
        futureProtocol: true,
      } as unknown as Parameters<typeof createProtocolFeatureFlags>[0]),
    ).toThrow(TypeError);
    expect(() =>
      createProtocolFeatureFlags({ quotaProbes: "yes" } as unknown as {
        quotaProbes: boolean;
      }),
    ).toThrow(TypeError);
  });

  it("maps the bounded compatibility modes to immutable profiles", () => {
    expect(protocolFeaturesForMode("standard")).toBe(DEFAULT_PROTOCOL_FEATURE_FLAGS);
    expect(protocolFeaturesForMode("compatibility")).toBe(COMPATIBILITY_PROTOCOL_FEATURE_FLAGS);
    expect(protocolFeaturesForMode("compatibility")).toEqual({
      quotaProbes: false,
      webSocketResponses: false,
    });
    expect(isProtocolCompatibilityMode("standard")).toBe(true);
    expect(isProtocolCompatibilityMode("compatibility")).toBe(true);
    expect(isProtocolCompatibilityMode("future")).toBe(false);
    expect(() => protocolFeaturesForMode("future" as unknown as "standard")).toThrow(TypeError);
  });
});
