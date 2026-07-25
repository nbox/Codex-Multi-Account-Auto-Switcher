import {
  accountId,
  requestId,
  type RoutingEvent,
  type RoutingHistoryRepository,
} from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import {
  AccountSwitchNotificationService,
  RoutingHistoryAccountSwitchSource,
  type AccountSwitchNotificationCandidate,
} from "./account-switch-notification-service.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000091");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000092");
const REQUEST = requestId("00000000-0000-4000-8000-000000000093");
const PREVIOUS_REQUEST = requestId("00000000-0000-4000-8000-000000000094");

const switched: AccountSwitchNotificationCandidate = {
  requestId: REQUEST,
  occurredAt: "2026-07-23T10:00:00.000Z",
};

describe("AccountSwitchNotificationService", () => {
  it("deduplicates switch notifications and honors quiet mode", async () => {
    const source = { listAccountSwitches: vi.fn().mockResolvedValue([switched]) };
    const sink = { show: vi.fn() };
    const service = new AccountSwitchNotificationService({
      source,
      sink,
      quietMode: true,
      pollIntervalMs: 60_000,
    });
    await service.checkNow();
    expect(sink.show).not.toHaveBeenCalled();
    service.setQuietMode(false);
    await service.checkNow();
    expect(sink.show).not.toHaveBeenCalled();
    source.listAccountSwitches.mockResolvedValueOnce([]).mockResolvedValueOnce([switched]);
    await service.checkNow();
    await service.checkNow();
    expect(sink.show).toHaveBeenCalledTimes(1);
    expect(sink.show).toHaveBeenCalledWith({
      title: "Account switched",
      body: "Codex switched accounts at a safe request boundary.",
    });
  });
});

describe("RoutingHistoryAccountSwitchSource", () => {
  it("returns only terminal requests that used more than one account", async () => {
    const base: RoutingEvent = {
      requestId: REQUEST,
      kind: "account-selected",
      accountId: ACCOUNT_A,
      occurredAt: "2026-07-23T10:00:00.000Z",
    };
    const history: RoutingHistoryRepository = {
      appendDecision: vi.fn(),
      appendEvent: vi.fn(),
      listEvents: vi.fn().mockResolvedValue([]),
      listRecentEvents: vi
        .fn()
        .mockResolvedValue([
          base,
          { ...base, accountId: ACCOUNT_B, kind: "account-selected" },
          { ...base, accountId: ACCOUNT_B, kind: "request-completed" },
        ]),
    };
    await expect(
      new RoutingHistoryAccountSwitchSource(history).listAccountSwitches(),
    ).resolves.toEqual([switched]);
  });

  it("detects an account change between completed requests", async () => {
    const history: RoutingHistoryRepository = {
      appendDecision: vi.fn(),
      appendEvent: vi.fn(),
      listEvents: vi.fn().mockResolvedValue([]),
      listRecentEvents: vi.fn().mockResolvedValue([
        {
          requestId: PREVIOUS_REQUEST,
          kind: "request-completed",
          accountId: ACCOUNT_A,
          occurredAt: "2026-07-23T09:59:00.000Z",
        },
        {
          requestId: REQUEST,
          kind: "request-completed",
          accountId: ACCOUNT_B,
          occurredAt: switched.occurredAt,
        },
      ] satisfies readonly RoutingEvent[]),
    };

    await expect(
      new RoutingHistoryAccountSwitchSource(history).listAccountSwitches(),
    ).resolves.toEqual([switched]);
  });
});
