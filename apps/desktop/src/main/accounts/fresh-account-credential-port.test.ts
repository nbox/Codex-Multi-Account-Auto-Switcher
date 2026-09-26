import { accountId, type Clock } from "@codex-switcher/core";
import type { CredentialVault, OAuthCredentialSecret } from "@codex-switcher/storage";
import { describe, expect, it, vi } from "vitest";

import { FreshAccountCredentialPort } from "./fresh-account-credential-port.js";

const ACCOUNT_ID = accountId("00000000-0000-4000-8000-000000000781");
const clock: Clock = { now: () => new Date("2026-08-04T00:00:00.000Z") };

function credential(
  accessToken: string,
  expiresAt: string,
  tokenVersion = 1,
): OAuthCredentialSecret {
  return {
    accessToken,
    refreshToken: "refresh-token",
    expiresAt,
    accountId: "provider-account",
    tokenVersion,
  };
}

function vaultWith(initial: OAuthCredentialSecret): {
  readonly vault: CredentialVault;
  readonly values: Map<string, OAuthCredentialSecret>;
} {
  const values = new Map<string, OAuthCredentialSecret>([[ACCOUNT_ID, initial]]);
  return {
    values,
    vault: {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      putIfUnchanged: (id, expected, value) => {
        const current = values.get(id);
        if (current === undefined || JSON.stringify(current) !== JSON.stringify(expected)) {
          return Promise.resolve(false);
        }
        values.set(id, value);
        return Promise.resolve(true);
      },
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    },
  };
}

describe("FreshAccountCredentialPort", () => {
  it("returns a healthy credential without an unnecessary refresh", async () => {
    const state = vaultWith(credential("access-current", "2026-08-04T01:00:00.000Z"));
    const refresh = vi.fn();
    const port = new FreshAccountCredentialPort(state.vault, { refresh }, clock);

    await expect(port.get(ACCOUNT_ID)).resolves.toEqual({
      accessToken: "access-current",
      providerAccountId: "provider-account",
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("awaits refresh and reloads the rotated credential before routing", async () => {
    const state = vaultWith(credential("access-expiring", "2026-08-04T00:01:00.000Z"));
    const refresh = vi.fn(() => {
      state.values.set(ACCOUNT_ID, credential("access-fresh", "2026-08-04T01:00:00.000Z", 2));
      return Promise.resolve({
        accountId: ACCOUNT_ID,
        status: "refreshed" as const,
        accessToken: "access-fresh",
        expiresAt: "2026-08-04T01:00:00.000Z",
        attempts: 1,
        refreshTokenRotated: true,
      });
    });
    const port = new FreshAccountCredentialPort(state.vault, { refresh }, clock);

    await expect(port.get(ACCOUNT_ID, { trigger: "request" })).resolves.toMatchObject({
      accessToken: "access-fresh",
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("does not retry a rejected upstream request with the same token", async () => {
    const state = vaultWith(credential("access-rejected", "2026-08-04T01:00:00.000Z"));
    const refresh = vi.fn().mockResolvedValue({
      accountId: ACCOUNT_ID,
      status: "retry-scheduled",
      attempts: 1,
      reason: "ambiguous-refresh-outcome",
    });
    const port = new FreshAccountCredentialPort(state.vault, { refresh }, clock);

    await expect(
      port.get(ACCOUNT_ID, { forceRefresh: true, trigger: "upstream-unauthorized" }),
    ).resolves.toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("reads the Codex-owned interface token without rotating or replaying it after 401", async () => {
    const state = vaultWith(credential("stale-vault-token", "2026-08-04T00:01:00.000Z"));
    const refresh = vi.fn();
    const native = vi.fn().mockResolvedValue({
      accessToken: "native-token",
      providerAccountId: "native-provider-account",
    });
    const port = new FreshAccountCredentialPort(state.vault, { refresh }, clock, undefined, {
      get: native,
    });

    await expect(port.get(ACCOUNT_ID)).resolves.toEqual({
      accessToken: "native-token",
      providerAccountId: "native-provider-account",
    });
    await expect(port.get(ACCOUNT_ID, { forceRefresh: true })).resolves.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});
