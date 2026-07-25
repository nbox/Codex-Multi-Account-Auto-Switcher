import type { AccountId } from "./ids.js";

export const accountAvailabilityStates = [
  "unknown",
  "ready",
  "refreshing",
  "cooldown",
  "quota-exhausted",
  "reauth-required",
  "disabled",
  "error",
] as const;

export type AccountAvailability = (typeof accountAvailabilityStates)[number];

export interface ManagedAccount {
  readonly id: AccountId;
  readonly email: string;
  readonly normalizedEmail: string;
  readonly displayName?: string;
  readonly plan?: string;
  readonly workspaceId?: string;
  readonly workspaceName?: string;
  readonly status: AccountAvailability;
  readonly enabled: boolean;
  readonly manuallyPinned: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastAuthenticatedAt?: string;
  readonly lastSuccessfulRequestAt?: string;
}

export function normalizeAccountEmail(email: string): string {
  return email.trim().toLocaleLowerCase("en-US");
}
