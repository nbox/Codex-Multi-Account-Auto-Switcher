import type { AccountId } from "./ids.js";

export const modelAccessStates = ["supported", "unsupported", "unknown"] as const;
export type ModelAccessState = (typeof modelAccessStates)[number];

export const modelCapabilitySources = ["live-catalog", "observed-rejection"] as const;
export type ModelCapabilitySource = (typeof modelCapabilitySources)[number];

/** Secret-free, expiring evidence about one account's access to one Codex model. */
export interface AccountModelCapability {
  readonly accountId: AccountId;
  readonly model: string;
  readonly state: Exclude<ModelAccessState, "unknown">;
  readonly source: ModelCapabilitySource;
  readonly observedAt: string;
  readonly expiresAt: string;
  readonly providerCode?: string;
}
