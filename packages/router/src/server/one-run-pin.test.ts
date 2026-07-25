import { describe, expect, it, vi } from "vitest";

import { accountId } from "@codex-switcher/core";

import { resolveOneRunAccountPin } from "./one-run-pin.js";

const RUN_TOKEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ACCOUNT_ID = accountId("11111111-1111-4111-8111-111111111111");

describe("resolveOneRunAccountPin", () => {
  it("distinguishes absent, invalid and resolved run tokens", async () => {
    const resolve = vi.fn().mockReturnValue(ACCOUNT_ID);
    const resolver = { resolve };

    await expect(resolveOneRunAccountPin(undefined, resolver)).resolves.toEqual({
      status: "absent",
    });
    await expect(resolveOneRunAccountPin(RUN_TOKEN, resolver)).resolves.toEqual({
      status: "resolved",
      accountId: ACCOUNT_ID,
    });
    await expect(resolveOneRunAccountPin("invalid", resolver)).resolves.toEqual({
      status: "invalid",
    });
    await expect(resolveOneRunAccountPin([RUN_TOKEN], resolver)).resolves.toEqual({
      status: "invalid",
    });
    await expect(resolveOneRunAccountPin(RUN_TOKEN, undefined)).resolves.toEqual({
      status: "invalid",
    });
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the resolver rejects or no longer owns the run", async () => {
    await expect(resolveOneRunAccountPin(RUN_TOKEN, { resolve: () => null })).resolves.toEqual({
      status: "invalid",
    });
    await expect(
      resolveOneRunAccountPin(RUN_TOKEN, {
        resolve: () => Promise.reject(new Error("unavailable")),
      }),
    ).resolves.toEqual({ status: "invalid" });
  });
});
