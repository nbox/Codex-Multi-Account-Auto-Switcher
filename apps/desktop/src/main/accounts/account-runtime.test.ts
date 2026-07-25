import { accountId, type Clock } from "@codex-switcher/core";
import { describe, expect, it } from "vitest";

import { createQuotaRefreshProbe } from "./account-runtime.js";

describe("account runtime protocol features", () => {
  it("disables the fragile quota endpoint without touching a credential", async () => {
    const clock: Clock = { now: () => new Date("2026-07-23T00:00:00.000Z") };
    const probe = createQuotaRefreshProbe(clock, false);

    await expect(
      probe.probe({
        accountId: accountId("00000000-0000-4000-8000-000000000741"),
        providerAccountId: "provider-account",
        accessToken: "must-not-be-sent",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      kind: "no-data",
      message: "Quota probing is disabled by the compatibility feature profile",
    });
  });
});
