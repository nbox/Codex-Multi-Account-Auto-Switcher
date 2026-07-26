import {
  AccountAlreadyExistsError,
  accountId,
  type AccountId,
  type AccountRepository,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import type { OAuthIdentity } from "../identity/identity-extractor.js";
import type { OAuthBrowserPort } from "../oauth/browser-launch.js";
import type {
  OAuthCallbackDispatch,
  OAuthCallbackDispatcher,
} from "../oauth/node-callback-server.js";
import type { OAuthTokenCredential } from "../oauth/token-exchange.js";
import { AccountAuthorizationService } from "./account-authorization.js";
import {
  AccountEnrollmentService,
  type OAuthCredentialVaultPort,
  type OAuthStoredCredential,
} from "./account-enrollment.js";

const IDS = [
  accountId("00000000-0000-4000-8000-000000000021"),
  accountId("00000000-0000-4000-8000-000000000022"),
];

class MemoryRepository implements AccountRepository {
  readonly records = new Map<AccountId, VersionedEntity<ManagedAccount>>();

  list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([...this.records.values()]);
  }

  findById(id: AccountId): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }

  findByNormalizedEmail(email: string): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(
      [...this.records.values()].find((record) => record.entity.normalizedEmail === email) ?? null,
    );
  }

  create(account: ManagedAccount): Promise<VersionedEntity<ManagedAccount>> {
    if ([...this.records.values()].some((record) => record.entity.id === account.id)) {
      return Promise.reject(new AccountAlreadyExistsError());
    }
    const record = { entity: account, revision: 0 };
    this.records.set(account.id, record);
    return Promise.resolve(record);
  }

  update(
    account: ManagedAccount,
    expectedRevision: number,
  ): Promise<VersionedEntity<ManagedAccount>> {
    const current = this.records.get(account.id);
    if (current === undefined || current.revision !== expectedRevision) {
      return Promise.reject(new Error("revision conflict"));
    }
    const record = { entity: account, revision: expectedRevision + 1 };
    this.records.set(account.id, record);
    return Promise.resolve(record);
  }

  remove(id: AccountId): Promise<boolean> {
    return Promise.resolve(this.records.delete(id));
  }
}

class MemoryVault implements OAuthCredentialVaultPort {
  readonly records = new Map<AccountId, OAuthStoredCredential>();

  get(id: AccountId): Promise<OAuthStoredCredential | null> {
    return Promise.resolve(this.records.get(id) ?? null);
  }

  put(id: AccountId, credential: OAuthStoredCredential): Promise<void> {
    this.records.set(id, credential);
    return Promise.resolve();
  }

  remove(id: AccountId): Promise<boolean> {
    return Promise.resolve(this.records.delete(id));
  }
}

function identity(email: string, workspaceId: string): OAuthIdentity {
  return {
    claimsVerified: false,
    confidence: "high",
    email,
    normalizedEmail: email.toLowerCase(),
    providerAccountId: workspaceId,
    providerSubject: `subject-${workspaceId}`,
    source: "both",
    workspace: { id: workspaceId, source: "id-token" },
    workspaces: [],
  };
}

function credential(label: string): OAuthTokenCredential {
  return {
    accessToken: `access-${label}`,
    expiresInSeconds: 3_600,
    refreshToken: `refresh-${label}`,
  };
}

