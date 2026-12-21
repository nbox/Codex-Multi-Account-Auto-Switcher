import {
  AccountAuthorizationService,
  AccountEnrollmentService,
  AccountMetadataReconciler,
  createOAuthRefreshClient,
  QuotaRefreshCoordinator,
  QuotaRefreshProbeError,
  RefreshCoordinator,
  RefreshCoordinatorError,
  type OAuthCredentialVaultPort,
  type OAuthStoredCredential,
  type QuotaRefreshObservation,
  type QuotaRefreshProbe,
  type RefreshTransitionBarrierState,
} from "@codex-switcher/auth";
import {
  consumeCodexQuotaReset,
  probeCodexAccountInsights,
  DEFAULT_PROTOCOL_FEATURE_FLAGS,
  probeCodexUsage,
  QuotaProbeError,
  resolveCodexHome,
  type ProtocolFeatureFlags,
} from "@codex-switcher/codex-integration";
import {
  AccountCircuitBreaker,
  createAsyncMutex,
  requestId,
  runtimeSessionId,
  selectActiveFirstAccount,
  selectManualAccount,
  selectQuotaAwareAccount,
  selectRoundRobinAccount,
  assessQuotaSnapshot,
  planQuotaCapacity,
  type AccountId,
  type AsyncMutex,
  type AutomaticRoutingPolicyRepository,
  type CircuitFailureReason,
  type Clock,
  type ManualPinRepository,
  type AccountRepository,
  type ManagedAccount,
  classifyAccountPlan,
  DEFAULT_MAX_RETRY_ATTEMPTS,
  DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  DEFAULT_RECOVERY_TIMEOUT_MS,
  DEFAULT_RETRY_INTERVAL_MS,
  DEFAULT_POOL_RETRY_INTERVAL_MS,
  type ModelAccessState,
  type QuotaSnapshotRepository,
  type TokenUsageRepository,
} from "@codex-switcher/core";
import {
  SessionAffinitySelector,
  SessionAffinityStore,
  type AccountCredentialPort,
  type AccountSelectionPort,
  type ResponseAnchorOwnershipPort,
  type RoutingEventSink,
  type SelectedAccount,
  type AccountSelectionQuotaFailure,
  type AccountSelectionUnavailable,
} from "@codex-switcher/router";
import { resolveApplicationDataDirectory } from "@codex-switcher/platform-node";
import {
  FileVaultDocumentStore,
  openEncryptedCredentialVault,
  openMetadataDatabase,
  SqliteContinuationDenyFenceReader,
  SqliteAccountRepository,
  SqliteAccountModelCapabilityRepository,
  SqliteAutomaticRoutingPolicyRepository,
  SqliteQuotaSnapshotRepository,
  SqliteRoutingHistoryRepository,
  SqliteRoutingUsageRepository,
  SqliteRuntimeSessionRepository,
  SqliteTokenUsageRepository,
  SqliteUsageHistoryMaintenance,
  VAULT_SCHEMA_VERSION,
  type CredentialVault,
  type MetadataDatabase,
} from "@codex-switcher/storage";
import { clipboard, type App } from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";

import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import { createElectronSafeStorageKeyProtector } from "../security/electron-safe-storage-key-protector.js";
import { createElectronOAuthBrowser } from "../auth/electron-oauth-browser.js";
import { DesktopAccountActions } from "./desktop-account-actions.js";
import type { AccountActions } from "./ipc-accounts-service.js";
import { DesktopRoutingActions } from "../routing/desktop-routing-actions.js";
import type { RoutingActions } from "../routing/ipc-routing-service.js";
import { DesktopUsageActions } from "../usage/desktop-usage-actions.js";
import type { UsageActions } from "../usage/ipc-usage-service.js";
import { UsageHistoryController } from "../usage/usage-history-controller.js";
import { FileUsageHistoryPreferencesStore } from "../usage/usage-history-preferences-store.js";
import { MetadataResetNotificationSource } from "../notifications/reset-notification-service.js";
import type { ResetNotificationSource } from "../notifications/reset-notification-service.js";
import { RoutingHistoryAccountSwitchSource } from "../notifications/account-switch-notification-service.js";
import type { AccountSwitchNotificationSource } from "../notifications/account-switch-notification-service.js";
import {
  NativeAuthModeError,
  NativeAuthModeManager,
  type AccountBackgroundWorkControl,
  type NativeAuthModeStepDiagnostic,
} from "../integration/native-auth-mode.js";
import { NativeAuthorizedCredentialCoordinator } from "../integration/native-authorized-credential-coordinator.js";
import type { CodexDesktopRestarter } from "../integration/codex-desktop-restarter.js";
import { RoutedQuotaObserver } from "./routed-quota-observer.js";
import { CredentialVaultStartupError } from "../security/credential-vault-startup-error.js";
import { FreshAccountCredentialPort } from "./fresh-account-credential-port.js";
import {
  DesktopAccountModelCatalog,
  type AccountAwareModelCatalog,
  type AccountModelAccessPort,
} from "./account-model-catalog.js";
import { AccountInsightsCoordinator } from "./account-insights-coordinator.js";
import { LocalUsageReadWorker } from "../usage/usage-summary-read-worker-client.js";
import {
  AutomaticPoolModelContext,
  RepositoryAutomaticPoolQuotaProjectionSource,
  type AutomaticPoolQuotaProjectionSource,
} from "./automatic-pool-quota.js";

class RequiredCredentialVaultAdapter implements OAuthCredentialVaultPort {
  public constructor(private readonly vault: CredentialVault) {}

  public async get(id: AccountId): Promise<OAuthStoredCredential | null> {
    const credential = await this.vault.get(id);
    if (
      credential === null ||
      credential.refreshToken === undefined ||
      credential.expiresAt === undefined
    ) {
      return null;
    }
    return {
      accessToken: credential.accessToken,
      refreshToken: credential.refreshToken,
      ...(credential.idToken === undefined ? {} : { idToken: credential.idToken }),
      expiresAt: credential.expiresAt,
      ...(credential.accountId === undefined ? {} : { accountId: credential.accountId }),
      ...(credential.workspaceId === undefined ? {} : { workspaceId: credential.workspaceId }),
      tokenVersion: credential.tokenVersion,
    };
  }

