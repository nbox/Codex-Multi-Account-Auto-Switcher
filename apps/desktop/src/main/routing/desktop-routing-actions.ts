import {
  accountId,
  EntityNotFoundError,
  type AccountRepository,
  type AutomaticRoutingPolicyRepository,
  type AutomaticRoutingStrategy,
  type Clock,
  type ManualPinRepository,
  DEFAULT_MAX_RETRY_ATTEMPTS,
  DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  DEFAULT_RECOVERY_TIMEOUT_MS,
  DEFAULT_RETRY_INTERVAL_MS,
  DEFAULT_POOL_RETRY_INTERVAL_MS,
} from "@codex-switcher/core";
import {
  IPC_API_VERSION,
  type AutomaticRoutingPreferences,
  type RoutingStatusResponse,
} from "@codex-switcher/shared-ipc";
import type { RoutingActions } from "./ipc-routing-service.js";

export interface DesktopRoutingActionsOptions {
  readonly accounts: AccountRepository;
  readonly manualPins: ManualPinRepository;
  readonly automaticPolicy?: AutomaticRoutingPolicyRepository;
  readonly clock: Clock;
}

export class DesktopRoutingActions implements RoutingActions {
  public constructor(private readonly options: DesktopRoutingActionsOptions) {}

  public async status(): Promise<RoutingStatusResponse> {
    const [globalPinAccountId, automaticPolicy] = await Promise.all([
      this.options.manualPins.getGlobalManualPin(),
      this.options.automaticPolicy?.get() ??
        Promise.resolve({
          strategy: "active-first" as const,
          activeAccountId: null,
          roundRobinCursorAccountId: null,
          accountPoolMode: "compatible" as const,
          customAccountIds: [],
          requireModelCompatibility: true,
          retryTransientErrors: true,
          retryCapacityErrors: true,
          maxRetryAttempts: DEFAULT_MAX_RETRY_ATTEMPTS,
          maxRetryAttemptsPerAccount: DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
          recoveryTimeoutMs: DEFAULT_RECOVERY_TIMEOUT_MS,
          retryIntervalMs: DEFAULT_RETRY_INTERVAL_MS,
          poolRetryIntervalMs: DEFAULT_POOL_RETRY_INTERVAL_MS,
          updatedAt: "1970-01-01T00:00:00.000Z",
        }),
    ]);
    return {
      apiVersion: IPC_API_VERSION,
      mode: globalPinAccountId === null ? "automatic" : "manual",
      globalPinAccountId,
      automaticStrategy: automaticPolicy.strategy,
      activeAccountId: automaticPolicy.activeAccountId,
      accountPoolMode: automaticPolicy.accountPoolMode ?? "compatible",
      customAccountIds: [...(automaticPolicy.customAccountIds ?? [])],
      requireModelCompatibility: automaticPolicy.requireModelCompatibility ?? true,
      retryTransientErrors: automaticPolicy.retryTransientErrors ?? true,
      retryCapacityErrors: automaticPolicy.retryCapacityErrors ?? true,
      maxRetryAttempts: automaticPolicy.maxRetryAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS,
      maxRetryAttemptsPerAccount:
        automaticPolicy.maxRetryAttemptsPerAccount ?? DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
      recoveryTimeoutMs: automaticPolicy.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS,
      retryIntervalMs: automaticPolicy.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS,
      poolRetryIntervalMs: automaticPolicy.poolRetryIntervalMs ?? DEFAULT_POOL_RETRY_INTERVAL_MS,
    };
  }

  public async setGlobalPin(rawAccountId: string): Promise<RoutingStatusResponse> {
    const id = accountId(rawAccountId);
    if ((await this.options.accounts.findById(id)) === null) {
      throw new EntityNotFoundError("Account");
    }
    await this.options.manualPins.setGlobalManualPin(id, this.options.clock.now().toISOString());
    return this.status();
  }

  public async clearGlobalPin(): Promise<RoutingStatusResponse> {
    await this.options.manualPins.setGlobalManualPin(null, this.options.clock.now().toISOString());
    return this.status();
  }

  public async setAutomaticStrategy(
    strategy: AutomaticRoutingStrategy,
  ): Promise<RoutingStatusResponse> {
    if (this.options.automaticPolicy === undefined) {
      throw new Error("Automatic routing policy repository is unavailable");
    }
    const current = await this.options.automaticPolicy.get();
    await this.options.automaticPolicy.save({
      ...current,
      accountPoolMode: current.accountPoolMode ?? "compatible",
      customAccountIds: current.customAccountIds ?? [],
      requireModelCompatibility: current.requireModelCompatibility ?? true,
      retryTransientErrors: current.retryTransientErrors ?? true,
      retryCapacityErrors: current.retryCapacityErrors ?? true,
      maxRetryAttempts: current.maxRetryAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS,
      maxRetryAttemptsPerAccount:
        current.maxRetryAttemptsPerAccount ?? DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
      recoveryTimeoutMs: current.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS,
      retryIntervalMs: current.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS,
      poolRetryIntervalMs: current.poolRetryIntervalMs ?? DEFAULT_POOL_RETRY_INTERVAL_MS,
      strategy,
      roundRobinCursorAccountId:
        strategy === "round-robin" ? current.roundRobinCursorAccountId : null,
      updatedAt: this.options.clock.now().toISOString(),
    });
    return this.status();
  }

  public async setAutomaticPreferences(
    preferences: AutomaticRoutingPreferences,
  ): Promise<RoutingStatusResponse> {
    if (this.options.automaticPolicy === undefined) {
      throw new Error("Automatic routing policy repository is unavailable");
    }
    const current = await this.options.automaticPolicy.get();
    const knownAccounts = new Set(
      (await this.options.accounts.list()).map(({ entity }) => entity.id),
    );
    const customAccountIds = preferences.customAccountIds.map(accountId);
    if (customAccountIds.some((id) => !knownAccounts.has(id))) {
      throw new EntityNotFoundError("Account");
    }
    await this.options.automaticPolicy.save({
      ...current,
      accountPoolMode: preferences.accountPoolMode,
      customAccountIds,
      requireModelCompatibility: preferences.requireModelCompatibility,
      retryTransientErrors: preferences.retryTransientErrors,
      retryCapacityErrors: preferences.retryCapacityErrors,
      maxRetryAttempts: preferences.maxRetryAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS,
      maxRetryAttemptsPerAccount:
        preferences.maxRetryAttemptsPerAccount ?? DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
      recoveryTimeoutMs: preferences.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS,
      retryIntervalMs: preferences.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS,
      poolRetryIntervalMs: preferences.poolRetryIntervalMs ?? DEFAULT_POOL_RETRY_INTERVAL_MS,
      updatedAt: this.options.clock.now().toISOString(),
    });
    return this.status();
  }
}
