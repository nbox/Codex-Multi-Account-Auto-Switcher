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

export const accountIssueCodes = [
  "credential-missing",
  "refresh-rejected",
  "authentication-rejected",
  "entitlement-required",
  "network-unavailable",
  "service-unavailable",
  "response-invalid",
  "request-timeout",
] as const;

export type AccountIssueCode = (typeof accountIssueCodes)[number];

export const accountIssueSources = [
  "credential-refresh",
  "quota-refresh",
  "account-check",
] as const;

export type AccountIssueSource = (typeof accountIssueSources)[number];

/** Identifies how a credential entered the local account vault. */
export const accountCredentialSources = ["codex-auth-file", "sub2api-oauth"] as const;

export type AccountCredentialSource = (typeof accountCredentialSources)[number];

export const accountRoutingPriorities = [1, 2, 3, 4, 5] as const;

export type AccountRoutingPriority = (typeof accountRoutingPriorities)[number];

export const DEFAULT_ACCOUNT_ROUTING_PRIORITY: AccountRoutingPriority = 3;

export interface AccountIssue {
  readonly code: AccountIssueCode;
  readonly source: AccountIssueSource;
  readonly observedAt: string;
  readonly httpStatus?: number;
  readonly providerCode?: string;
}

export interface ManagedAccount {
  readonly id: AccountId;
  readonly email: string;
  readonly normalizedEmail: string;
  readonly displayName?: string;
  readonly plan?: string;
  readonly authProvider?: string;
  readonly credentialSource?: AccountCredentialSource;
  readonly emailVerified?: boolean;
  readonly mfaRequired?: boolean;
  readonly subscriptionStartedAt?: string;
  readonly subscriptionActiveUntil?: string;
  readonly subscriptionLastCheckedAt?: string;
  /** Stable provider-side identity of the selected subscription/workspace context. */
  readonly providerAccountId?: string;
  readonly workspaceId?: string;
  readonly workspaceName?: string;
  readonly workspaceRole?: string;
  readonly status: AccountAvailability;
  readonly issue?: AccountIssue;
  readonly enabled: boolean;
  readonly manuallyPinned: boolean;
  readonly routingPriority: AccountRoutingPriority;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastAuthenticatedAt?: string;
  readonly lastSuccessfulRequestAt?: string;
}

export function withAccountAvailability(
  account: ManagedAccount,
  status: AccountAvailability,
  issue?: AccountIssue,
): ManagedAccount {
  const updated = { ...account, status };
  if (issue !== undefined) return { ...updated, issue };
  Reflect.deleteProperty(updated, "issue");
  return updated;
}

export function normalizeAccountEmail(email: string): string {
  return email.trim().toLocaleLowerCase("en-US");
}
