import { AccountEnrollmentError, withCredentialMutationLock } from "@codex-switcher/auth";
import type {
  AccountAuthorizationError,
  AccountAuthorizationService,
  AccountEnrollmentService,
  OAuthCredentialVaultPort,
  OAuthFlowId,
  QuotaRefreshOutcome,
  QuotaRefreshTrigger,
  RefreshCoordinator,
} from "@codex-switcher/auth";
import {
  accountId,
  assessQuotaSnapshot,
  planQuotaCapacity,
  withAccountAvailability,
  selectNextQuotaResetCredit,
  type AccountId,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
  type QuotaSnapshotRepository,
  type VersionedEntity,
} from "@codex-switcher/core";
import {
  IPC_API_VERSION,
  type AccountInsightsResponse,
  type AccountDto,
  type AccountRoutingPriority,
  type AccountMutationResponse,
  type AuthorizeAccountResponse,
  type AuthorizationStatusResponse,
  type CancelAuthorizationResponse,
  type CopyAuthorizationUrlResponse,
  type CopyAccountEmailResponse,
  type ConsumeQuotaResetResponse,
  type ListAccountsResponse,
  type RemoveAccountResponse,
  type QuotaSummaryDto,
  type RefreshQuotaResponse,
  type RefreshAllQuotasResponse,
  type TestAccountResponse,
  type StartAuthorizationResponse,
  type ImportCredentialFileResponse,
  type RotateAccountTokensResponse,
} from "@codex-switcher/shared-ipc";
import { randomUUID } from "node:crypto";

import type { AccountActions } from "./ipc-accounts-service.js";
import type { AccountInsightsCoordinatorPort } from "./account-insights-coordinator.js";
import {
  parseCredentialImportFile,
  type CredentialImportCandidate,
} from "./credential-file-import.js";

export interface DesktopAccountActionsOptions {
  readonly repository: AccountRepository;
  readonly quotaSnapshots: QuotaSnapshotRepository;
  readonly vault: OAuthCredentialVaultPort;
  readonly authorization: AccountAuthorizationService;
  readonly enrollment?: Pick<AccountEnrollmentService, "importCredential">;
  readonly refresh: Pick<RefreshCoordinator, "refresh">;
  readonly quotaRefresh: QuotaRefreshPort;
  readonly quotaReset?: QuotaResetPort;
  readonly accountInsights?: AccountInsightsCoordinatorPort;
  readonly copyText?: (value: string) => void;
  readonly clock: Clock;
  readonly selectCredentialFile?: () => Promise<string | null>;
  readonly confirmCredentialReplacement?: (conflictCount: number) => Promise<boolean>;
  readonly bulkQuotaRefreshDelayMs?: number;
  readonly bulkQuotaRefreshSleep?: (delayMs: number) => Promise<void>;
  readonly withInactiveNativeCredentialMutation?: <T>(
    accountId: AccountId,
    mutation: () => Promise<T>,
  ) => Promise<T>;
  readonly onCredentialAuthorized?: (accountId: AccountId) => Promise<void>;
  readonly onAuthorizationSessionError?: (
    error: unknown,
    code: PendingAuthorizationSessionErrorCode,
  ) => void;
}

export interface QuotaRefreshPort {
  refresh(
    accountId: AccountId,
    signal?: AbortSignal,
    trigger?: QuotaRefreshTrigger,
  ): Promise<QuotaRefreshOutcome>;
  cancel(accountId: AccountId): boolean;
}

export interface QuotaResetPort {
  consume(input: {
    readonly providerAccountId: string;
    readonly accessToken: string;
    readonly idempotencyKey: string;
    readonly creditId?: string;
  }): Promise<"reset" | "already-redeemed" | "nothing-to-reset" | "no-credit">;
}

interface PendingAuthorizationSession {
  readonly flowId: string;
  state: "pending" | "completed" | "failed" | "cancelled";
  authorizationUrl: string;
  response?: AuthorizeAccountResponse;
  errorCode?: PendingAuthorizationSessionErrorCode;
}

type PendingAuthorizationSessionErrorCode =
  | "AUTHORIZATION_CANCELLED"
  | "AUTHORIZATION_FAILED"
  | "AUTHORIZATION_SERVICE_DISPOSED"
  | "AUTHORIZATION_NATIVE_SYNC_FAILED";

