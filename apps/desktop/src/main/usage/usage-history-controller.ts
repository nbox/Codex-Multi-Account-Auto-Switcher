import type { RoutingEvent } from "@codex-switcher/core";
import type {
  SqliteUsageHistoryMaintenance,
  UsageHistoryMaintenanceResult,
  UsageHistoryStorageStatus,
} from "@codex-switcher/storage";

import type { UsageHistoryPreferencesStore } from "./usage-history-preferences-store.js";

const TERMINAL_EVENTS = new Set<RoutingEvent["kind"]>([
  "request-completed",
  "request-cancelled",
  "request-interrupted",
  "request-failed",
]);
const DEFAULT_REQUESTS_PER_CHECK = 128;

export interface UsageHistoryControllerOptions {
  readonly requestsPerCheck?: number;
  readonly onAutomaticMaintenanceError?: (error: Error) => void;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error("Usage history maintenance failed");
}

export class UsageHistoryController {
  #terminalRequestCount = 0;
  #automaticMaintenance: Promise<void> | null = null;
  #automaticMaintenancePending = false;
  readonly #requestsPerCheck: number;
  readonly #onAutomaticMaintenanceError: (error: Error) => void;

  public constructor(
    private readonly maintenance: SqliteUsageHistoryMaintenance,
    private readonly preferences: UsageHistoryPreferencesStore,
    options: UsageHistoryControllerOptions = {},
  ) {
    const requestsPerCheck = options.requestsPerCheck ?? DEFAULT_REQUESTS_PER_CHECK;
    if (
      !Number.isSafeInteger(requestsPerCheck) ||
      requestsPerCheck < 1 ||
      requestsPerCheck > 10_000
    ) {
      throw new TypeError("Usage retention check interval is invalid");
    }
    this.#requestsPerCheck = requestsPerCheck;
    this.#onAutomaticMaintenanceError = options.onAutomaticMaintenanceError ?? (() => undefined);
  }

  public inspect(): Promise<UsageHistoryStorageStatus> {
    return this.maintenance.inspect(this.preferences.readBudgetBytes());
  }

  public budgetBytes(): number {
    return this.preferences.readBudgetBytes();
  }

  public clear(): Promise<UsageHistoryMaintenanceResult> {
    return this.maintenance.clear(this.preferences.readBudgetBytes());
  }

  public async setBudgetBytes(value: number): Promise<UsageHistoryStorageStatus> {
    const result = await this.maintenance.enforceBudget(value);
    await this.preferences.writeBudgetBytes(value);
    return result.after;
  }

  public startAutomaticMaintenance(): void {
    this.#scheduleAutomaticMaintenance();
  }

  public observePersistedEvent(event: RoutingEvent): void {
    if (!TERMINAL_EVENTS.has(event.kind)) return;
    this.#terminalRequestCount += 1;
    if (this.#terminalRequestCount < this.#requestsPerCheck) return;
    this.#terminalRequestCount = 0;
    this.#scheduleAutomaticMaintenance();
  }

  #scheduleAutomaticMaintenance(): void {
    if (this.#automaticMaintenance !== null) {
      this.#automaticMaintenancePending = true;
      return;
    }
    this.#automaticMaintenance = this.maintenance
      .enforceBudget(this.preferences.readBudgetBytes())
      .then(() => undefined)
      .catch((error: unknown) => {
        this.#onAutomaticMaintenanceError(asError(error));
      })
      .finally(() => {
        this.#automaticMaintenance = null;
        if (this.#automaticMaintenancePending) {
          this.#automaticMaintenancePending = false;
          this.#scheduleAutomaticMaintenance();
        }
      });
  }
}