describe("AccountAuthorizationService", () => {
  it("routes two concurrent callbacks through one listener and enrolls both accounts", async () => {
    const browserUrls: string[] = [];
    let dispatch: OAuthCallbackDispatcher | undefined;
    let closeCount = 0;
    const browser: OAuthBrowserPort = {
      open: vi.fn((url: string) => {
        browserUrls.push(url);
        return Promise.resolve();
      }),
    };
    const callbackServer = {
      callbackUrl: "http://localhost:1455/auth/callback",
      result: new Promise<never>(() => undefined),
      close: vi.fn(() => {
        closeCount += 1;
        return Promise.resolve();
      }),
    };
    const startCallbackServer = vi.fn((nextDispatch: OAuthCallbackDispatcher) => {
      dispatch = nextDispatch;
      return Promise.resolve(callbackServer);
    });
    const repository = new MemoryRepository();
    const vault = new MemoryVault();
    let nextId = 0;
    const enrollment = new AccountEnrollmentService({
      accountIdFactory: () => IDS[nextId++] ?? IDS[0]!,
      clock: { now: () => new Date("2026-07-22T00:00:00.000Z") },
      repository,
      vault,
    });
    const service = new AccountAuthorizationService({
      browser,
      enrollment,
      startCallbackServer,
      exchange: ({ authorizationCode }) => Promise.resolve(credential(authorizationCode)),
      extractIdentity: (value) =>
        value.accessToken === "access-code-1"
          ? identity("one@example.com", "workspace-one")
          : identity("two@example.com", "workspace-two"),
    });

    const first = service.authorize();
    const second = service.authorize();
    await vi.waitFor(() => expect(browserUrls).toHaveLength(2));
    expect(startCallbackServer).toHaveBeenCalledTimes(1);
    expect(dispatch).toBeDefined();
    const callback = dispatch as OAuthCallbackDispatcher;
    for (const [index, code] of ["code-1", "code-2"].entries()) {
      const state = new URL(browserUrls[index] as string).searchParams.get("state");
      expect(state).toBeTruthy();
      const routed: OAuthCallbackDispatch = callback(
        `/auth/callback?code=${code}&state=${encodeURIComponent(state as string)}`,
      );
      expect(routed.callback).toMatchObject({
        type: "authorization-code",
        authorizationCode: code,
      });
      expect(routed.terminal).toBe(false);
    }

    const results = await Promise.all([first, second]);
    expect(results.map((item) => item.kind)).toEqual(["created", "created"]);
    expect(new Set(results.map((item) => item.account.entity.id)).size).toBe(2);
    expect(repository.records).toHaveLength(2);
    expect(vault.records).toHaveLength(2);
    expect(closeCount).toBe(1);
    await service.dispose();
  });

  it("cancels a pending flow immediately and closes the owned listener", async () => {
    let dispatch: OAuthCallbackDispatcher | undefined;
    const callbackServer = {
      callbackUrl: "http://localhost:1455/auth/callback",
      result: new Promise<never>(() => undefined),
      close: vi.fn(() => Promise.resolve()),
    };
    const browser: OAuthBrowserPort = { open: vi.fn(() => Promise.resolve()) };
    const repository = new MemoryRepository();
    const vault = new MemoryVault();
    const enrollment = new AccountEnrollmentService({
      accountIdFactory: () => IDS[0]!,
      clock: { now: () => new Date("2026-07-22T00:00:00.000Z") },
      repository,
      vault,
    });
    const service = new AccountAuthorizationService({
      browser,
      enrollment,
      startCallbackServer: vi.fn((nextDispatch: OAuthCallbackDispatcher) => {
        dispatch = nextDispatch;
        return Promise.resolve(callbackServer);
      }),
      exchange: () => Promise.resolve(credential("cancelled")),
      extractIdentity: () => identity("cancelled@example.com", "workspace-cancelled"),
    });

    const started = await service.start();
    expect(dispatch).toBeDefined();
    expect(service.cancel(started.flowId)).toBe(true);
    await expect(started.result).rejects.toMatchObject({ code: "AUTHORIZATION_CANCELLED" });
    expect(callbackServer.close).toHaveBeenCalledTimes(1);
    await service.dispose();
  });

  it("cancels every pending flow before credential ownership changes", async () => {
    const callbackServer = {
      callbackUrl: "http://localhost:1455/auth/callback",
      result: new Promise<never>(() => undefined),
      close: vi.fn(() => Promise.resolve()),
    };
    const repository = new MemoryRepository();
    const vault = new MemoryVault();
    const enrollment = new AccountEnrollmentService({
      accountIdFactory: () => IDS[0]!,
      clock: { now: () => new Date("2026-07-22T00:00:00.000Z") },
      repository,
      vault,
    });
    const service = new AccountAuthorizationService({
      browser: { open: vi.fn(() => Promise.resolve()) },
      enrollment,
      startCallbackServer: vi.fn(() => Promise.resolve(callbackServer)),
      exchange: () => Promise.resolve(credential("cancelled")),
      extractIdentity: () => identity("cancelled@example.com", "workspace-cancelled"),
    });

    const [first, second] = await Promise.all([service.start(), service.start()]);
    expect(service.pendingCount).toBe(2);
    expect(service.cancelAll()).toBe(2);
    await expect(first.result).rejects.toMatchObject({ code: "AUTHORIZATION_CANCELLED" });
    await expect(second.result).rejects.toMatchObject({ code: "AUTHORIZATION_CANCELLED" });
    expect(service.pendingCount).toBe(0);
    expect(callbackServer.close).toHaveBeenCalledTimes(1);
    await service.dispose();
  });
});