class AccountActionError extends Error {
  public constructor(
    public readonly code: "ACCOUNT_ACTIVE_IN_NATIVE_MODE" | "NATIVE_STATUS_UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "AccountActionError";
  }
}

const DEFAULT_BULK_QUOTA_REFRESH_DELAY_MS = 300;
const MAX_BULK_QUOTA_REFRESH_DELAY_MS = 5_000;

function bulkRefreshDelay(value: number | undefined): number {
  const selected = value ?? DEFAULT_BULK_QUOTA_REFRESH_DELAY_MS;
  if (
    !Number.isSafeInteger(selected) ||
    selected < 0 ||
    selected > MAX_BULK_QUOTA_REFRESH_DELAY_MS
  ) {
    throw new RangeError("Bulk quota refresh delay must be between 0 and 5000 milliseconds");
  }
  return selected;
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function toQuotaSummary(
  snapshot: Awaited<ReturnType<QuotaSnapshotRepository["latestForAccount"]>>,
  now: Date,
): QuotaSummaryDto | undefined {
  if (snapshot === null) return undefined;
  const plan = planQuotaCapacity(snapshot);
  const assessment = assessQuotaSnapshot(snapshot, now);
  return {
    capturedAt: snapshot.capturedAt,
    staleAfter: snapshot.staleAfter,
    assessment: assessment.state,
    availability: plan.availability,
    windows: plan.windows.map((window) => ({
      kind: window.kind,
      limitId: window.limitId,
      limitName: window.limitName,
      state: window.state,
      usedPercent: window.usedPercent,
      remainingPercent: window.remainingPercent,
      absolute:
        window.absolute === null
          ? null
          : {
              remaining: window.absolute.remaining,
              ...(window.absolute.capacity === undefined
                ? {}
                : { capacity: window.absolute.capacity }),
              unit: window.absolute.unit,
            },
      resetsAt: window.resetsAt,
      durationSeconds: window.durationSeconds,
      observedAt: snapshot.windows[window.index]?.observedAt ?? snapshot.capturedAt,
      source: window.source,
      confidence: window.confidence,
    })),
    resetCredits:
      snapshot.resetCredits === undefined
        ? null
        : {
            availableCount: snapshot.resetCredits.availableCount,
            nextExpiresAt:
              snapshot.resetCredits.credits
                ?.filter((credit) => credit.status === "available")
                .map((credit) => credit.expiresAt)
                .filter((value): value is string => value !== undefined)
                .sort()[0] ?? null,
            ...(snapshot.resetCredits.credits === undefined
              ? {}
              : {
                  availableExpirations: snapshot.resetCredits.credits
                    .filter((credit) => credit.status === "available")
                    .map((credit) => credit.expiresAt ?? null)
                    .sort((left, right) =>
                      left === null ? 1 : right === null ? -1 : left.localeCompare(right),
                    )
                    .slice(0, snapshot.resetCredits.availableCount),
                }),
          },
  };
}

function toDto(account: ManagedAccount, quota?: QuotaSummaryDto): AccountDto {
  return {
    id: account.id,
    email: account.email,
    ...(account.displayName === undefined ? {} : { displayName: account.displayName }),
    ...(account.plan === undefined ? {} : { plan: account.plan }),
    ...(account.authProvider === undefined ? {} : { authProvider: account.authProvider }),
    ...(account.credentialSource === undefined
      ? {}
      : { credentialSource: account.credentialSource }),
    ...(account.emailVerified === undefined ? {} : { emailVerified: account.emailVerified }),
    ...(account.mfaRequired === undefined ? {} : { mfaRequired: account.mfaRequired }),
    ...(account.subscriptionStartedAt === undefined
      ? {}
      : { subscriptionStartedAt: account.subscriptionStartedAt }),
    ...(account.subscriptionActiveUntil === undefined
      ? {}
      : { subscriptionActiveUntil: account.subscriptionActiveUntil }),
    ...(account.subscriptionLastCheckedAt === undefined
      ? {}
      : { subscriptionLastCheckedAt: account.subscriptionLastCheckedAt }),
    ...(account.workspaceId === undefined ? {} : { workspaceId: account.workspaceId }),
    ...(account.workspaceName === undefined ? {} : { workspaceName: account.workspaceName }),
    ...(account.workspaceRole === undefined ? {} : { workspaceRole: account.workspaceRole }),
    status: account.status,
    ...(account.issue === undefined ? {} : { issue: account.issue }),
    enabled: account.enabled,
    routingPriority: account.routingPriority,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    ...(account.lastAuthenticatedAt === undefined
      ? {}
      : { lastAuthenticatedAt: account.lastAuthenticatedAt }),
    ...(account.lastSuccessfulRequestAt === undefined
      ? {}
      : { lastSuccessfulRequestAt: account.lastSuccessfulRequestAt }),
    ...(quota === undefined ? {} : { quota }),
  };
}

export class DesktopAccountActions implements AccountActions {
  readonly #repository: AccountRepository;
  readonly #quotaSnapshots: QuotaSnapshotRepository;
  readonly #vault: OAuthCredentialVaultPort;
  readonly #authorization: AccountAuthorizationService;
  readonly #enrollment: Pick<AccountEnrollmentService, "importCredential"> | undefined;
  readonly #refresh: Pick<RefreshCoordinator, "refresh">;
  readonly #quotaRefresh: QuotaRefreshPort;
  readonly #quotaReset: QuotaResetPort;
  readonly #accountInsights: AccountInsightsCoordinatorPort;
  readonly #copyText: (value: string) => void;
  readonly #clock: Clock;
  readonly #selectCredentialFile: (() => Promise<string | null>) | undefined;
  readonly #confirmCredentialReplacement: ((conflictCount: number) => Promise<boolean>) | undefined;
  readonly #bulkQuotaRefreshDelayMs: number;
  readonly #bulkQuotaRefreshSleep: (delayMs: number) => Promise<void>;
  readonly #withInactiveNativeCredentialMutation: <T>(
    accountId: AccountId,
    mutation: () => Promise<T>,
  ) => Promise<T>;
  readonly #onCredentialAuthorized: (accountId: AccountId) => Promise<void>;
  readonly #onAuthorizationSessionError: (
    error: unknown,
    code: PendingAuthorizationSessionErrorCode,
  ) => void;
  readonly #authorizationSessions = new Map<string, PendingAuthorizationSession>();
  #bulkQuotaRefresh: Promise<RefreshAllQuotasResponse> | undefined;

  public constructor(options: DesktopAccountActionsOptions) {
    this.#repository = options.repository;
    this.#quotaSnapshots = options.quotaSnapshots;
    this.#vault = options.vault;
    this.#authorization = options.authorization;
    this.#enrollment = options.enrollment;
    this.#refresh = options.refresh;
    this.#quotaRefresh = options.quotaRefresh;
    this.#quotaReset =
      options.quotaReset ??
      ({
        consume: () => Promise.reject(new Error("Quota reset is unavailable")),
      } satisfies QuotaResetPort);
    this.#accountInsights =
      options.accountInsights ??
      ({
        get: () => Promise.reject(new Error("Account insights are unavailable")),
        invalidate: () => undefined,
      } satisfies AccountInsightsCoordinatorPort);
    this.#copyText =
      options.copyText ??
      (() => {
        throw new Error("Clipboard is unavailable");
      });
    this.#clock = options.clock;
    this.#bulkQuotaRefreshDelayMs = bulkRefreshDelay(options.bulkQuotaRefreshDelayMs);
    this.#bulkQuotaRefreshSleep = options.bulkQuotaRefreshSleep ?? sleep;
    this.#withInactiveNativeCredentialMutation =
      options.withInactiveNativeCredentialMutation ??
      (() =>
        Promise.reject(
          new AccountEnrollmentError(
            "NATIVE_STATUS_UNAVAILABLE",
            "Native Codex credential ownership guard is unavailable",
          ),
        ));
    this.#onCredentialAuthorized = options.onCredentialAuthorized ?? (() => Promise.resolve());
    this.#onAuthorizationSessionError = options.onAuthorizationSessionError ?? (() => undefined);
    this.#selectCredentialFile = options.selectCredentialFile;
    this.#confirmCredentialReplacement = options.confirmCredentialReplacement;
  }

  public async list(): Promise<ListAccountsResponse> {
    const accounts = await this.#repository.list();
    const result = await Promise.all(
      accounts.map(async (item) =>
        toDto(
          item.entity,
          toQuotaSummary(
            await this.#quotaSnapshots.latestForAccount(item.entity.id),
            this.#clock.now(),
          ),
        ),
      ),
    );
    return { apiVersion: IPC_API_VERSION, accounts: result };
  }

  public async importCredentialFile(): Promise<ImportCredentialFileResponse> {
    if (this.#selectCredentialFile === undefined) {
      throw new Error("Credential file import is unavailable");
    }
    const raw = await this.#selectCredentialFile();
    if (raw === null) {
      return {
        apiVersion: IPC_API_VERSION,
        result: "cancelled",
        imported: 0,
        updated: 0,
        failed: 0,
        conflicts: 0,
      };
    }
    const candidates = parseCredentialImportFile(raw, this.#clock.now());
    if (this.#enrollment === undefined) throw new Error("Credential enrollment is unavailable");
    const conflictIndexes = await this.#credentialConflictIndexes(candidates);
    const conflicts = conflictIndexes.size;
    let replaceExisting = false;
    if (conflicts > 0) {
      replaceExisting =
        this.#confirmCredentialReplacement === undefined
          ? false
          : await this.#confirmCredentialReplacement(conflicts);
    }
    let imported = 0;
    let updated = 0;
    let failed = 0;
    let unresolvedConflicts = 0;
    let blockedNative = 0;
    let blockedNativeUnavailable = 0;
    let source: ImportCredentialFileResponse["source"];
    for (const [index, candidate] of candidates.entries()) {
      source = candidate.source;
      if (!replaceExisting && conflictIndexes.has(index)) {
        unresolvedConflicts += 1;
        failed += 1;
        continue;
      }
      try {
        const result = await this.#enrollment.importCredential({
          credential: candidate.credential,
          identity: candidate.identity,
          credentialSource: candidate.source,
          allowCredentialReplacement: replaceExisting,
          withExistingCredentialMutation: this.#withInactiveNativeCredentialMutation,
        });
        if (result.kind === "created") imported += 1;
        else updated += 1;
        await this.#quotaRefresh
          .refresh(result.account.entity.id, undefined, "account-change")
          .catch(() => undefined);
      } catch (error) {
        if (error instanceof AccountEnrollmentError && error.code === "ACTIVE_NATIVE_ACCOUNT") {
          blockedNative += 1;
          failed += 1;
        } else if (
          error instanceof AccountEnrollmentError &&
          error.code === "NATIVE_STATUS_UNAVAILABLE"
        ) {
          blockedNativeUnavailable += 1;
          failed += 1;
        } else if (
          error instanceof AccountEnrollmentError &&
          error.code === "CREDENTIAL_REPLACEMENT_REQUIRED"
        ) {
          unresolvedConflicts += 1;
          failed += 1;
        } else {
          failed += 1;
        }
      }
    }
    const total = imported + updated + failed;
    return {
      apiVersion: IPC_API_VERSION,
      result:
        total === 0
          ? "failed"
          : blockedNative === total
            ? "native-blocked"
            : blockedNativeUnavailable === total
              ? "native-status-blocked"
              : unresolvedConflicts === total
                ? "conflict"
                : failed > 0 || unresolvedConflicts > 0
                  ? "partial"
                  : "imported",
      imported,
      updated,
      failed,
      conflicts: unresolvedConflicts,
      blockedNative,
      blockedNativeUnavailable,
      ...(source === undefined ? {} : { source }),
    };
  }

  async #credentialConflictIndexes(
    candidates: readonly CredentialImportCandidate[],
  ): Promise<ReadonlySet<number>> {
    const accounts = await this.#repository.list();
    const conflicts = new Set<number>();
    for (const [index, candidate] of candidates.entries()) {
      const normalizedEmail = candidate.identity.normalizedEmail;
      if (normalizedEmail === undefined) continue;
      const scope = candidate.identity.providerAccountId ?? candidate.identity.workspace?.id;
      const matching = accounts.filter(
        ({ entity }) =>
          entity.normalizedEmail === normalizedEmail &&
          (entity.providerAccountId ?? entity.workspaceId) === scope,
      );
      if (matching.length !== 1) continue;
      const match = matching[0];
      if (match === undefined) continue;
      const stored = await this.#vault.get(match.entity.id);
      if (stored !== null && stored.refreshToken !== candidate.credential.refreshToken) {
        conflicts.add(index);
      }
    }
    return conflicts;
  }

  public async rotateAccountTokens(rawAccountId: string): Promise<RotateAccountTokensResponse> {
    const id = accountId(rawAccountId);
    const admitted = await this.#withInactiveNativeAccount(id, async () => {
      const current = await this.#requireAccount(id);
      if (current.entity.credentialSource === undefined) {
        throw new Error("Token rotation is available only for imported credential accounts");
      }
      const before = await this.#vault.get(id);
      // Admission happens under the native mutex; the network request does not.
      return { before, pending: this.#refresh.refresh(id) };
    });
    const outcome = await admitted.pending;
    const { before } = admitted;
    const after = await this.#vault.get(id);
    const latest = await this.#requireAccount(id);
    const mapped =
      outcome.status === "refreshed"
        ? "rotated"
        : outcome.status === "reauth-required" ||
            outcome.status === "retry-scheduled" ||
            outcome.status === "missing-credential" ||
            outcome.status === "cancelled"
          ? outcome.status
          : "failed";
    return {
      apiVersion: IPC_API_VERSION,
      account: toDto(
        latest.entity,
        toQuotaSummary(
          await this.#quotaSnapshots.latestForAccount(latest.entity.id),
          this.#clock.now(),
        ),
      ),
      result: mapped,
      refreshTokenRotated:
        before?.refreshToken !== undefined && after?.refreshToken !== before?.refreshToken,
      accessTokenRotated:
        before?.accessToken !== undefined && after?.accessToken !== before?.accessToken,
      ...(after?.expiresAt === undefined ? {} : { expiresAt: after.expiresAt }),
      ...(outcome.status === "refreshed" ? {} : { reason: outcome.reason }),
    };
  }

  public async insights(rawAccountId: string): Promise<AccountInsightsResponse> {
    const id = accountId(rawAccountId);
    await this.#requireAccount(id);
    const insights = await this.#accountInsights.get(id);
    const profile = insights.profile === undefined ? undefined : { ...insights.profile };
    if (profile !== undefined) delete profile.dailyUsageBuckets;
    return {
      apiVersion: IPC_API_VERSION,
      accountId: insights.accountId,
      fetchedAt: insights.fetchedAt,
      ...(insights.access === undefined ? {} : { access: insights.access }),
      ...(profile === undefined ? {} : { profile }),
    };
  }

  public async authorize(targetAccountId?: string): Promise<AuthorizeAccountResponse> {
    const result = await this.#authorization.authorize({
      ...(targetAccountId === undefined ? {} : { targetAccountId: accountId(targetAccountId) }),
    });
    await this.#onCredentialAuthorized(result.account.entity.id);
    this.#accountInsights.invalidate(result.account.entity.id);
    await this.#quotaRefresh
      .refresh(result.account.entity.id, undefined, "account-change")
      .catch(() => undefined);
    const current = await this.#requireAccount(result.account.entity.id);
    return {
      apiVersion: IPC_API_VERSION,
      account: toDto(
        current.entity,
        toQuotaSummary(
          await this.#quotaSnapshots.latestForAccount(current.entity.id),
          this.#clock.now(),
        ),
      ),
      kind: result.kind,
      browser: result.browser,
    };
  }

  public async startAuthorization(targetAccountId?: string): Promise<StartAuthorizationResponse> {
    const started = await this.#authorization.start({
      ...(targetAccountId === undefined ? {} : { targetAccountId: accountId(targetAccountId) }),
    });
    const flowId = String(started.flowId);
    const session: PendingAuthorizationSession = {
      flowId,
      state: "pending",
      authorizationUrl: started.authorizationUrl,
    };
    this.#authorizationSessions.set(flowId, session);
    this.#pruneAuthorizationSessions();
    void this.#completeAuthorizationSession(session, started.result);
    return {
      apiVersion: IPC_API_VERSION,
      flowId,
      authorizationUrl: started.authorizationUrl,
      browser: started.browser,
    };
  }

  public authorizationStatus(rawFlowId: string): AuthorizationStatusResponse {
    const session = this.#authorizationSessions.get(rawFlowId);
    if (session === undefined) {
      throw new Error("Authorization flow was not found");
    }
    return {
      apiVersion: IPC_API_VERSION,
      flowId: session.flowId,
      state: session.state,
      ...(session.response === undefined ? {} : { result: session.response }),
      ...(session.errorCode === undefined ? {} : { errorCode: session.errorCode }),
    };
  }

  public cancelAuthorization(rawFlowId: string): CancelAuthorizationResponse {
    const session = this.#authorizationSessions.get(rawFlowId);
    if (session === undefined) throw new Error("Authorization flow was not found");
    const cancelled =
      session.state === "pending" && this.#authorization.cancel(rawFlowId as OAuthFlowId);
    return {
      apiVersion: IPC_API_VERSION,
      flowId: session.flowId,
      cancelled,
    };
  }

  public copyAuthorizationUrl(rawFlowId: string): CopyAuthorizationUrlResponse {
    const session = this.#authorizationSessions.get(rawFlowId);
    if (session === undefined || session.state !== "pending") {
      throw new Error("Authorization flow is no longer pending");
    }
    this.#copyText(session.authorizationUrl);
    return {
      apiVersion: IPC_API_VERSION,
      flowId: session.flowId,
      copied: true,
    };
  }

  public async copyAccountEmail(rawAccountId: string): Promise<CopyAccountEmailResponse> {
    const current = await this.#requireAccount(accountId(rawAccountId));
    this.#copyText(current.entity.email);
    return { apiVersion: IPC_API_VERSION, copied: true };
  }

  public async setEnabled(
    rawAccountId: string,
    enabled: boolean,
  ): Promise<AccountMutationResponse> {
    const id = accountId(rawAccountId);
    await this.#withInactiveNativeAccount(id, async () => {
      const current = await this.#requireAccount(id);
      const now = this.#clock.now().toISOString();
      const updated: ManagedAccount = {
        ...withAccountAvailability(current.entity, enabled ? "unknown" : "disabled"),
        enabled,
        updatedAt: now,
      };
      await this.#repository.update(updated, current.revision);
      if (!enabled) this.#quotaRefresh.cancel(id);
    });
    if (enabled) {
      await this.#refresh.refresh(id).catch(() => undefined);
      await this.#quotaRefresh.refresh(id, undefined, "account-change").catch(() => undefined);
    }
    const latest = await this.#requireAccount(id);
    return {
      apiVersion: IPC_API_VERSION,
      account: toDto(
        latest.entity,
        toQuotaSummary(
          await this.#quotaSnapshots.latestForAccount(latest.entity.id),
          this.#clock.now(),
        ),
      ),
    };
  }

  public async setRoutingPriority(
    rawAccountId: string,
    routingPriority: AccountRoutingPriority,
  ): Promise<AccountMutationResponse> {
    const id = accountId(rawAccountId);
    const current = await this.#requireAccount(id);
    if (current.entity.routingPriority !== routingPriority) {
      await this.#repository.update(
        {
          ...current.entity,
          routingPriority,
          updatedAt: this.#clock.now().toISOString(),
        },
        current.revision,
      );
    }
    const latest = await this.#requireAccount(id);
    return {
      apiVersion: IPC_API_VERSION,
      account: toDto(
        latest.entity,
        toQuotaSummary(
          await this.#quotaSnapshots.latestForAccount(latest.entity.id),
          this.#clock.now(),
        ),
      ),
    };
  }

  public async test(rawAccountId: string): Promise<TestAccountResponse> {
    const id = accountId(rawAccountId);
    let pending!: ReturnType<RefreshCoordinator["refresh"]>;
    await this.#withInactiveNativeAccount(id, () => {
      // The transition barrier drains an admitted refresh after this lock releases.
      pending = this.#refresh.refresh(id);
      return Promise.resolve();
    });
    const result = await pending;
    const current = await this.#requireAccount(id);
    const mapped =
      result.status === "refreshed" ||
      result.status === "reauth-required" ||
      result.status === "retry-scheduled" ||
      result.status === "missing-credential" ||
      result.status === "cancelled"
        ? result.status
        : "failed";
    return {
      apiVersion: IPC_API_VERSION,
      account: toDto(
        current.entity,
        toQuotaSummary(
          await this.#quotaSnapshots.latestForAccount(current.entity.id),
          this.#clock.now(),
        ),
      ),
      result: mapped,
      ...(result.status === "refreshed" ? {} : { reason: result.reason }),
    };
  }

  public async refreshQuota(
    rawAccountId: string,
    trigger: QuotaRefreshTrigger = "manual",
  ): Promise<RefreshQuotaResponse> {
    const id = accountId(rawAccountId);
    const result = await this.#quotaRefresh.refresh(id, undefined, trigger);
    const current = await this.#requireAccount(id);
    const mapped =
      result.status === "refreshed" ||
      result.status === "reauth-required" ||
      result.status === "retry-scheduled" ||
      result.status === "missing-credential" ||
      result.status === "cancelled" ||
      result.status === "disabled" ||
      result.status === "queue-full" ||
      result.status === "timed-out"
        ? result.status
        : "failed";
    return {
      apiVersion: IPC_API_VERSION,
      account: toDto(
        current.entity,
        toQuotaSummary(
          await this.#quotaSnapshots.latestForAccount(current.entity.id),
          this.#clock.now(),
        ),
      ),
      result: mapped,
      ...(result.status === "refreshed" ? {} : { reason: result.reason }),
    };
  }

  public refreshAllQuotas(): Promise<RefreshAllQuotasResponse> {
    if (this.#bulkQuotaRefresh !== undefined) return this.#bulkQuotaRefresh;
    const operation = this.#runBulkQuotaRefresh().finally(() => {
      if (this.#bulkQuotaRefresh === operation) this.#bulkQuotaRefresh = undefined;
    });
    this.#bulkQuotaRefresh = operation;
    return operation;
  }

  public async consumeQuotaReset(rawAccountId: string): Promise<ConsumeQuotaResetResponse> {
    const id = accountId(rawAccountId);
    const current = await this.#requireAccount(id);
    if (!current.entity.enabled) throw new Error("Disabled accounts cannot consume quota resets");
    const snapshot = await this.#quotaSnapshots.latestForAccount(id);
    const resetCredits = snapshot?.resetCredits;
    if (resetCredits === undefined || resetCredits.availableCount < 1) {
      throw new Error("No quota reset credit is available");
    }
    const credential = await this.#vault.get(id);
    if (
      credential === null ||
      credential.accessToken.length === 0 ||
      credential.accountId === undefined
    ) {
      throw new Error("Quota reset requires re-authentication");
    }
    const creditId = selectNextQuotaResetCredit(resetCredits)?.id;
    const outcome = await this.#quotaReset.consume({
      accessToken: credential.accessToken,
      providerAccountId: credential.accountId,
      idempotencyKey: randomUUID(),
      ...(creditId === undefined ? {} : { creditId }),
    });
    await this.#quotaRefresh.refresh(id, undefined, "quota-reset").catch(() => undefined);
    const latest = await this.#requireAccount(id);
    return {
      apiVersion: IPC_API_VERSION,
      account: toDto(
        latest.entity,
        toQuotaSummary(await this.#quotaSnapshots.latestForAccount(id), this.#clock.now()),
      ),
      outcome,
    };
  }

  public async remove(rawAccountId: string): Promise<RemoveAccountResponse> {
    const id = accountId(rawAccountId);
    return this.#withInactiveNativeAccount(id, () => this.#remove(id));
  }

  async #remove(id: AccountId): Promise<RemoveAccountResponse> {
    this.#quotaRefresh.cancel(id);
    return withCredentialMutationLock(this.#vault, id, async () => {
      const current = await this.#requireAccount(id);
      const previousCredential = await this.#vault.get(id);
      await this.#vault.remove(id);
      try {
        const removed = await this.#repository.remove(id, current.revision);
        if (!removed) throw new Error("Account metadata removal did not commit");
        this.#accountInsights.invalidate(id);
        return { apiVersion: IPC_API_VERSION, accountId: id, removed: true };
      } catch (error) {
        if (previousCredential !== null) {
          try {
            await this.#vault.put(id, previousCredential);
          } catch {
            throw new Error("Account removal failed and credential rollback is required");
          }
        }
        throw error;
      }
    });
  }

  async #withInactiveNativeAccount<T>(id: AccountId, action: () => Promise<T>): Promise<T> {
    try {
      return await this.#withInactiveNativeCredentialMutation(id, action);
    } catch (error) {
      if (error instanceof AccountEnrollmentError && error.code === "ACTIVE_NATIVE_ACCOUNT") {
        throw new AccountActionError(
          "ACCOUNT_ACTIVE_IN_NATIVE_MODE",
          "The active native account must be switched before this credential operation",
        );
      }
      if (error instanceof AccountEnrollmentError && error.code === "NATIVE_STATUS_UNAVAILABLE") {
        throw new AccountActionError(
          "NATIVE_STATUS_UNAVAILABLE",
          "Native Codex credential ownership could not be verified. Check native mode status before retrying.",
        );
      }
      throw error;
    }
  }

  async #requireAccount(id: AccountId): Promise<VersionedEntity<ManagedAccount>> {
    const account = await this.#repository.findById(id);
    if (account === null) throw new Error("Account was not found");
    return account;
  }

  async #runBulkQuotaRefresh(): Promise<RefreshAllQuotasResponse> {
    const accounts = await this.#repository.list();
    const eligible = accounts.filter(({ entity }) => entity.enabled);
    let refreshed = 0;
    let failed = 0;
    for (const [index, account] of eligible.entries()) {
      try {
        const result = await this.#quotaRefresh.refresh(account.entity.id, undefined, "manual-all");
        if (result.status === "refreshed") refreshed += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
      if (index < eligible.length - 1) {
        await this.#bulkQuotaRefreshSleep(this.#bulkQuotaRefreshDelayMs);
      }
    }
    return {
      apiVersion: IPC_API_VERSION,
      total: accounts.length,
      eligible: eligible.length,
      refreshed,
      failed,
      skipped: accounts.length - eligible.length,
    };
  }

  async #completeAuthorizationSession(
    session: PendingAuthorizationSession,
    resultPromise: Promise<Awaited<ReturnType<AccountAuthorizationService["authorize"]>>>,
  ): Promise<void> {
    let nativeSyncStarted = false;
    try {
      const result = await resultPromise;
      this.#accountInsights.invalidate(result.account.entity.id);
      nativeSyncStarted = true;
      await this.#onCredentialAuthorized(result.account.entity.id);
      nativeSyncStarted = false;
      const quotaResult = await this.#quotaRefresh
        .refresh(result.account.entity.id, undefined, "account-change")
        .catch(() => null);
      let current = await this.#requireAccount(result.account.entity.id);
      if (quotaResult?.status !== "refreshed" && current.entity.status === "reauth-required") {
        current = await this.#repository.update(
          {
            ...withAccountAvailability(current.entity, "ready"),
            updatedAt: this.#clock.now().toISOString(),
          },
          current.revision,
        );
      }
      session.response = {
        apiVersion: IPC_API_VERSION,
        account: toDto(
          current.entity,
          toQuotaSummary(
            await this.#quotaSnapshots.latestForAccount(current.entity.id),
            this.#clock.now(),
          ),
        ),
        kind: result.kind,
        browser: result.browser,
      };
      session.state = "completed";
    } catch (error) {
      session.state =
        (error as Partial<AccountAuthorizationError>).code === "AUTHORIZATION_CANCELLED"
          ? "cancelled"
          : "failed";
      session.errorCode = nativeSyncStarted
        ? "AUTHORIZATION_NATIVE_SYNC_FAILED"
        : (error as Partial<AccountAuthorizationError>).code === "AUTHORIZATION_SERVICE_DISPOSED"
          ? "AUTHORIZATION_SERVICE_DISPOSED"
          : session.state === "cancelled"
            ? "AUTHORIZATION_CANCELLED"
            : "AUTHORIZATION_FAILED";
      if (session.state === "failed") {
        this.#onAuthorizationSessionError(error, session.errorCode);
      }
    }
  }

  #pruneAuthorizationSessions(): void {
    if (this.#authorizationSessions.size <= 32) return;
    for (const [flowId, session] of this.#authorizationSessions) {
      if (this.#authorizationSessions.size <= 32) break;
      if (session.state !== "pending") this.#authorizationSessions.delete(flowId);
    }
  }
}