  public put(id: AccountId, credential: OAuthStoredCredential): Promise<void> {
    return this.vault.put(id, credential);
  }

  public remove(id: AccountId): Promise<boolean> {
    return this.vault.remove(id);
  }
}

class AccountRuntimeLifecycle implements LifecycleService {
  readonly name = "account-runtime";

  public constructor(
    private readonly authorization: AccountAuthorizationService,
    private readonly metadata: AccountMetadataReconciler,
    private readonly background: AccountBackgroundWorkController,
    private readonly nativeAuthMode: NativeAuthModeManager,
    private readonly usageHistory: UsageHistoryController,
    private readonly vault: CredentialVault,
    private readonly database: MetadataDatabase,
    private readonly routerCredentials: FreshAccountCredentialPort,
    private readonly routerSelector: DesktopRouterAccountSelector,
    private readonly modelCatalog: DesktopAccountModelCatalog,
    private readonly accountInsights: readonly AccountInsightsCoordinator[],
    private readonly usageReader: LocalUsageReadWorker,
  ) {}

  public async start(): Promise<void> {
    await this.metadata.reconcileAll();
    if (this.nativeAuthMode.isNativeManual()) this.background.resumeQuota();
    else this.background.resume();
  }

  public async stop(): Promise<void> {
    for (const insights of this.accountInsights) insights.close();
    this.routerCredentials.close();
    this.routerSelector.close();
    const catalogDrain = this.modelCatalog.close();
    const nativeDrain = this.nativeAuthMode.close();
    await this.authorization.dispose();
    await this.background.dispose();
    await Promise.all([nativeDrain, catalogDrain]);
    await this.usageReader.close();
    await this.vault.close();
    this.database.close();
  }
}

/** Allows one verified inactive credential to be refreshed before restoring native mode. */
export function createNativeRestoreCredentialRefresher(options: {
  readonly nativeAuthMode: () =>
    Pick<NativeAuthModeManager, "status" | "interfaceCredential"> | undefined;
  readonly refresh: Pick<RefreshCoordinator, "withNativeRestoreRefreshAdmission">;
  readonly credentials: Pick<FreshAccountCredentialPort, "get">;
}): (id: AccountId) => Promise<boolean> {
  return async (id) => {
    const native = options.nativeAuthMode();
    const status = await native?.status();
    if (
      native === undefined ||
      status?.mode !== "native-manual" ||
      !status.available ||
      status.errorCode !== null ||
      status.activeAccountId === null ||
      status.observedAccount?.state !== "matched" ||
      status.observedAccount.accountId !== status.activeAccountId
    ) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "Native Codex account ownership could not be confirmed before restoration",
      );
    }
    // If the original is already native-owned, read Codex's current token;
    // never grant Switcher permission to rotate that account's refresh token.
    if (status.activeAccountId === id) {
      return (await native.interfaceCredential(id)) != null;
    }
    return options.refresh.withNativeRestoreRefreshAdmission(
      id,
      async () => (await options.credentials.get(id, { trigger: "native-switch" })) !== null,
    );
  };
}

export class AccountBackgroundWorkController implements AccountBackgroundWorkControl {
  #disposed = false;
  #mode: "stopped" | "automatic" | "quota-only" | "paused" = "stopped";
  #pauseInFlight: Promise<void> | undefined;
  #releaseRefreshBarrier: (() => void) | undefined;
  #pauseLeaseCount = 0;

  public constructor(
    private readonly accounts: SqliteAccountRepository,
    private readonly authorization: AccountAuthorizationService,
    private readonly refresh: RefreshCoordinator,
    private readonly quotaRefresh: QuotaRefreshCoordinator,
  ) {}

