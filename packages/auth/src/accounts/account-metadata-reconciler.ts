import type {
  AccountId,
  AccountRepository,
  Clock,
  ManagedAccount,
  VersionedEntity,
} from "@codex-switcher/core";
import { AccountAlreadyExistsError } from "@codex-switcher/core";

import { extractOAuthIdentity, type OAuthIdentity } from "../identity/identity-extractor.js";

export interface AccountIdentityCredential {
  readonly accessToken: string;
  readonly idToken?: string;
  readonly accountId?: string;
  readonly workspaceId?: string;
}

export interface AccountIdentityCredentialPort {
  get(accountId: AccountId): Promise<AccountIdentityCredential | null>;
}

export interface AccountMetadataReconciliationSummary {
  readonly inspected: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly missingCredentials: number;
}

function nonempty(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized === undefined || normalized.length === 0 ? undefined : normalized;
}

/**
 * Applies provider-owned profile metadata only when the credential identity still
 * belongs to the same local account. Missing claims never erase known metadata.
 */
export function mergeAccountIdentityMetadata(
  account: ManagedAccount,
  identity: OAuthIdentity,
  expectedProviderAccountId?: string,
): ManagedAccount | null {
  if (
    identity.confidence === "unknown" ||
    identity.confidence === "low" ||
    identity.normalizedEmail === undefined ||
    identity.normalizedEmail !== account.normalizedEmail ||
    (expectedProviderAccountId !== undefined &&
      identity.providerAccountId !== undefined &&
      identity.providerAccountId !== expectedProviderAccountId)
  ) {
    return null;
  }

  const observedProviderAccountId = nonempty(
    identity.providerAccountId ?? expectedProviderAccountId,
  );
  if (
    account.providerAccountId !== undefined &&
    observedProviderAccountId !== undefined &&
    account.providerAccountId !== observedProviderAccountId
  ) {
    return null;
  }

  const displayName = nonempty(identity.displayName);
  const email = nonempty(identity.email);
  const plan = nonempty(identity.workspace?.plan ?? identity.plan);
  const authProvider = nonempty(identity.authProvider);
  const workspaceId = nonempty(identity.workspace?.id);
  const workspaceName = nonempty(identity.workspace?.name);
  const workspaceRole = nonempty(identity.workspace?.role);
  const base: ManagedAccount = { ...account };
  if (
    account.providerAccountId === undefined &&
    observedProviderAccountId !== undefined &&
    account.workspaceId !== undefined &&
    account.workspaceId !== observedProviderAccountId
  ) {
    // Legacy records sometimes hold a default organization's metadata while
    // their credential belongs to the personal context. Once the vault gives
    // us the selected provider account, the old workspace metadata is no
    // longer trustworthy and must not remain attached to that context.
    Reflect.deleteProperty(base, "workspaceId");
    Reflect.deleteProperty(base, "workspaceName");
    Reflect.deleteProperty(base, "workspaceRole");
    Reflect.deleteProperty(base, "plan");
  }
  const merged: ManagedAccount = {
    ...base,
    ...(authProvider === undefined ? {} : { authProvider }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(email === undefined ? {} : { email }),
    ...(plan === undefined ? {} : { plan }),
    ...(identity.emailVerified === undefined ? {} : { emailVerified: identity.emailVerified }),
    ...(identity.mfaRequired === undefined ? {} : { mfaRequired: identity.mfaRequired }),
    ...(identity.subscriptionStartedAt === undefined
      ? {}
      : { subscriptionStartedAt: identity.subscriptionStartedAt }),
    ...(identity.subscriptionActiveUntil === undefined
      ? {}
      : { subscriptionActiveUntil: identity.subscriptionActiveUntil }),
    ...(identity.subscriptionLastCheckedAt === undefined
      ? {}
      : { subscriptionLastCheckedAt: identity.subscriptionLastCheckedAt }),
    ...(observedProviderAccountId === undefined
      ? {}
      : { providerAccountId: observedProviderAccountId }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(workspaceName === undefined ? {} : { workspaceName }),
    ...(workspaceRole === undefined ? {} : { workspaceRole }),
  };

  return merged.authProvider === account.authProvider &&
    merged.displayName === account.displayName &&
    merged.email === account.email &&
    merged.emailVerified === account.emailVerified &&
    merged.mfaRequired === account.mfaRequired &&
    merged.plan === account.plan &&
    merged.subscriptionActiveUntil === account.subscriptionActiveUntil &&
    merged.subscriptionLastCheckedAt === account.subscriptionLastCheckedAt &&
    merged.subscriptionStartedAt === account.subscriptionStartedAt &&
    merged.providerAccountId === account.providerAccountId &&
    merged.workspaceId === account.workspaceId &&
    merged.workspaceName === account.workspaceName &&
    merged.workspaceRole === account.workspaceRole
    ? null
    : merged;
}

export class AccountMetadataReconciler {
  public constructor(
    private readonly options: {
      readonly repository: AccountRepository;
      readonly vault: AccountIdentityCredentialPort;
      readonly clock: Clock;
    },
  ) {}

  public async reconcileAll(): Promise<AccountMetadataReconciliationSummary> {
    const accounts = await this.options.repository.list();
    let updated = 0;
    let unchanged = 0;
    let missingCredentials = 0;
    for (const account of accounts) {
      const result = await this.reconcileAccount(account.entity.id);
      if (result === "updated") updated += 1;
      else if (result === "missing-credential") missingCredentials += 1;
      else unchanged += 1;
    }
    return {
      inspected: accounts.length,
      updated,
      unchanged,
      missingCredentials,
    };
  }

  public async reconcileAccount(
    accountId: AccountId,
    credentialOverride?: AccountIdentityCredential,
  ): Promise<"updated" | "unchanged" | "missing-credential"> {
    const current = await this.options.repository.findById(accountId);
    if (current === null) return "unchanged";
    const credential = credentialOverride ?? (await this.options.vault.get(accountId));
    if (credential === null) return "missing-credential";
    return this.#commit(current, credential);
  }

  async #commit(
    current: VersionedEntity<ManagedAccount>,
    credential: AccountIdentityCredential,
  ): Promise<"updated" | "unchanged"> {
    const identity = extractOAuthIdentity(credential.accessToken, credential.idToken);
    const merged = mergeAccountIdentityMetadata(current.entity, identity, credential.accountId);
    if (merged === null) return "unchanged";
    try {
      await this.options.repository.update(
        {
          ...merged,
          updatedAt: this.options.clock.now().toISOString(),
        },
        current.revision,
      );
    } catch (error) {
      // Two legacy rows can resolve to the same provider identity. Preserve
      // both records and their credentials for explicit user recovery instead
      // of failing the entire application startup migration.
      if (error instanceof AccountAlreadyExistsError) return "unchanged";
      throw error;
    }
    return "updated";
  }
}
