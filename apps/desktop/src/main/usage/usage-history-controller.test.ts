import { requestId, type RoutingEvent } from "@codex-switcher/core";
import type {
  SqliteUsageHistoryMaintenance,
  UsageHistoryMaintenanceResult,
  UsageHistoryStorageStatus,
} from "@codex-switcher/storage";
import { describe, expect, it, vi } from "vitest";

import type { UsageHistoryPreferencesStore } from "./usage-history-preferences-store.js";
import { UsageHistoryController } from "./usage-history-controller.js";

const STATUS: UsageHistoryStorageStatus = {
  budgetBytes: 100 * 1024 * 1024,
  usedBytes: 10,
  oldestRetainedAt: null,
  eventCount: 0,
  requestCount: 0,
  tokenRecordCount: 0,
};
const RESULT: UsageHistoryMaintenanceResult = {
  before: STATUS,
  after: STATUS,
  deletedRequestCount: 0,
  deletedEventCount: 0,
  deletedDecisionCount: 0,
  deletedTokenRecordCount: 0,
};

function event(kind: RoutingEvent["kind"]): RoutingEvent {
  return {
    requestId: requestId("00000000-0000-4000-8000-000000000001"),
    kind,
    occurredAt: "2026-07-28T10:00:00.000Z",
  };
}

function setup() {
  let budget = STATUS.budgetBytes;
  const clear = vi.fn<SqliteUsageHistoryMaintenance["clear"]>().mockResolvedValue(RESULT);
  const enforceBudget = vi
    .fn<SqliteUsageHistoryMaintenance["enforceBudget"]>()
    .mockResolvedValue(RESULT);
  const inspect = vi.fn<SqliteUsageHistoryMaintenance["inspect"]>().mockResolvedValue(STATUS);
  const maintenance = {
    clear,
    enforceBudget,
    inspect,
  } as unknown as SqliteUsageHistoryMaintenance;
  const writeBudgetBytes = vi.fn<UsageHistoryPreferencesStore["writeBudgetBytes"]>((value) => {
    budget = value;
    return Promise.resolve();
  });
  const preferences: UsageHistoryPreferencesStore = {
    readBudgetBytes: () => budget,
    writeBudgetBytes,
  };
  return { clear, enforceBudget, inspect, maintenance, preferences, writeBudgetBytes };
}

describe("UsageHistoryController", () => {
  it("checks retention at startup and after a bounded terminal-request interval", async () => {
    const { enforceBudget, maintenance, preferences } = setup();
    const controller = new UsageHistoryController(maintenance, preferences, {
      requestsPerCheck: 2,
    });

    controller.startAutomaticMaintenance();
    await vi.waitFor(() => expect(enforceBudget).toHaveBeenCalledTimes(1));

    controller.observePersistedEvent(event("request-accepted"));
    controller.observePersistedEvent(event("request-completed"));
    expect(enforceBudget).toHaveBeenCalledTimes(1);
    controller.observePersistedEvent(event("request-failed"));
    await vi.waitFor(() => expect(enforceBudget).toHaveBeenCalledTimes(2));
  });

  it("applies retention before persisting a smaller budget", async () => {
    const { enforceBudget, maintenance, preferences, writeBudgetBytes } = setup();
    const controller = new UsageHistoryController(maintenance, preferences);

    await controller.setBudgetBytes(50 * 1024 * 1024);

    expect(enforceBudget).toHaveBeenCalledWith(50 * 1024 * 1024);
    expect(writeBudgetBytes).toHaveBeenCalledWith(50 * 1024 * 1024);
  });

  it("isolates automatic maintenance failures but exposes explicit operation failures", async () => {
    const { clear, enforceBudget, maintenance, preferences } = setup();
    const error = new Error("dbstat unavailable");
    enforceBudget.mockRejectedValueOnce(error);
    clear.mockRejectedValueOnce(error);
    const onError = vi.fn();
    const controller = new UsageHistoryController(maintenance, preferences, {
      onAutomaticMaintenanceError: onError,
    });

    controller.startAutomaticMaintenance();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(error));
    await expect(controller.clear()).rejects.toThrow("dbstat unavailable");
  });
});