  public resume(): void {
    if (this.#disposed) return;
    if (this.#releasePauseLease()) return;
    this.#resume("automatic");
  }

  public resumeQuota(): void {
    if (this.#disposed) return;
    if (this.#releasePauseLease()) return;
    this.#resume("quota-only");
  }

  #releasePauseLease(): boolean {
    if (this.#pauseLeaseCount === 0) return false;
    this.#pauseLeaseCount -= 1;
    return this.#pauseLeaseCount > 0;
  }

  #resume(mode: "automatic" | "quota-only"): void {
    this.#releaseRefreshBarrier?.();
    this.#releaseRefreshBarrier = undefined;
    this.#mode = mode;
    if (mode === "automatic") this.refresh.start();
    this.quotaRefresh.start();
  }

  public pause(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    this.#pauseLeaseCount += 1;
    if (this.#mode === "paused") return Promise.resolve();
    if (this.#pauseInFlight !== undefined) return this.#pauseInFlight;
    const operation = this.#pause();
    this.#pauseInFlight = operation;
    void operation.then(
      () => {
        if (this.#pauseInFlight === operation) this.#pauseInFlight = undefined;
      },
      () => {
        if (this.#pauseInFlight === operation) this.#pauseInFlight = undefined;
      },
    );
    return operation;
  }

  async #pause(): Promise<void> {
    const previousMode = this.#mode;
    this.authorization.cancelAll();
    this.refresh.stop();
    this.quotaRefresh.stop();
    // Freeze admissions before the first await. A rotating provider response
    // must be allowed to finish and persist before native auth is touched.
    const barrier = this.refresh.acquireTransitionBarrier();
    try {
      this.#releaseRefreshBarrier = await barrier;
      for (const { entity } of await this.accounts.list()) {
        this.quotaRefresh.cancel(entity.id);
      }
      const deadline = Date.now() + 10_000;
      while (
        (this.quotaRefresh.activeCount > 0 || this.quotaRefresh.pendingCount > 0) &&
        Date.now() < deadline
      ) {
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
      if (this.quotaRefresh.activeCount > 0 || this.quotaRefresh.pendingCount > 0) {
        throw new Error("Account background work did not stop in time");
      }
      this.#mode = "paused";
    } catch (error) {
      this.#pauseLeaseCount = 0;
      this.#releaseRefreshBarrier?.();
      this.#releaseRefreshBarrier = undefined;
      if (previousMode === "automatic" || previousMode === "quota-only") {
        this.#resume(previousMode);
      }
      if (error instanceof RefreshCoordinatorError && error.code === "TRANSITION_DRAIN_TIMEOUT") {
        throw new Error("Account background work did not stop in time", { cause: error });
      }
      throw error;
    }
  }

  public async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    try {
      await this.quotaRefresh.dispose();
      await this.refresh.dispose();
    } finally {
      this.#pauseLeaseCount = 0;
      this.#releaseRefreshBarrier?.();
      this.#releaseRefreshBarrier = undefined;
    }
  }
}

function quotaFailureKind(error: QuotaProbeError): QuotaRefreshProbeError {
  switch (error.code) {
    case "ABORTED":
      return new QuotaRefreshProbeError("cancelled", error.message);
    case "AUTH_REQUIRED":
      return new QuotaRefreshProbeError("auth", error.message);
    case "ENTITLEMENT_REQUIRED":
      return new QuotaRefreshProbeError("entitlement", error.message);
    case "FAILED":
      return new QuotaRefreshProbeError("network", error.message);
    case "NO_QUOTA_DATA":
      return new QuotaRefreshProbeError("no-data", error.message);
    case "TIMED_OUT":
      return new QuotaRefreshProbeError("timeout", error.message);
  }
}

export function createQuotaRefreshProbe(clock: Clock, enabled = true): QuotaRefreshProbe {
  return {
    async probe(input) {
      if (!enabled) {
        throw new QuotaRefreshProbeError(
          "no-data",
          "Quota probing is disabled by the compatibility feature profile",
        );
      }
      try {
        const observation = await probeCodexUsage({
          accountId: input.accountId,
          accessToken: input.accessToken,
          providerAccountId: input.providerAccountId,
          signal: input.signal,
          now: () => clock.now(),
        });
        return { snapshot: observation.snapshot, httpStatus: observation.status };
      } catch (error) {
        if (error instanceof QuotaProbeError) throw quotaFailureKind(error);
        throw new QuotaRefreshProbeError("protocol", "Quota probe failed");
      }
    },
  };
}

export interface AccountRuntime {
  readonly refreshQuotasOnFocus: () => Promise<void>;
  readonly startBackgroundMaintenance: () => void;
  readonly actions: AccountActions;
  readonly routingActions: RoutingActions;
  readonly usageActions: UsageActions;
  readonly resetNotificationSource: ResetNotificationSource;
  readonly accountSwitchNotificationSource: AccountSwitchNotificationSource;
  readonly nativeAuthMode: NativeAuthModeManager;
  readonly refreshTransitionBarrierState: () => RefreshTransitionBarrierState;
  readonly automaticPoolQuota: AutomaticPoolQuotaProjectionSource;
  readonly routerPorts: {
    readonly continuationFenceReader: SqliteContinuationDenyFenceReader;
    readonly selector: AccountSelectionPort;
    readonly credentials: AccountCredentialPort;
    readonly events: RoutingEventSink;
    readonly responseAnchors: ResponseAnchorOwnershipPort;
    readonly tokenUsage: TokenUsageRepository;
    readonly routedQuota: RoutedQuotaObserver;
    readonly modelCatalog: AccountAwareModelCatalog;
    readonly retryPolicy: () => Promise<{
      readonly retryTransientErrors: boolean;
      readonly retryCapacityErrors: boolean;
      readonly maxAttempts: number;
      readonly maxAttemptsPerAccount: number;
      readonly recoveryTimeoutMs?: number;
      readonly retryIntervalMs?: number;
      readonly poolRetryIntervalMs?: number;
    }>;
  };
  readonly dataDirectory: string;
  readonly storageDiagnostics: {
    readonly databaseSchemaVersion: number;
    readonly vaultSchemaVersion: number;
  };
  readonly lifecycle: LifecycleService;
}

export class DesktopRouterAccountSelector implements AccountSelectionPort {
  #closed = false;

  public close(): void {
    this.#closed = true;
  }

  readonly #circuits = new Map<AccountId, AccountCircuitBreaker>();
  readonly #acceptanceMutex: AsyncMutex = createAsyncMutex();
  readonly #unavailableReasons = new Map<string, AccountSelectionUnavailable>();

  public constructor(
    private readonly repository: AccountRepository,
    private readonly manualPins: ManualPinRepository,
    private readonly quotaSnapshots: QuotaSnapshotRepository,
    private readonly automaticPolicy: AutomaticRoutingPolicyRepository,
    private readonly events: RoutingEventSink,
    private readonly clock: Clock,
    private readonly modelAccess?: AccountModelAccessPort,
    private readonly onQuotaFailure?: (
      failure: AccountSelectionQuotaFailure,
    ) => void | Promise<void>,
    private readonly onModelObserved?: (model: string) => void,
    private readonly interfaceAccountId?: () => AccountId | null,
  ) {}

  public async select(
    input: Parameters<AccountSelectionPort["select"]>[0],
  ): Promise<SelectedAccount | null> {
    const cancelled = () => this.#closed || input.signal.aborted;
    if (cancelled()) return null;
    this.#unavailableReasons.delete(input.requestId);
    if (input.modelCompatibility !== "observed-rejections-only") {
      this.onModelObserved?.(input.model);
    }
    const excluded = new Set(input.excludeAccountIds ?? []);
    const records = (await this.repository.list()).filter(({ entity }) => !excluded.has(entity.id));
    if (cancelled()) return null;
    const priorityByAccount = new Map(
      records.map(({ entity }) => [entity.id, entity.routingPriority] as const),
    );
    const candidates = records.map(({ entity }) => ({
      id: entity.id,
      enabled: entity.enabled,
      status: entity.status,
    }));
    const globalPin = await this.manualPins.getGlobalManualPin();
    if (cancelled()) return null;
    const requestOwner = input.requiredAccountId ?? input.oneRunAccountId;
    const manual = selectManualAccount(candidates, {
      ...(globalPin === null ? {} : { global: { accountId: globalPin } }),
      ...(requestOwner === undefined
        ? {}
        : {
            oneRun: {
              accountId: requestOwner,
              fallbackAllowed: false,
            },
          }),
    });
    if (manual.kind === "unavailable") {
      return this.#unavailable(
        input.requestId,
        `manual-${manual.reason}`,
        manual.reason === "cooldown-active",
      );
    }
    if (manual.kind === "selected") {
      const state = await this.#modelState(
        manual.accountId,
        input.model,
        input.signal,
        input.modelCompatibility,
      );
      if (cancelled()) return null;
      if (state === "unsupported") {
        return this.#unavailable(input.requestId, "manual-model-unsupported");
      }
      return (
        this.#trySelect(manual.accountId, priorityByAccount.get(manual.accountId)) ??
        this.#unavailable(input.requestId, "manual-circuit-open", true)
      );
    }

    const policy = await this.automaticPolicy.get();
    if (cancelled()) return null;
    const customIds = new Set(policy.customAccountIds ?? []);
    const poolMode = policy.accountPoolMode ?? "compatible";
    const poolRecords = records.filter(({ entity }) => {
      if (poolMode === "custom") return customIds.has(entity.id);
      if (poolMode === "paid" || poolMode === "free") {
        return classifyAccountPlan(entity.plan) === poolMode;
      }
      return true;
    });
    if (poolRecords.length === 0) {
      return this.#unavailable(
        input.requestId,
        records.length === 0 ? "accounts-empty-or-excluded" : "configured-pool-empty",
      );
    }
    const multiplePoolAccounts =
      poolRecords.filter(
        ({ entity }) =>
          entity.enabled && entity.status !== "disabled" && entity.status !== "reauth-required",
      ).length > 1;
    const accessStates = new Map<AccountId, ModelAccessState>(
      await Promise.all(
        poolRecords.map(
          async ({ entity }) =>
            [
              entity.id,
              await this.#modelState(
                entity.id,
                input.model,
                input.signal,
                input.modelCompatibility,
              ),
            ] as const,
        ),
      ),
    );
    if (cancelled()) return null;
    const requireCompatibility =
      input.modelCompatibility === "observed-rejections-only"
        ? false
        : (policy.requireModelCompatibility ?? true);
    const modelEligible = poolRecords.filter(({ entity }) => {
      const state = accessStates.get(entity.id) ?? "unknown";
      return requireCompatibility ? state === "supported" : state !== "unsupported";
    });
    let quotaExhausted = modelEligible.some(
      ({ entity }) =>
        entity.enabled &&
        entity.status === "quota-exhausted" &&
        (poolMode !== "free-first" || classifyAccountPlan(entity.plan) !== "unknown"),
    );
    let eligibleRecords = modelEligible.filter(
      ({ entity }) => this.#circuit(entity.id).getSnapshot().state !== "open",
    );
    if (eligibleRecords.length === 0) {
      const cooling = modelEligible.some(
        ({ entity }) =>
          entity.enabled &&
          (entity.status === "ready" ||
            entity.status === "refreshing" ||
            entity.status === "cooldown"),
      );
      return this.#unavailable(
        input.requestId,
        modelEligible.length > 0
          ? "all-circuits-open"
          : requireCompatibility
            ? "model-compatibility-empty"
            : "no-eligible-account",
        cooling,
        quotaExhausted,
      );
    }
    const interfaceId = this.interfaceAccountId?.() ?? null;
    let deferredInterface =
      eligibleRecords.length > 1 && interfaceId !== null
        ? (eligibleRecords.find(({ entity }) => entity.id === interfaceId) ?? null)
        : null;
    if (deferredInterface !== null) {
      eligibleRecords = eligibleRecords.filter(({ entity }) => entity.id !== interfaceId);
    }
    while (eligibleRecords.length > 0 || deferredInterface !== null) {
      if (eligibleRecords.length === 0 && deferredInterface !== null) {
        eligibleRecords = [deferredInterface];
        deferredInterface = null;
      }
      if (
        multiplePoolAccounts &&
        eligibleRecords.length === 1 &&
        eligibleRecords[0]!.entity.id === interfaceId
      ) {
        const snapshot = await this.#quotaSnapshot(eligibleRecords[0]!.entity, input);
        if (cancelled()) return null;
        const assessment = assessQuotaSnapshot(snapshot, this.clock.now());
        const remaining =
          snapshot === null ? null : planQuotaCapacity(snapshot).effectiveRemainingPercent;
        if (assessment.state === "fresh" && remaining !== null && remaining <= 10) {
          return this.#unavailable(
            input.requestId,
            "interface-capacity-reserve",
            true,
            quotaExhausted || remaining === 0,
          );
        }
      }
      const stagedRecords =
        poolMode === "free-first"
          ? (() => {
              const free = eligibleRecords.filter(
                ({ entity }) => classifyAccountPlan(entity.plan) === "free",
              );
              return free.length > 0
                ? free
                : eligibleRecords.filter(
                    ({ entity }) => classifyAccountPlan(entity.plan) === "paid",
                  );
            })()
          : eligibleRecords;
      if (stagedRecords.length === 0) {
        return this.#unavailable(input.requestId, "free-first-pool-exhausted");
      }
      const eligibleCandidates = stagedRecords.map(({ entity }) => ({
        id: entity.id,
        enabled: entity.enabled,
        status: entity.status,
        routingPriority: entity.routingPriority,
      }));
      let automatic:
        ReturnType<typeof selectQuotaAwareAccount> | ReturnType<typeof selectActiveFirstAccount>;
      if (policy.strategy === "quota-aware") {
        const quotaCandidates = await Promise.all(
          stagedRecords.map(async ({ entity }) => ({
            account: {
              id: entity.id,
              enabled: entity.enabled,
              status: entity.status,
              routingPriority: entity.routingPriority,
            },
            snapshot: await this.#quotaSnapshot(entity, input),
          })),
        );
        if (cancelled()) return null;
        automatic = selectQuotaAwareAccount(quotaCandidates, this.clock.now());
      } else if (policy.strategy === "round-robin") {
        automatic = selectRoundRobinAccount(
          eligibleCandidates,
          policy.roundRobinCursorAccountId ?? undefined,
        );
      } else {
        automatic = selectActiveFirstAccount(
          eligibleCandidates,
          policy.activeAccountId ?? undefined,
        );
      }
      if (automatic.kind === "unavailable") {
        quotaExhausted ||= automatic.skipped.some(({ reason }) => reason === "quota-exhausted");
        if (poolMode === "free-first") {
          const freeIds = new Set(
            eligibleRecords
              .filter(({ entity }) => classifyAccountPlan(entity.plan) === "free")
              .map(({ entity }) => entity.id),
          );
          if (freeIds.size > 0) {
            eligibleRecords = eligibleRecords.filter(({ entity }) => !freeIds.has(entity.id));
            continue;
          }
        }
        if (deferredInterface !== null) {
          eligibleRecords = [deferredInterface];
          deferredInterface = null;
          continue;
        }
        return this.#unavailable(
          input.requestId,
          `pool-exhausted.${this.#skipSummary(automatic.skipped)}`,
          automatic.skipped.length > 0 &&
            automatic.skipped.every(({ reason }) => reason === "cooldown-active"),
          quotaExhausted,
        );
      }
      const selected = this.#trySelect(
        automatic.accountId,
        priorityByAccount.get(automatic.accountId),
      );
      if (selected !== null) return selected;
      eligibleRecords = eligibleRecords.filter(({ entity }) => entity.id !== automatic.accountId);
    }
    return this.#unavailable(input.requestId, "all-circuits-open", true, quotaExhausted);
  }

  async #quotaSnapshot(
    entity: ManagedAccount,
    input: Parameters<AccountSelectionPort["select"]>[0],
  ) {
    const model = input.modelCompatibility === "observed-rejections-only" ? undefined : input.model;
    const snapshot = await this.quotaSnapshots.latestForAccount(entity.id, model);
    if (model === undefined || entity.status !== "ready") return snapshot;
    const assessment = assessQuotaSnapshot(snapshot, this.clock.now());
    if (
      !input.quotaRecovery &&
      (snapshot === null || !assessment.isStale || assessment.capacityAvailability !== "exhausted")
    ) {
      return snapshot;
    }

    // Background probes are account-wide. Use their verified capacity during
    // recovery without treating older probes as evidence against a newer model limit.
    const accountWide = await this.quotaSnapshots.latestForAccount(entity.id);
    if (
      accountWide === null ||
      accountWide.modelFamily !== undefined ||
      (snapshot !== null && Date.parse(accountWide.capturedAt) <= Date.parse(snapshot.capturedAt))
    ) {
      return snapshot;
    }
    const accountWideAssessment = assessQuotaSnapshot(accountWide, this.clock.now());
    return accountWideAssessment.state === "fresh" &&
      accountWideAssessment.capacityAvailability === "available"
      ? accountWide
      : snapshot;
  }

  public takeUnavailableReason(requestIdValue: string): string | undefined {
    const reason = this.#unavailableReasons.get(requestIdValue)?.reasonCode;
    this.#unavailableReasons.delete(requestIdValue);
    return reason;
  }

  public takeUnavailableState(requestIdValue: string): AccountSelectionUnavailable | undefined {
    const state = this.#unavailableReasons.get(requestIdValue);
    this.#unavailableReasons.delete(requestIdValue);
    return state;
  }

  #unavailable(
    requestIdValue: string,
    reason: string,
    temporary = false,
    quotaExhausted = false,
  ): null {
    if (this.#unavailableReasons.size >= 1_024) {
      const oldest = this.#unavailableReasons.keys().next().value;
      if (oldest !== undefined) this.#unavailableReasons.delete(oldest);
    }
    this.#unavailableReasons.set(requestIdValue, {
      reasonCode: reason.slice(0, 72),
      temporary,
      ...(quotaExhausted ? { quotaExhausted: true } : {}),
    });
    return null;
  }

  #skipSummary(skipped: readonly { readonly reason: string }[]): string {
    const counts = new Map<string, number>();
    for (const { reason } of skipped) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    if (counts.size === 0) return "unspecified";
    return [...counts]
      .sort(([left], [right]) => left.localeCompare(right, "en"))
      .map(([reason, count]) => `${reason}-${String(count)}`)
      .join(".")
      .slice(0, 56);
  }

  async #modelState(
    accountIdValue: AccountId,
    model: string,
    signal: AbortSignal,
    compatibility: "catalog" | "observed-rejections-only" = "catalog",
  ): Promise<ModelAccessState> {
    if (this.modelAccess === undefined) return "supported";
    if (compatibility === "observed-rejections-only") {
      return (
        this.modelAccess.observedAccess?.(accountIdValue, model) ?? Promise.resolve("unknown")
      ).catch(() => "unknown");
    }
    return this.modelAccess.access(accountIdValue, model, signal).catch(() => "unknown");
  }

  public async recordAccepted(
    acceptance: Parameters<NonNullable<AccountSelectionPort["recordAccepted"]>>[0],
  ): Promise<void> {
    this.#circuit(acceptance.accountId).recordSuccess();
    await this.#acceptanceMutex.runExclusive(async () => {
      const current = await this.automaticPolicy.get();
      const changed =
        current.activeAccountId !== null && current.activeAccountId !== acceptance.accountId;
      await this.automaticPolicy.save({
        ...current,
        activeAccountId: acceptance.accountId,
        roundRobinCursorAccountId:
          current.strategy === "round-robin"
            ? acceptance.accountId
            : current.roundRobinCursorAccountId,
        updatedAt: this.clock.now().toISOString(),
      });
      if (changed) {
        await this.events.append({
          requestId: requestId(acceptance.requestId),
          kind: "active-account-changed",
          accountId: acceptance.accountId,
          occurredAt: this.clock.now().toISOString(),
          reasonCode: "confirmed-account-transition",
        });
      }
    });
  }

  public recordModelUnsupported(input: {
    readonly accountId: AccountId;
    readonly model: string;
    readonly providerCode?: string;
  }): Promise<void> {
    if (this.modelAccess === undefined) return Promise.resolve();
    return this.modelAccess.recordUnsupported(input.accountId, input.model, input.providerCode);
  }

  public recordFailure(
    failure: Parameters<NonNullable<AccountSelectionPort["recordFailure"]>>[0],
  ): void {
    const options =
      failure.cooldownMs === undefined || failure.cooldownMs <= 0
        ? {}
        : { cooldownMs: failure.cooldownMs };
    this.#circuit(failure.accountId).recordFailure(
      failure.reason satisfies CircuitFailureReason,
      options,
    );
  }

  public recordQuotaFailure(failure: AccountSelectionQuotaFailure): void | Promise<void> {
    try {
      return Promise.resolve(this.onQuotaFailure?.(failure)).catch(() => undefined);
    } catch {
      // Persisted health feedback must never replace the upstream outcome.
    }
  }

  /** A confirmed probe may clear stale feedback, but never a running cooldown. */
  public recordQuotaAvailable(accountIdValue: AccountId): void {
    const circuit = this.#circuit(accountIdValue);
    if (circuit.getSnapshot().state !== "open") circuit.reset();
  }

  #circuit(id: AccountId): AccountCircuitBreaker {
    const existing = this.#circuits.get(id);
    if (existing !== undefined) return existing;
    const created = new AccountCircuitBreaker(id, this.clock);
    this.#circuits.set(id, created);
    return created;
  }

  #trySelect(
    id: AccountId,
    routingPriority?: ManagedAccount["routingPriority"],
  ): SelectedAccount | null {
    if (!this.#circuit(id).tryAcquire().allowed) return null;
    return {
      accountId: id,
      providerAccountId: String(id),
      ...(routingPriority === undefined ? {} : { routingPriority }),
    };
  }
}

