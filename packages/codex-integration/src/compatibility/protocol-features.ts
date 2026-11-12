export const PROTOCOL_FEATURE_PROFILE_VERSION = "1";

export type ProtocolCompatibilityMode = "standard" | "compatibility";

export interface ProtocolFeatureFlags {
  readonly quotaProbes: boolean;
  readonly webSocketResponses: boolean;
}

export const DEFAULT_PROTOCOL_FEATURE_FLAGS: ProtocolFeatureFlags = Object.freeze({
  quotaProbes: true,
  webSocketResponses: false,
});

export const COMPATIBILITY_PROTOCOL_FEATURE_FLAGS: ProtocolFeatureFlags = Object.freeze({
  quotaProbes: false,
  webSocketResponses: false,
});

const FEATURE_KEYS = new Set<keyof ProtocolFeatureFlags>(["quotaProbes", "webSocketResponses"]);

/** Build a strict feature profile so unknown compatibility switches fail closed. */
export function createProtocolFeatureFlags(
  overrides: Readonly<Partial<ProtocolFeatureFlags>> = {},
): ProtocolFeatureFlags {
  for (const [key, value] of Object.entries(overrides)) {
    if (!FEATURE_KEYS.has(key as keyof ProtocolFeatureFlags) || typeof value !== "boolean") {
      throw new TypeError(`Unknown or invalid protocol feature: ${key}`);
    }
  }
  return Object.freeze({
    ...DEFAULT_PROTOCOL_FEATURE_FLAGS,
    ...overrides,
  });
}

export function isProtocolCompatibilityMode(value: unknown): value is ProtocolCompatibilityMode {
  return value === "standard" || value === "compatibility";
}

export function protocolFeaturesForMode(mode: ProtocolCompatibilityMode): ProtocolFeatureFlags {
  if (!isProtocolCompatibilityMode(mode)) {
    throw new TypeError(`Unknown protocol compatibility mode: ${String(mode)}`);
  }
  return mode === "compatibility"
    ? COMPATIBILITY_PROTOCOL_FEATURE_FLAGS
    : DEFAULT_PROTOCOL_FEATURE_FLAGS;
}
