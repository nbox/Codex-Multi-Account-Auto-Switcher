import {
  accountId,
  createAsyncMutex,
  DEFAULT_ACCOUNT_ROUTING_PRIORITY,
  normalizeAccountEmail,
  withAccountAvailability,
  type AccountId,
  type AccountRepository,
  type AccountCredentialSource,
  type AsyncMutex,
  type Clock,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";
import { randomUUID } from "node:crypto";

import { extractOAuthIdentity, type OAuthIdentity } from "../identity/identity-extractor.js";
import type { OAuthTokenCredential } from "../oauth/token-exchange.js";
import { withCredentialMutationLock } from "./credential-mutation-lock.js";
import type { OAuthCredentialVaultPort, OAuthStoredCredential } from "./credential-vault-port.js";

export type { OAuthCredentialVaultPort, OAuthStoredCredential } from "./credential-vault-port.js";

export type AccountEnrollmentErrorCode =
  | "ACTIVE_NATIVE_ACCOUNT"
  | "NATIVE_STATUS_UNAVAILABLE"
  | "CREDENTIAL_REPLACEMENT_REQUIRED"
  | "DUPLICATE_IDENTITY_AMBIGUOUS"
  | "IDENTITY_CONFLICT"
  | "IDENTITY_INSUFFICIENT"
  | "ROLLBACK_REQUIRED"
  | "TARGET_ACCOUNT_NOT_FOUND";

export class AccountEnrollmentError extends Error {
  public constructor(
    public readonly code: AccountEnrollmentErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AccountEnrollmentError";
  }
}

export interface EnrollOAuthAccountInput {
  readonly credential: OAuthTokenCredential;
  readonly identity: OAuthIdentity;
  readonly targetAccountId?: AccountId;
}

export interface ImportOAuthCredential {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly idToken?: string;
  readonly expiresAt: string;
  readonly accountId?: string;
  readonly workspaceId?: string;
}

export interface ImportOAuthAccountInput {
  readonly credential: ImportOAuthCredential;
  readonly identity: OAuthIdentity;
  readonly targetAccountId?: AccountId;
  readonly credentialSource?: AccountCredentialSource;
  /** Allows a user-confirmed replacement of an existing refresh-token chain. */
  readonly allowCredentialReplacement?: boolean;
  /** Holds an external ownership guard through the complete existing-account commit or rollback. */
  readonly withExistingCredentialMutation?: <T>(
    accountId: AccountId,
    mutation: () => Promise<T>,
  ) => Promise<T>;
}

export interface AccountEnrollmentResult {
  readonly account: VersionedEntity<ManagedAccount>;
  readonly kind: "created" | "updated";
}

export interface AccountEnrollmentServiceOptions {
  readonly accountIdFactory?: () => string;
  readonly clock: Clock;
  readonly mutex?: AsyncMutex;
  readonly repository: AccountRepository;
  readonly vault: OAuthCredentialVaultPort;
}

interface PreparedEnrollmentInput {
  readonly identity: OAuthIdentity;
  readonly targetAccountId?: AccountId;
  readonly credentialSource?: AccountCredentialSource;
  readonly allowCredentialReplacement?: boolean;
  readonly withExistingCredentialMutation?: <T>(
    accountId: AccountId,
    mutation: () => Promise<T>,
  ) => Promise<T>;
  readonly storedCredential: (
    previous: OAuthStoredCredential | null,
    now: string,
  ) => OAuthStoredCredential;
}

function identityScope(identity: OAuthIdentity): string | undefined {
  return identity.providerAccountId ?? identity.workspace?.id;
}

function hasSufficientIdentity(identity: OAuthIdentity): boolean {
  return (
    identity.email !== undefined &&
    identity.normalizedEmail !== undefined &&
    identity.confidence !== "unknown" &&
    identity.confidence !== "low"
  );
}

export class AccountEnrollmentService {
  readonly #accountIdFactory: () => string;
  readonly #clock: Clock;
  readonly #mutex: AsyncMutex;
  readonly #repository: AccountRepository;
  readonly #vault: OAuthCredentialVaultPort;
  #disposed = false;

  public constructor(options: AccountEnrollmentServiceOptions) {
    this.#accountIdFactory = options.accountIdFactory ?? randomUUID;
    this.#clock = options.clock;
    this.#mutex = options.mutex ?? createAsyncMutex();
    this.#repository = options.repository;
    this.#vault = options.vault;
  }

  public enroll(
    input: EnrollOAuthAccountInput,
    signal?: AbortSignal,
  ): Promise<AccountEnrollmentResult> {
    if (this.#disposed) return Promise.reject(new Error("Account enrollment service is disposed"));
    return this.#mutex.runExclusive(
      () =>
        this.#enrollLocked({
          identity: input.identity,
          ...(input.targetAccountId === undefined
            ? {}
            : { targetAccountId: input.targetAccountId }),
          storedCredential: (previous, now) => this.#oauthStoredCredential(input, previous, now),
        }),
      signal,
    );
  }

  /**
   * Enrolls a complete credential already issued to another trusted local
   * OpenAI client. This deliberately accepts an absolute expiry rather than
   * pretending that a token-exchange response was received.
   */
  public importCredential(
    input: ImportOAuthAccountInput,
    signal?: AbortSignal,
  ): Promise<AccountEnrollmentResult> {
    if (this.#disposed) return Promise.reject(new Error("Account enrollment service is disposed"));
    return this.#mutex.runExclusive(
      () =>
        this.#enrollLocked({
          identity: input.identity,
          ...(input.targetAccountId === undefined
            ? {}
            : { targetAccountId: input.targetAccountId }),
          ...(input.credentialSource === undefined
            ? {}
            : { credentialSource: input.credentialSource }),
          allowCredentialReplacement: input.allowCredentialReplacement === true,
          ...(input.withExistingCredentialMutation === undefined
            ? {}
            : { withExistingCredentialMutation: input.withExistingCredentialMutation }),
          storedCredential: (previous) => this.#importedStoredCredential(input, previous),
        }),
      signal,
    );
  }

  public async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#mutex.close();
    await this.#mutex.waitForIdle();
  }

  async #enrollLocked(input: PreparedEnrollmentInput): Promise<AccountEnrollmentResult> {
    if (!hasSufficientIdentity(input.identity)) {
      throw new AccountEnrollmentError(
        "IDENTITY_INSUFFICIENT",
        "OAuth identity is insufficient for account enrollment",
      );
    }
    const normalizedEmail = normalizeAccountEmail(input.identity.email ?? "");
    if (normalizedEmail !== input.identity.normalizedEmail) {
      throw new AccountEnrollmentError(
        "IDENTITY_CONFLICT",
        "OAuth identity fields are inconsistent",
      );
    }
    if (identityScope(input.identity) === undefined) {
      throw new AccountEnrollmentError(
        "IDENTITY_INSUFFICIENT",
        "OAuth identity does not contain a workspace or provider account scope",
      );
    }

    const byEmail = (await this.#repository.list()).filter(
      ({ entity }) => entity.normalizedEmail === normalizedEmail,
    );
    if (input.targetAccountId !== undefined) {
      const target = await this.#repository.findById(input.targetAccountId);
      if (target === null) {
        throw new AccountEnrollmentError(
          "TARGET_ACCOUNT_NOT_FOUND",
          "Target account was not found",
        );
      }
      if (!(await this.#existingMatchesIdentity(target.entity, input.identity))) {
        throw new AccountEnrollmentError(
          "IDENTITY_CONFLICT",
          "OAuth identity scope does not match the target local account",
        );
      }
      const otherMatches = await Promise.all(
        byEmail
          .filter(({ entity }) => entity.id !== target.entity.id)
          .map(({ entity }) => this.#existingMatchesIdentity(entity, input.identity)),
      );
      if (otherMatches.includes(true)) {
        throw new AccountEnrollmentError(
          "IDENTITY_CONFLICT",
          "OAuth identity belongs to another local account",
        );
      }
      return this.#updateExisting(target, input);
    }

    const matching: typeof byEmail = [];
    for (const candidate of byEmail) {
      if (await this.#existingMatchesIdentity(candidate.entity, input.identity)) {
        matching.push(candidate);
      }
    }
    if (matching.length > 1) {
      throw new AccountEnrollmentError(
        "DUPLICATE_IDENTITY_AMBIGUOUS",
        "More than one local account has the same OAuth identity scope",
      );
    }
    if (matching[0] !== undefined) {
      return this.#updateExisting(matching[0], input);
    }
    return this.#createNew(input);
  }

  async #existingMatchesIdentity(
    account: ManagedAccount,
    identity: OAuthIdentity,
  ): Promise<boolean> {
    const scope = identityScope(identity);
    if (account.providerAccountId !== undefined) return account.providerAccountId === scope;
    if (identity.providerAccountId === undefined) return account.workspaceId === scope;
    // A legacy workspace_id may have been picked from the organization list
    // rather than the selected account. Confirm it against the persisted
    // credential before replacing that account's refresh-token chain.
    const stored = await this.#vault.get(account.id);
    if (stored === null) return false;
    const storedAccountId =
      stored.accountId ??
      extractOAuthIdentity(stored.accessToken, stored.idToken).providerAccountId;
    return storedAccountId === identity.providerAccountId;
  }

  async #createNew(input: PreparedEnrollmentInput): Promise<AccountEnrollmentResult> {
    const now = this.#now();
    const id = accountId(this.#accountIdFactory());
    const account = this.#accountFromIdentity(id, input.identity, now, input.credentialSource);
    const storedCredential = input.storedCredential(null, now);
    await this.#vault.put(id, storedCredential);
    try {
      return { account: await this.#repository.create(account), kind: "created" };
    } catch (error) {
      try {
        await this.#vault.remove(id);
      } catch {
        throw new AccountEnrollmentError(
          "ROLLBACK_REQUIRED",
          "Account creation failed and credential rollback did not complete",
        );
      }
      throw error;
    }
  }

  async #updateExisting(
    existing: VersionedEntity<ManagedAccount>,
    input: PreparedEnrollmentInput,
  ): Promise<AccountEnrollmentResult> {
    const mutate = () =>
      withCredentialMutationLock(this.#vault, existing.entity.id, () =>
        this.#updateExistingUnderCredentialLock(existing, input),
      );
    return input.withExistingCredentialMutation === undefined
      ? mutate()
      : input.withExistingCredentialMutation(existing.entity.id, mutate);
  }

  async #updateExistingUnderCredentialLock(
    existing: VersionedEntity<ManagedAccount>,
    input: PreparedEnrollmentInput,
  ): Promise<AccountEnrollmentResult> {
    const now = this.#now();
    const previousCredential = await this.#vault.get(existing.entity.id);
    const storedCredential = input.storedCredential(previousCredential, now);
    if (
      previousCredential !== null &&
      input.allowCredentialReplacement === false &&
      storedCredential.refreshToken !== previousCredential.refreshToken
    ) {
      throw new AccountEnrollmentError(
        "CREDENTIAL_REPLACEMENT_REQUIRED",
        "The imported credential would replace an existing refresh-token chain",
      );
    }
    const plan = input.identity.workspace?.plan ?? input.identity.plan;
    const base: ManagedAccount = {
      ...withAccountAvailability(existing.entity, existing.entity.enabled ? "unknown" : "disabled"),
    };
    if (
      existing.entity.providerAccountId === undefined &&
      input.identity.providerAccountId !== undefined &&
      existing.entity.workspaceId !== undefined &&
      existing.entity.workspaceId !== input.identity.providerAccountId
    ) {
      // A legacy row may carry an unrelated default organization's label.
      // Keep the credential's selected account, not that stale workspace.
      Reflect.deleteProperty(base, "workspaceId");
      Reflect.deleteProperty(base, "workspaceName");
      Reflect.deleteProperty(base, "workspaceRole");
      Reflect.deleteProperty(base, "plan");
    }
    const account: ManagedAccount = {
      ...base,
      ...(input.identity.displayName === undefined
        ? {}
        : { displayName: input.identity.displayName }),
      ...(input.identity.authProvider === undefined
        ? {}
        : { authProvider: input.identity.authProvider }),
      ...(input.credentialSource === undefined ? {} : { credentialSource: input.credentialSource }),
      email: input.identity.email ?? existing.entity.email,
      ...(input.identity.emailVerified === undefined
        ? {}
        : { emailVerified: input.identity.emailVerified }),
      ...(input.identity.mfaRequired === undefined
        ? {}
        : { mfaRequired: input.identity.mfaRequired }),
      normalizedEmail: input.identity.normalizedEmail ?? existing.entity.normalizedEmail,
      ...(input.identity.workspace?.name === undefined
        ? {}
        : { workspaceName: input.identity.workspace.name }),
      ...(plan === undefined ? {} : { plan }),
      ...(input.identity.providerAccountId === undefined
        ? {}
        : { providerAccountId: input.identity.providerAccountId }),
      ...(input.identity.workspace?.id === undefined
        ? {}
        : { workspaceId: input.identity.workspace.id }),
      ...(input.identity.workspace?.role === undefined
        ? {}
        : { workspaceRole: input.identity.workspace.role }),
      ...(input.identity.subscriptionStartedAt === undefined
        ? {}
        : { subscriptionStartedAt: input.identity.subscriptionStartedAt }),
      ...(input.identity.subscriptionActiveUntil === undefined
        ? {}
        : { subscriptionActiveUntil: input.identity.subscriptionActiveUntil }),
      ...(input.identity.subscriptionLastCheckedAt === undefined
        ? {}
        : { subscriptionLastCheckedAt: input.identity.subscriptionLastCheckedAt }),
      lastAuthenticatedAt: now,
      updatedAt: now,
    };
    await this.#vault.put(existing.entity.id, storedCredential);
    try {
      return {
        account: await this.#repository.update(account, existing.revision),
        kind: "updated",
      };
    } catch (error) {
      try {
        if (previousCredential === null) await this.#vault.remove(existing.entity.id);
        else await this.#vault.put(existing.entity.id, previousCredential);
      } catch {
        throw new AccountEnrollmentError(
          "ROLLBACK_REQUIRED",
          "Account update failed and credential rollback did not complete",
        );
      }
      throw error;
    }
  }

  #accountFromIdentity(
    id: AccountId,
    identity: OAuthIdentity,
    now: string,
    credentialSource?: AccountCredentialSource,
  ): ManagedAccount {
    const plan = identity.workspace?.plan ?? identity.plan;
    return {
      id,
      ...(identity.displayName === undefined ? {} : { displayName: identity.displayName }),
      ...(identity.authProvider === undefined ? {} : { authProvider: identity.authProvider }),
      ...(credentialSource === undefined ? {} : { credentialSource }),
      email: identity.email ?? "",
      ...(identity.emailVerified === undefined ? {} : { emailVerified: identity.emailVerified }),
      ...(identity.mfaRequired === undefined ? {} : { mfaRequired: identity.mfaRequired }),
      normalizedEmail: identity.normalizedEmail ?? "",
      ...(plan === undefined ? {} : { plan }),
      ...(identity.providerAccountId === undefined
        ? {}
        : { providerAccountId: identity.providerAccountId }),
      ...(identity.workspace?.id === undefined ? {} : { workspaceId: identity.workspace.id }),
      ...(identity.workspace?.name === undefined ? {} : { workspaceName: identity.workspace.name }),
      ...(identity.workspace?.role === undefined ? {} : { workspaceRole: identity.workspace.role }),
      ...(identity.subscriptionStartedAt === undefined
        ? {}
        : { subscriptionStartedAt: identity.subscriptionStartedAt }),
      ...(identity.subscriptionActiveUntil === undefined
        ? {}
        : { subscriptionActiveUntil: identity.subscriptionActiveUntil }),
      ...(identity.subscriptionLastCheckedAt === undefined
        ? {}
        : { subscriptionLastCheckedAt: identity.subscriptionLastCheckedAt }),
      status: "unknown",
      enabled: true,
      manuallyPinned: false,
      routingPriority: DEFAULT_ACCOUNT_ROUTING_PRIORITY,
      createdAt: now,
      updatedAt: now,
      lastAuthenticatedAt: now,
    };
  }

  #oauthStoredCredential(
    input: EnrollOAuthAccountInput,
    previous: OAuthStoredCredential | null,
    now: string,
  ): OAuthStoredCredential {
    const expiresAt = new Date(
      Date.parse(now) + input.credential.expiresInSeconds * 1_000,
    ).toISOString();
    return {
      accessToken: input.credential.accessToken,
      refreshToken: input.credential.refreshToken,
      ...(input.credential.idToken === undefined ? {} : { idToken: input.credential.idToken }),
      expiresAt,
      ...(input.identity.providerAccountId === undefined
        ? {}
        : { accountId: input.identity.providerAccountId }),
      ...(input.identity.workspace?.id === undefined
        ? {}
        : { workspaceId: input.identity.workspace.id }),
      tokenVersion: (previous?.tokenVersion ?? 0) + 1,
    };
  }

  #importedStoredCredential(
    input: ImportOAuthAccountInput,
    previous: OAuthStoredCredential | null,
  ): OAuthStoredCredential {
    const imported: OAuthStoredCredential = {
      accessToken: input.credential.accessToken,
      refreshToken: input.credential.refreshToken,
      ...(input.credential.idToken === undefined
        ? previous?.idToken === undefined
          ? {}
          : { idToken: previous.idToken }
        : { idToken: input.credential.idToken }),
      expiresAt: input.credential.expiresAt,
      ...(input.credential.accountId === undefined
        ? previous?.accountId === undefined
          ? {}
          : { accountId: previous.accountId }
        : { accountId: input.credential.accountId }),
      ...(input.credential.workspaceId === undefined
        ? previous?.workspaceId === undefined
          ? {}
          : { workspaceId: previous.workspaceId }
        : { workspaceId: input.credential.workspaceId }),
      tokenVersion: (previous?.tokenVersion ?? 0) + 1,
    };
    if (
      previous !== null &&
      imported.accessToken === previous.accessToken &&
      imported.refreshToken === previous.refreshToken &&
      imported.idToken === previous.idToken &&
      imported.expiresAt === previous.expiresAt &&
      imported.accountId === previous.accountId &&
      imported.workspaceId === previous.workspaceId
    ) {
      return previous;
    }
    return imported;
  }

  #now(): string {
    return this.#clock.now().toISOString();
  }
}