class DesktopResponseAnchorOwnership implements ResponseAnchorOwnershipPort {
  public constructor(
    private readonly sessions: SqliteRuntimeSessionRepository,
    private readonly clock: Clock,
  ) {}

  public async resolveOwner(responseId: string): Promise<AccountId | null> {
    return (await this.sessions.findByPreviousResponseId(responseId))?.accountId ?? null;
  }

  public async recordOwner(input: {
    readonly responseId: string;
    readonly accountId: AccountId;
    readonly sessionKey?: string;
  }): Promise<void> {
    const timestamp = this.clock.now().toISOString();
    await this.sessions.save({
      id: runtimeSessionId(randomUUID()),
      clientKind: "desktop",
      accountId: input.accountId,
      ...(input.sessionKey === undefined ? {} : { conversationKey: input.sessionKey }),
      previousResponseId: input.responseId,
      replayBarriers: [],
      createdAt: timestamp,
      lastActivityAt: timestamp,
    });
  }
}

export async function createAccountRuntime(
  electronApp: App,
  features: ProtocolFeatureFlags = DEFAULT_PROTOCOL_FEATURE_FLAGS,
  dataDirectoryOverride?: string,
  onUsageMaintenanceError?: (error: Error) => void,
  nativeCredentialOptions?: {
    readonly desktopRestarter: Pick<CodexDesktopRestarter, "restartWithCodexStopped">;
    readonly onAuthorizationSessionError?: (error: unknown, code: string) => void;
    readonly onQuotaRefresh?: (observation: QuotaRefreshObservation) => void;
    readonly onQuotaRefreshStateChanged?: () => void;
    readonly onRefreshTransitionBarrierStateChanged?: (
      state: RefreshTransitionBarrierState,
    ) => void;
    readonly onNativeAuthModeStep?: (event: NativeAuthModeStepDiagnostic) => void;
    /** Notifies the renderer as soon as a live automatic route is committed. */
    readonly onActiveAccountChanged?: () => void;
  },
  credentialImportOptions?: {
    readonly selectFile: () => Promise<string | null>;
    readonly confirmReplacement?: (conflictCount: number) => Promise<boolean>;
  },
): Promise<AccountRuntime> {
  const dataDirectory =
    dataDirectoryOverride ??
    resolveApplicationDataDirectory({
      platform: process.platform,
      homeDirectory: electronApp.getPath("home"),
      ...(process.platform === "win32"
        ? { roamingAppDataDirectory: electronApp.getPath("appData") }
        : {}),
    });
  const database = await openMetadataDatabase(path.join(dataDirectory, "metadata.sqlite3"));
  const vaultResult = await openEncryptedCredentialVault({
    store: new FileVaultDocumentStore(path.join(dataDirectory, "credentials.vault.json")),
    keyProtector: createElectronSafeStorageKeyProtector(),
  });
  if (vaultResult.state !== "ready") {
    database.close();
    throw new CredentialVaultStartupError(vaultResult);
  }

  const clock: Clock = { now: () => new Date() };
  const repository = new SqliteAccountRepository(database);
  const quotaSnapshots = new SqliteQuotaSnapshotRepository(database);
  const routingHistory = new SqliteRoutingHistoryRepository(database);
  const routingUsage = new SqliteRoutingUsageRepository(database);
  const runtimeSessions = new SqliteRuntimeSessionRepository(database);
  const automaticPolicy = new SqliteAutomaticRoutingPolicyRepository(database);
  const modelCapabilities = new SqliteAccountModelCapabilityRepository(database);
  const tokenUsage = new SqliteTokenUsageRepository(database);
  const usageReader = new LocalUsageReadWorker(path.join(dataDirectory, "metadata.sqlite3"));
  const usageHistory = new UsageHistoryController(
    new SqliteUsageHistoryMaintenance(database),
    new FileUsageHistoryPreferencesStore(
      path.join(dataDirectory, "usage-history-preferences.json"),
      process.platform,
    ),
    {
      ...(onUsageMaintenanceError === undefined
        ? {}
        : { onAutomaticMaintenanceError: onUsageMaintenanceError }),
    },
  );
  const routingEvents: RoutingEventSink = {
    append: async (event) => {
      await routingHistory.appendEvent(event);
      usageHistory.observePersistedEvent(event);
      if (event.kind === "active-account-changed") {
        try {
          nativeCredentialOptions?.onActiveAccountChanged?.();
        } catch {
          // UI invalidation must never replace a successfully persisted event.
        }
      }
    },
  };
  const vault = new RequiredCredentialVaultAdapter(vaultResult.vault);
  const metadata = new AccountMetadataReconciler({
    repository,
    vault: vaultResult.vault,
    clock,
  });
  const enrollment = new AccountEnrollmentService({ repository, vault, clock });
  const authorization = new AccountAuthorizationService({
    browser: createElectronOAuthBrowser(),
    enrollment,
    protocolScheme:
      process.env["CODEX_SWITCHER_DEVELOPMENT_APP_PATH"] !== undefined &&
      process.env["CODEX_SWITCHER_PROTOCOL_SCHEME"] === "codex-switcher-dev"
        ? "codex-switcher-dev"
        : "codex-switcher",
  });
  const nativeAuthModeRef: { current?: NativeAuthModeManager } = {};
  const refresh = new RefreshCoordinator({
    repository,
    vault,
    client: createOAuthRefreshClient(),
    clock,
    ...(nativeCredentialOptions?.onRefreshTransitionBarrierStateChanged === undefined
      ? {}
      : {
          onTransitionBarrierStateChanged:
            nativeCredentialOptions.onRefreshTransitionBarrierStateChanged,
        }),
    // In manual mode an external Codex login may have moved since the last
    // observation. Do not rotate any saved token until automatic ownership is restored.
    mayRefresh: (id) =>
      nativeAuthModeRef.current?.isNativeManual() !== true &&
      nativeAuthModeRef.current?.ownsNativeRefreshToken(id) !== true,
  });
  const automaticSelectorRef: { current?: DesktopRouterAccountSelector } = {};
  const quotaRefresh = new QuotaRefreshCoordinator({
    enabled: features.quotaProbes,
    ...(nativeCredentialOptions?.onQuotaRefreshStateChanged === undefined
      ? {}
      : { onStateChanged: nativeCredentialOptions.onQuotaRefreshStateChanged }),
    repository,
    quotaSnapshots,
    vault,
    probe: createQuotaRefreshProbe(clock, features.quotaProbes),
    clock,
    beforeAutomaticCycle: async () => {
      if (nativeAuthModeRef.current?.isNativeManual()) await nativeAuthModeRef.current.status();
    },
    beforeCredentialRead: async (id) => {
      if (nativeAuthModeRef.current?.interfaceAccountId() === id) {
        await nativeAuthModeRef.current.synchronizeInterfaceCredential();
      } else if (
        nativeAuthModeRef.current?.isNativeManual() &&
        nativeAuthModeRef.current.ownsNativeRefreshToken(id)
      ) {
        // Manual native mode can adopt a Codex-rotated access token, but a
        // quota read must never rotate Codex's refresh token itself.
        const credential = await nativeAuthModeRef.current.interfaceCredential(id);
        if (credential === null) throw new Error("Native Codex credential is unavailable");
      }
    },
    onOutcome: (observation) => {
      nativeCredentialOptions?.onQuotaRefresh?.(observation);
      if (observation.outcome.status !== "refreshed" || observation.outcome.rateLimited) return;
      // The coordinator has persisted the result before publishing the
      // observation. Only a verified ready state may close the route circuit;
      // an HTTP 200 carrying exhausted quota stays excluded.
      void repository
        .findById(observation.accountId)
        .then((record) => {
          if (record?.entity.status === "ready") {
            automaticSelectorRef.current?.recordQuotaAvailable(observation.accountId);
          }
        })
        .catch(() => undefined);
    },
  });
  const background = new AccountBackgroundWorkController(
    repository,
    authorization,
    refresh,
    quotaRefresh,
  );
  const routerCredentials = new FreshAccountCredentialPort(
    vaultResult.vault,
    refresh,
    clock,
    undefined,
    {
      get: (id) =>
        nativeAuthModeRef.current?.interfaceCredential(id).catch(() => null) ??
        Promise.resolve(undefined),
    },
  );
  const modelCatalog = new DesktopAccountModelCatalog({
    accounts: repository,
    capabilities: modelCapabilities,
    credentials: routerCredentials,
    clock,
    localCachePath: path.join(electronApp.getPath("home"), ".codex", "models_cache.json"),
  });
  const nativeAuthMode = await NativeAuthModeManager.open({
    dataDirectory,
    codexHome: resolveCodexHome({
      platform: process.platform,
      homeDirectory: electronApp.getPath("home"),
      environment: process.env,
    }).codexHome,
    accounts: repository,
    quotaSnapshots,
    automaticPolicy,
    vault: vaultResult.vault,
    enrollment,
    onImported: async (id) => {
      await quotaRefresh.refresh(id, undefined, "native-import");
    },
    background,
    metadata,
    ensureFreshCredential: (id) =>
      routerCredentials.get(id, { trigger: "native-switch" }).then((value) => value !== null),
    ensureFreshNativeRestoreCredential: createNativeRestoreCredentialRefresher({
      nativeAuthMode: () => nativeAuthModeRef.current,
      refresh,
      credentials: routerCredentials,
    }),
    ...(nativeCredentialOptions?.onNativeAuthModeStep === undefined
      ? {}
      : { onDiagnosticStep: nativeCredentialOptions.onNativeAuthModeStep }),
  });
  nativeAuthModeRef.current = nativeAuthMode;
  const nativeAuthorizedCredentials =
    nativeCredentialOptions === undefined
      ? null
      : new NativeAuthorizedCredentialCoordinator({
          nativeAuthMode,
          desktopRestarter: nativeCredentialOptions.desktopRestarter,
        });
  const createInsights = (profileOnly: boolean) =>
    new AccountInsightsCoordinator(
      {
        get: async (id, signal) => {
          const credential = await routerCredentials.get(id, {
            trigger: "request",
            ...(signal === undefined ? {} : { signal }),
          });
          if (credential === null) throw new Error("Account insights require authentication");
          signal?.throwIfAborted();
          return probeCodexAccountInsights({
            accessToken: credential.accessToken,
            providerAccountId: credential.providerAccountId,
            profileOnly,
            ...(signal === undefined ? {} : { signal }),
          });
        },
      },
      clock,
    );
  const fullAccountInsights = createInsights(false);
  const accountTokenInsights = createInsights(true);
  const accountInsights = {
    get: fullAccountInsights.get.bind(fullAccountInsights),
    invalidate: (id: AccountId) => {
      fullAccountInsights.invalidate(id);
      accountTokenInsights.invalidate(id);
    },
  };
  const actions = new DesktopAccountActions({
    repository,
    quotaSnapshots,
    vault,
    authorization,
    enrollment,
    refresh,
    quotaRefresh,
    quotaReset: {
      consume: (input) => consumeCodexQuotaReset(input),
    },
    accountInsights,
    copyText: (value) => clipboard.writeText(value),
    withInactiveNativeCredentialMutation: (id, mutation) =>
      nativeAuthMode.withInactiveNativeCredentialMutation(id, mutation),
    onCredentialAuthorized: async (id) => {
      await nativeAuthorizedCredentials?.reconcile(id);
    },
    ...(nativeCredentialOptions?.onAuthorizationSessionError === undefined
      ? {}
      : { onAuthorizationSessionError: nativeCredentialOptions.onAuthorizationSessionError }),
    clock,
    ...(credentialImportOptions === undefined
      ? {}
      : { selectCredentialFile: credentialImportOptions.selectFile }),
    ...(credentialImportOptions?.confirmReplacement === undefined
      ? {}
      : { confirmCredentialReplacement: credentialImportOptions.confirmReplacement }),
  });
  const routingActions = new DesktopRoutingActions({
    accounts: repository,
    manualPins: repository,
    automaticPolicy,
    clock,
  });
  const automaticPoolModel = new AutomaticPoolModelContext();
  const automaticSelector = new DesktopRouterAccountSelector(
    repository,
    repository,
    quotaSnapshots,
    automaticPolicy,
    routingEvents,
    clock,
    modelCatalog,
    features.quotaProbes ? (failure) => quotaRefresh.recordUpstreamFailure(failure) : undefined,
    (model) => automaticPoolModel.observe(model),
    () => nativeAuthModeRef.current?.interfaceAccountId() ?? null,
  );
  automaticSelectorRef.current = automaticSelector;
  const sessionSelector = new SessionAffinitySelector({
    store: new SessionAffinityStore(),
    eligibleAccounts: {
      resolveEligible: (accountId, input) =>
        automaticSelector.select({ ...input, oneRunAccountId: accountId }),
    },
    fallback: automaticSelector,
  });
  let backgroundMaintenanceStarted = false;
  return {
    refreshQuotasOnFocus: async () => {
      await quotaRefresh.refreshOnFocus();
    },
    startBackgroundMaintenance: () => {
      if (backgroundMaintenanceStarted) return;
      backgroundMaintenanceStarted = true;
      usageHistory.startAutomaticMaintenance();
    },
    actions,
    routingActions,
    usageActions: new DesktopUsageActions(
      routingUsage,
      tokenUsage,
      usageHistory,
      {
        accounts: repository,
        insights: accountTokenInsights,
        clock,
      },
      usageReader,
    ),
    resetNotificationSource: new MetadataResetNotificationSource(repository, quotaSnapshots),
    accountSwitchNotificationSource: new RoutingHistoryAccountSwitchSource(routingHistory),
    nativeAuthMode,
    refreshTransitionBarrierState: () => refresh.transitionBarrierState,
    automaticPoolQuota: new RepositoryAutomaticPoolQuotaProjectionSource({
      accounts: repository,
      manualPins: repository,
      quotaSnapshots,
      automaticPolicy,
      clock,
      modelContext: automaticPoolModel,
      modelAccess: modelCatalog,
    }),
    routerPorts: {
      continuationFenceReader: new SqliteContinuationDenyFenceReader(database),
      selector: sessionSelector,
      credentials: routerCredentials,
      events: routingEvents,
      tokenUsage,
      routedQuota: new RoutedQuotaObserver(quotaSnapshots),
      modelCatalog,
      retryPolicy: async () => {
        const policy = await automaticPolicy.get();
        return {
          retryTransientErrors: policy.retryTransientErrors ?? true,
          retryCapacityErrors: policy.retryCapacityErrors ?? true,
          maxAttempts: policy.maxRetryAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS,
          maxAttemptsPerAccount:
            policy.maxRetryAttemptsPerAccount ?? DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
          recoveryTimeoutMs: policy.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS,
          retryIntervalMs: policy.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS,
          poolRetryIntervalMs: policy.poolRetryIntervalMs ?? DEFAULT_POOL_RETRY_INTERVAL_MS,
        };
      },
      responseAnchors: new DesktopResponseAnchorOwnership(runtimeSessions, clock),
    },
    dataDirectory,
    storageDiagnostics: {
      databaseSchemaVersion: database.schemaVersion,
      vaultSchemaVersion: VAULT_SCHEMA_VERSION,
    },
    lifecycle: new AccountRuntimeLifecycle(
      authorization,
      metadata,
      background,
      nativeAuthMode,
      usageHistory,
      vaultResult.vault,
      database,
      routerCredentials,
      automaticSelector,
      modelCatalog,
      [fullAccountInsights, accountTokenInsights],
      usageReader,
    ),
  };
}
