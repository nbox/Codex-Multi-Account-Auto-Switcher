import { accountId, type RoutingUsageRepository } from "@codex-switcher/core";
import { describe, expect, it } from "vitest";

import { DesktopUsageActions } from "./desktop-usage-actions.js";

const ACCOUNT_A = accountId("11111111-1111-4111-8111-111111111111");
const ACCOUNT_B = accountId("22222222-2222-4222-8222-222222222222");
describe("DesktopUsageActions", () => {
  it("aggregates secret-free request outcomes and account switches", async () => {
    const routingUsage: RoutingUsageRepository = {
      summarize: () =>
        Promise.resolve({
          observedEventCount: 5,
          requestCount: 2,
          completedCount: 1,
          failedCount: 1,
          switchedRequestCount: 1,
          activeAccountSwitchCount: 1,
          accounts: [
            {
              accountId: ACCOUNT_A,
              requestCount: 1,
              completedCount: 1,
              failedCount: 0,
            },
            {
              accountId: ACCOUNT_B,
              requestCount: 1,
              completedCount: 0,
              failedCount: 1,
            },
          ],
          days: [
            {
              date: "2026-07-23",
              requestCount: 2,
              completedCount: 1,
              failedCount: 1,
              switchedRequestCount: 1,
              activeAccountSwitchCount: 1,
            },
          ],
        }),
    };

    const result = await new DesktopUsageActions(routingUsage).summary();
    expect(result).toMatchObject({
      requestCount: 2,
      completedCount: 1,
      failedCount: 1,
      switchedRequestCount: 1,
      activeAccountSwitchCount: 1,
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
        activeAccountSwitchCount: 1,
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/credential|authorization/iu);
  });
});
