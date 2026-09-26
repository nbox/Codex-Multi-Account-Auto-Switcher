import { RefreshCoordinator, type OAuthCredentialVaultPort } from "@codex-switcher/auth";
import {
  accountId,
  type AccountRepository,
  type Clock,
  type ManagedAccount,
} from "@codex-switcher/core";
import type { CredentialVault, OAuthCredentialSecret } from "@codex-switcher/storage";
import { describe, expect, it, vi } from "vitest";

import { createNativeRestoreCredentialRefresher } from "./account-runtime.js";
import { FreshAccountCredentialPort } from "./fresh-account-credential-port.js";
import type { NativeAuthModeStatus } from "../integration/native-auth-mode.js";

const INACTIVE = accountId("00000000-0000-4000-8000-000000000741");
const NATIVE = accountId("00000000-0000-4000-8000-000000000742");
const clock: Clock = { now: () => new Date("2026-07-26T00:00:00.000Z") };

function account(id: typeof INACTIVE): ManagedAccount {
  return {
    id,
    email: `${id}@example.com`,
    normalizedEmail: `${id}@example.com`,
    status: "ready",
    enabled: true,
    manuallyPinned: false,
    routingPriority: 3,
    createdAt: clock.now().toISOString(),
    updatedAt: clock.now().toISOString(),
  };
}

function credential(id: string, suffix: string): OAuthCredentialSecret {
  return {
    accessToken: `access-${suffix}`,
    refreshToken: `refresh-${suffix}`,
    accountId: id,
    expiresAt: "2026-07-25T00:00:00.000Z",
    tokenVersion: 1,
  };
}

describe("native restore refresh admission", () => {
  it("refreshes only a confirmed inactive original account and closes admission afterward", async () => {
    const records = new Map([
      [INACTIVE, { entity: account(INACTIVE), revision: 1 }],
      [NATIVE, { entity: account(NATIVE), revision: 1 }],
    ]);
    const repository: AccountRepository = {
      list: () => Promise.resolve([...records.values()]),
      findById: (id) => Promise.resolve(records.get(id) ?? null),
      findByNormalizedEmail: () => Promise.resolve(null),
      create: () => Promise.reject(new Error("not used")),
      update: (entity, revision) => {
        const next = { entity, revision: revision + 1 };
        records.set(entity.id, next);
        return Promise.resolve(next);
      },
      remove: () => Promise.resolve(false),
    };
    const values = new Map([
      [INACTIVE, credential("provider-inactive", "expired")],
      [NATIVE, credential("provider-native", "native")],
    ]);
    const vault: CredentialVault = {
      has: (id) => values.has(id),
      get: (id) => Promise.resolve(values.get(id) ?? null),
      put: (id, value) => {
        values.set(id, value);
        return Promise.resolve();
      },
      putIfUnchanged: () => Promise.reject(new Error("not used")),
      remove: (id) => Promise.resolve(values.delete(id)),
      close: () => Promise.resolve(),
    };
    const providerRefresh = vi.fn((token: string) =>
      Promise.resolve({
        accessToken: `new-${token}`,
        refreshToken: `${token}-rotated`,
        expiresInSeconds: 3600,
      }),
    );
    const refreshVault: OAuthCredentialVaultPort = {
      get: async (id) => {
        const value = await vault.get(id);
        return value?.refreshToken === undefined || value.expiresAt === undefined
          ? null
          : { ...value, refreshToken: value.refreshToken, expiresAt: value.expiresAt };
      },
      put: (id, value) => vault.put(id, value),
      remove: (id) => vault.remove(id),
    };
    const refresh = new RefreshCoordinator({
      repository,
      vault: refreshVault,
      client: { refresh: providerRefresh },
      clock,
      mayRefresh: () => false,
    });
    const credentials = new FreshAccountCredentialPort(vault, refresh, clock);
    let status: NativeAuthModeStatus = {
      mode: "native-manual",
      activeAccountId: NATIVE,
      observedAccount: {
        state: "matched",
        accountId: NATIVE,
        displayName: null,
        email: null,
        importAvailable: false,
      },
      available: true,
      errorCode: null,
    };
    const nativeCredential = vi.fn((id: typeof NATIVE) =>
      Promise.resolve(
        id === NATIVE
          ? { accessToken: "native-access", providerAccountId: "provider-native" }
          : undefined,
      ),
    );
    const ensureFresh = createNativeRestoreCredentialRefresher({
      nativeAuthMode: () => ({
        status: () => Promise.resolve(status),
        interfaceCredential: nativeCredential,
      }),
      refresh,
      credentials,
    });

    await expect(ensureFresh(INACTIVE)).resolves.toBe(true);
    expect(providerRefresh).toHaveBeenCalledExactlyOnceWith(
      "refresh-expired",
      expect.any(AbortSignal),
    );
    expect(values.get(INACTIVE)?.refreshToken).toBe("refresh-expired-rotated");
    expect(values.get(NATIVE)?.refreshToken).toBe("refresh-native");
    await expect(refresh.refresh(INACTIVE)).resolves.toMatchObject({
      status: "cancelled",
      reason: "native-codex-owned",
    });
    await expect(ensureFresh(NATIVE)).resolves.toBe(true);
    expect(nativeCredential).toHaveBeenCalledExactlyOnceWith(NATIVE);
    expect(providerRefresh).toHaveBeenCalledTimes(1);
    status = {
      ...status,
      observedAccount: {
        state: "unmanaged",
        accountId: null,
        displayName: null,
        email: null,
        importAvailable: false,
      },
    };
    await expect(ensureFresh(INACTIVE)).rejects.toMatchObject({ code: "native-auth-drift" });
    status = { ...status, available: false, errorCode: "native-auth-drift" };
    await expect(ensureFresh(INACTIVE)).rejects.toMatchObject({ code: "native-auth-drift" });
    expect(providerRefresh).toHaveBeenCalledTimes(1);
    await refresh.dispose();
  });
});
