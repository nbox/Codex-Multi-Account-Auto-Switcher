import {
  accountId,
  requestId,
  type RoutingEvent,
  type RoutingHistoryRepository,
} from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import { DesktopUsageActions } from "./desktop-usage-actions.js";

const ACCOUNT_A = accountId("11111111-1111-4111-8111-111111111111");
const ACCOUNT_B = accountId("22222222-2222-4222-8222-222222222222");
const REQUEST_A = "00000000-0000-4000-8000-000000000081";
const REQUEST_B = "00000000-0000-4000-8000-000000000082";

function event(request: string, kind: RoutingEvent["kind"], account = ACCOUNT_A): RoutingEvent {
  return {
    requestId: requestId(request),
    kind,
    accountId: account,
    occurredAt: "2026-07-23T00:00:00.000Z",
  };
}

describe("DesktopUsageActions", () => {
  it("aggregates secret-free request outcomes and account switches", async () => {
    const events = [
      event(REQUEST_A, "account-selected"),
      event(REQUEST_A, "request-completed"),
      event(REQUEST_B, "account-selected"),
      event(REQUEST_B, "account-selected", ACCOUNT_B),
      event(REQUEST_B, "request-failed", ACCOUNT_B),
    ];
    const history: RoutingHistoryRepository = {
      appendDecision: vi.fn(),
      appendEvent: vi.fn(),
      listEvents: vi.fn().mockResolvedValue([]),
      listRecentEvents: vi.fn().mockResolvedValue(events),
    };

    const result = await new DesktopUsageActions(history).summary();
    expect(result).toMatchObject({
      requestCount: 2,
      completedCount: 1,
      failedCount: 1,
      switchedRequestCount: 1,
    });
    expect(result.accounts).toEqual([
      { accountId: ACCOUNT_A, requestCount: 1, completedCount: 1, failedCount: 0 },
      { accountId: ACCOUNT_B, requestCount: 1, completedCount: 0, failedCount: 1 },
    ]);
    expect(result.timeline).toEqual([
      {
        date: "2026-07-23",
        requestCount: 2,
        completedCount: 1,
        failedCount: 1,
        switchedRequestCount: 1,
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/token|credential|authorization/iu);
  });
});
