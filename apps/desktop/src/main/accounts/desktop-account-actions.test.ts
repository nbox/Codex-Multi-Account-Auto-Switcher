import {
  accountId,
  type AccountId,
  type AccountRepository,
  type AccountQuotaSnapshot,
  type QuotaSnapshotRepository,
  type ManagedAccount,
  type VersionedEntity,
} from "@codex-switcher/core";
import { AccountEnrollmentError, withCredentialMutationLock } from "@codex-switcher/auth";
import type {
  AccountAuthorizationResult,
  AccountAuthorizationService,
  ImportOAuthAccountInput,
  OAuthCredentialVaultPort,
  OAuthStoredCredential,
  QuotaRefreshOutcome,
  QuotaRefreshStatus,
  RefreshCoordinator,
  RefreshOutcome,
} from "@codex-switcher/auth";
import { describe, expect, it, vi } from "vitest";

import { DesktopAccountActions } from "./desktop-account-actions.js";
import { AccountInsightsCoordinator } from "./account-insights-coordinator.js";

const ID = accountId("00000000-0000-4000-8000-000000000021");
const ID_B = accountId("00000000-0000-4000-8000-000000000022");
const ID_C = accountId("00000000-0000-4000-8000-000000000023");
const ACCOUNT: ManagedAccount = {
  id: ID,
  email: "user@example.com",
  normalizedEmail: "user@example.com",
  workspaceId: "workspace-a",
  workspaceName: "Workspace",
  status: "ready",
  enabled: true,
  manuallyPinned: false,
  routingPriority: 3,
  createdAt: "2026-07-22T00:00:00.000Z",
  updatedAt: "2026-07-22T00:00:00.000Z",
};
const CREDENTIAL: OAuthStoredCredential = {
  accessToken: "access-secret",
  refreshToken: "refresh-secret",
  expiresAt: "2026-07-22T01:00:00.000Z",
  tokenVersion: 1,
};

class MemoryRepository implements AccountRepository {
  record: VersionedEntity<ManagedAccount> = { entity: ACCOUNT, revision: 2 };
  failRemove = false;

  list(): Promise<readonly VersionedEntity<ManagedAccount>[]> {
    return Promise.resolve([this.record]);
  }

  findById(id: AccountId): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(id === this.record.entity.id ? this.record : null);
  }

  findByNormalizedEmail(): Promise<VersionedEntity<ManagedAccount> | null> {
    return Promise.resolve(null);
  }

  create(): Promise<VersionedEntity<ManagedAccount>> {
    return Promise.reject(new Error("not used"));
  }

  update(
    account: ManagedAccount,
    expectedRevision: number,
  ): Promise<VersionedEntity<ManagedAccount>> {
    this.record = { entity: account, revision: expectedRevision + 1 };
    return Promise.resolve(this.record);
  }

  remove(): Promise<boolean> {
    if (this.failRemove) return Promise.reject(new Error("metadata remove failed"));
    return Promise.resolve(true);
  }
}

class MemoryVault implements OAuthCredentialVaultPort {
  credential: OAuthStoredCredential | null = CREDENTIAL;
  removed = false;
  putCalls = 0;

  get(): Promise<OAuthStoredCredential | null> {
    return Promise.resolve(this.credential);
  }

  put(_id: AccountId, credential: OAuthStoredCredential): Promise<void> {
    this.credential = credential;
    this.putCalls += 1;
    return Promise.resolve();
  }

  remove(): Promise<boolean> {
    this.removed = true;
    this.credential = null;
    return Promise.resolve(true);
  }
}

class MemoryQuotaSnapshots implements QuotaSnapshotRepository {
  snapshot: AccountQuotaSnapshot | null = null;
  latestForAccount(): Promise<AccountQuotaSnapshot | null> {
    return Promise.resolve(this.snapshot);
  }
  save(snapshot: AccountQuotaSnapshot): Promise<void> {
    this.snapshot = snapshot;
    return Promise.resolve();
  }
}

function result(status: RefreshOutcome["status"]): RefreshOutcome {
  return status === "refreshed"
    ? {
        accountId: ID,
        accessToken: "access-secret",
        attempts: 1,
        expiresAt: "2026-07-22T01:00:00.000Z",
        refreshTokenRotated: false,
        status,
      }
    : { accountId: ID, attempts: 1, reason: `${status}-reason`, status };
}

function quotaResult(status: QuotaRefreshOutcome["status"]): QuotaRefreshOutcome {
  return status === "refreshed"
    ? {
        accountId: ID,
        attempts: 1,
        capturedAt: "2026-07-22T00:05:00.000Z",
        rateLimited: false,
        status,
      }
    : { accountId: ID, attempts: 1, reason: `${status}-reason`, status };
}

function setup(
  refreshResult: RefreshOutcome = result("refreshed"),
  bulkOptions: {
    readonly delayMs?: number;
    readonly sleep?: (delayMs: number) => Promise<void>;
    readonly activeNativeAccountId?: () => Promise<AccountId | null>;
    readonly withInactiveNativeCredentialMutation?: <T>(
      id: AccountId,
      mutation: () => Promise<T>,
    ) => Promise<T>;
    readonly onCredentialAuthorized?: (accountId: AccountId) => Promise<void>;
    readonly onAuthorizationSessionError?: (error: unknown, code: string) => void;
    readonly accountInsights?: () => Promise<{
      readonly access?: { readonly plan?: string; readonly canAccessWithSession?: boolean };
      readonly profile?: { readonly totalThreads?: number };
    }>;
    readonly selectCredentialFile?: () => Promise<string | null>;
    readonly confirmCredentialReplacement?: (conflictCount: number) => Promise<boolean>;
    readonly quotaStatusFor?: (
      accountId: AccountId,
      snapshot: AccountQuotaSnapshot | null,
    ) => QuotaRefreshStatus;
  } = {},
) {
  const repository = new MemoryRepository();
  const vault = new MemoryVault();
  const quotaSnapshots = new MemoryQuotaSnapshots();
  const authorizationResult: AccountAuthorizationResult = {
    account: repository.record,
    browser: "opened",
    kind: "created",
  };
  const startMock = vi.fn().mockResolvedValue({
    flowId: "00000000-0000-4000-8000-000000000041",
    authorizationUrl: "https://auth.example.test/authorize",
    browser: "opened",
    result: Promise.resolve(authorizationResult),
  });
  const cancelMock = vi.fn().mockReturnValue(true);
  const authorization = {
    authorize: vi.fn().mockResolvedValue(authorizationResult),
    start: startMock,
    cancel: cancelMock,
  } as unknown as AccountAuthorizationService;
  const authorizeMock = (authorization as unknown as { authorize: ReturnType<typeof vi.fn> })
    .authorize;
  const refreshMock = vi.fn<RefreshCoordinator["refresh"]>().mockResolvedValue(refreshResult);
  const refresh: Pick<RefreshCoordinator, "refresh"> = { refresh: refreshMock };
  const quotaRefreshMock = vi.fn().mockResolvedValue(quotaResult("refreshed"));
  const quotaCancelMock = vi.fn().mockReturnValue(false);
  const quotaRefresh = {
    refresh: quotaRefreshMock,
    cancel: quotaCancelMock,
    ...(bulkOptions.quotaStatusFor === undefined ? {} : { statusFor: bulkOptions.quotaStatusFor }),
  };
  const quotaResetMock = vi.fn().mockResolvedValue("reset" as const);
  const accountInsightsMock = vi.fn().mockImplementation(
    bulkOptions.accountInsights ??
      (() =>
        Promise.resolve({
          access: { plan: "plus", canAccessWithSession: true },
          profile: { totalThreads: 7 },
        })),
  );
  const clock = { now: () => new Date("2026-07-22T00:05:00.000Z") };
  const accountInsights = new AccountInsightsCoordinator({ get: accountInsightsMock }, clock);
  const enrollmentImportMock = vi.fn().mockResolvedValue({
    account: repository.record,
    kind: "created" as const,
  });
  const copyTextMock = vi.fn();
  const actions = new DesktopAccountActions({
    authorization,
    clock,
    refresh,
    quotaRefresh,
    quotaReset: { consume: quotaResetMock },
    accountInsights,
    copyText: copyTextMock,
    repository,
    quotaSnapshots,
    vault,
    enrollment: { importCredential: enrollmentImportMock },
    ...(bulkOptions.selectCredentialFile === undefined
      ? {}
      : { selectCredentialFile: bulkOptions.selectCredentialFile }),
    ...(bulkOptions.confirmCredentialReplacement === undefined
      ? {}
      : { confirmCredentialReplacement: bulkOptions.confirmCredentialReplacement }),
    ...(bulkOptions.delayMs === undefined ? {} : { bulkQuotaRefreshDelayMs: bulkOptions.delayMs }),
    ...(bulkOptions.sleep === undefined ? {} : { bulkQuotaRefreshSleep: bulkOptions.sleep }),
    withInactiveNativeCredentialMutation:
      bulkOptions.withInactiveNativeCredentialMutation ??
      (async (id, mutation) => {
        if ((await bulkOptions.activeNativeAccountId?.()) === id) {
          throw new AccountEnrollmentError("ACTIVE_NATIVE_ACCOUNT", "active Codex account");
        }
        return mutation();
      }),
    ...(bulkOptions.onCredentialAuthorized === undefined
      ? {}
      : { onCredentialAuthorized: bulkOptions.onCredentialAuthorized }),
    ...(bulkOptions.onAuthorizationSessionError === undefined
      ? {}
      : { onAuthorizationSessionError: bulkOptions.onAuthorizationSessionError }),
  });
  return {
    actions,
    authorization,
    authorizeMock,
    startMock,
    cancelMock,
    refresh,
    refreshMock,
    repository,
    vault,
    quotaSnapshots,
    quotaRefreshMock,
    quotaCancelMock,
    quotaResetMock,
    accountInsightsMock,
    copyTextMock,
    enrollmentImportMock,
  };
}

describe("DesktopAccountActions", () => {
  it.each(["idle", "queued", "checking", "paused"] as const)(
    "does not promise automatic checks for disabled accounts while preserving actual %s work",
    async (projectedState) => {
      const quotaStatusFor = vi.fn().mockReturnValue({
        state: projectedState,
        nextCheckNotBefore: projectedState === "idle" ? "2026-07-22T00:09:00.000Z" : null,
      });
      const state = setup(result("refreshed"), { quotaStatusFor });
      state.repository.record = {
        ...state.repository.record,
        entity: { ...ACCOUNT, enabled: false },
      };
      await expect(state.actions.list()).resolves.toMatchObject({
        accounts: [
          {
            enabled: false,
            quotaRefresh: {
              state: projectedState === "idle" ? "paused" : projectedState,
              nextCheckNotBefore: null,
            },
          },
        ],
      });
    },
  );

  it("projects quota refresh state from the exact snapshot already read for the list DTO", async () => {
    const quotaStatusFor = vi.fn().mockReturnValue({ state: "queued", nextCheckNotBefore: null });
    const state = setup(result("refreshed"), { quotaStatusFor });
    const quota: AccountQuotaSnapshot = {
      accountId: ID,
      capturedAt: "2026-07-22T00:04:00.000Z",
      staleAfter: "2026-07-22T00:09:00.000Z",
      windows: [],
    };
    state.quotaSnapshots.snapshot = quota;
    const read = vi.spyOn(state.quotaSnapshots, "latestForAccount");

    const response = await state.actions.list();

    expect(response.accounts[0]?.quotaRefresh).toEqual({
      state: "queued",
      nextCheckNotBefore: null,
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(ID);
    expect(quotaStatusFor).toHaveBeenCalledExactlyOnceWith(ID, quota);
    expect(quotaStatusFor.mock.calls[0]?.[1]).toBe(quota);
    expect(state.quotaRefreshMock).not.toHaveBeenCalled();
    expect(response.accounts[0]?.status).toBe(ACCOUNT.status);
  });

  it("passes missing quota to the optional status projection and preserves compatibility without it", async () => {
    const quotaStatusFor = vi.fn().mockReturnValue({ state: "paused", nextCheckNotBefore: null });
    const state = setup(result("refreshed"), { quotaStatusFor });
    const response = await state.actions.list();
    expect(response.accounts[0]?.quotaRefresh).toEqual({
      state: "paused",
      nextCheckNotBefore: null,
    });
    expect(quotaStatusFor).toHaveBeenCalledExactlyOnceWith(ID, null);

    const legacy = await setup().actions.list();
    expect(legacy.accounts[0]).not.toHaveProperty("quotaRefresh");
  });

  it("keeps quota refresh projection on mutation and manual refresh replies without extra reads", async () => {
    const status = { state: "idle" as const, nextCheckNotBefore: "2026-07-22T00:09:00.000Z" };
    const quotaStatusFor = vi.fn().mockReturnValue(status);
    const state = setup(result("refreshed"), { quotaStatusFor });
    const read = vi.spyOn(state.quotaSnapshots, "latestForAccount");
    const mutation = await state.actions.setRoutingPriority(ID, 4);
    expect(mutation.account.quotaRefresh).toEqual(status);
    expect(read).toHaveBeenCalledOnce();
    expect(quotaStatusFor).toHaveBeenCalledExactlyOnceWith(ID, null);

    const refresh = await state.actions.refreshQuota(ID);
    expect(refresh.account.quotaRefresh).toEqual(status);
    expect(read).toHaveBeenCalledTimes(2);
    expect(quotaStatusFor).toHaveBeenCalledTimes(2);
  });

  it("imports a credential file through enrollment without returning secrets", async () => {
    const accessToken = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(
      JSON.stringify({
        email: "user@example.com",
        sub: "provider-subject",
        chatgpt_account_id: "workspace-a",
      }),
    ).toString("base64url")}.signature`;
    const state = setup(result("refreshed"), {
      confirmCredentialReplacement: () => Promise.resolve(true),
      selectCredentialFile: () =>
        Promise.resolve(
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              access_token: accessToken,
              refresh_token: "imported-refresh-secret",
              account_id: "workspace-a",
            },
          }),
        ),
    });
    state.quotaRefreshMock.mockImplementation(() => {
      state.quotaSnapshots.snapshot = {
        accountId: ID,
        capturedAt: "2026-07-22T00:05:00.000Z",
        staleAfter: "2026-07-22T01:05:00.000Z",
        windows: [
          {
            confidence: "exact",
            kind: "weekly",
            observedAt: "2026-07-22T00:05:00.000Z",
            remainingPercent: 34,
            source: "upstream",
            usedPercent: 66,
          },
        ],
      };
      return Promise.resolve(quotaResult("refreshed"));
    });

    const response = await state.actions.importCredentialFile();

    expect(response).toMatchObject({ result: "imported", imported: 1, failed: 0 });
    expect(state.enrollmentImportMock).toHaveBeenCalledWith(
      expect.objectContaining({ credentialSource: "codex-auth-file" }),
    );
    expect(state.quotaRefreshMock).toHaveBeenCalledWith(ID, undefined, "account-change");
    await expect(state.actions.list()).resolves.toMatchObject({
      accounts: [{ quota: { assessment: "fresh", windows: [{ remainingPercent: 34 }] } }],
    });
    expect(JSON.stringify(response)).not.toContain("imported-refresh-secret");
  });

  it("reports a credential conflict without touching the existing session", async () => {
    const accessToken = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(
      JSON.stringify({
        email: "user@example.com",
        sub: "provider-subject",
        chatgpt_account_id: "workspace-a",
      }),
    ).toString("base64url")}.signature`;
    const state = setup(result("refreshed"), {
      confirmCredentialReplacement: () => Promise.resolve(false),
      selectCredentialFile: () =>
        Promise.resolve(
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              access_token: accessToken,
              refresh_token: "stale-import-refresh",
              account_id: "workspace-a",
            },
          }),
        ),
    });

    const response = await state.actions.importCredentialFile();

    expect(response).toMatchObject({ result: "conflict", conflicts: 1, imported: 0, updated: 0 });
    expect(state.enrollmentImportMock).not.toHaveBeenCalled();
    expect(state.vault.credential).toEqual(CREDENTIAL);
  });

  it("reports an active Codex account as blocked without changing its saved credential", async () => {
    const accessToken = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(
      JSON.stringify({
        email: "user@example.com",
        sub: "provider-subject",
        chatgpt_account_id: "workspace-a",
      }),
    ).toString("base64url")}.signature`;
    const state = setup(result("refreshed"), {
      activeNativeAccountId: () => Promise.resolve(ID),
      confirmCredentialReplacement: () => Promise.resolve(true),
      selectCredentialFile: () =>
        Promise.resolve(
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              access_token: accessToken,
              refresh_token: "imported-active-refresh",
              account_id: "workspace-a",
            },
          }),
        ),
    });
    state.enrollmentImportMock.mockImplementation(async (input: ImportOAuthAccountInput) => {
      return input.withExistingCredentialMutation!(ID, async () => {
        await state.vault.put(ID, CREDENTIAL);
        return { account: state.repository.record, kind: "updated" as const };
      });
    });

    const response = await state.actions.importCredentialFile();

    expect(response).toMatchObject({
      result: "native-blocked",
      imported: 0,
      updated: 0,
      failed: 1,
      blockedNative: 1,
    });
    expect(state.vault.putCalls).toBe(0);
    expect(state.vault.credential).toEqual(CREDENTIAL);
    expect(state.quotaRefreshMock).not.toHaveBeenCalled();
  });

  it("distinguishes uncertain native ownership from a known active account", async () => {
    const accessToken = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(
      JSON.stringify({ email: "user@example.com", chatgpt_account_id: "workspace-a" }),
    ).toString("base64url")}.signature`;
    const state = setup(result("refreshed"), {
      activeNativeAccountId: () => Promise.resolve(null),
      withInactiveNativeCredentialMutation: () =>
        Promise.reject(
          new AccountEnrollmentError(
            "NATIVE_STATUS_UNAVAILABLE",
            "native account ownership is uncertain",
          ),
        ),
      confirmCredentialReplacement: () => Promise.resolve(true),
      selectCredentialFile: () =>
        Promise.resolve(
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              access_token: accessToken,
              refresh_token: "replacement-refresh",
              account_id: "workspace-a",
            },
          }),
        ),
    });
    state.enrollmentImportMock.mockImplementation((input: ImportOAuthAccountInput) =>
      input.withExistingCredentialMutation!(ID, async () => {
        await state.vault.put(ID, CREDENTIAL);
        return { account: state.repository.record, kind: "updated" as const };
      }),
    );

    await expect(state.actions.importCredentialFile()).resolves.toMatchObject({
      result: "native-status-blocked",
      imported: 0,
      updated: 0,
      failed: 1,
      blockedNative: 0,
      blockedNativeUnavailable: 1,
    });
    expect(state.vault.putCalls).toBe(0);
    expect(state.quotaRefreshMock).not.toHaveBeenCalled();
  });

  it("continues importing unrelated accounts when a file also contains the active Codex account", async () => {
    const token = (email: string, scope: string) =>
      `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(
        JSON.stringify({ email, sub: `subject-${scope}`, chatgpt_account_id: scope }),
      ).toString("base64url")}.signature`;
    const state = setup(result("refreshed"), {
      activeNativeAccountId: () => Promise.resolve(ID),
      confirmCredentialReplacement: () => Promise.resolve(true),
      selectCredentialFile: () =>
        Promise.resolve(
          JSON.stringify({
            accounts: [
              {
                account_id: "workspace-a",
                access_token: token("user@example.com", "workspace-a"),
                refresh_token: "imported-active-refresh",
              },
              {
                account_id: "workspace-b",
                access_token: token("other@example.com", "workspace-b"),
                refresh_token: "imported-other-refresh",
              },
            ],
          }),
        ),
    });
    state.enrollmentImportMock.mockImplementation(async (input: ImportOAuthAccountInput) => {
      const target = input.identity.normalizedEmail === "user@example.com" ? ID : ID_B;
      return input.withExistingCredentialMutation!(target, () =>
        Promise.resolve({
          account: {
            entity: { ...state.repository.record.entity, id: ID_B },
            revision: 1,
          },
          kind: "created" as const,
        }),
      );
    });

    const response = await state.actions.importCredentialFile();

    expect(response).toMatchObject({
      result: "partial",
      imported: 1,
      updated: 0,
      failed: 1,
      blockedNative: 1,
    });
    expect(state.enrollmentImportMock).toHaveBeenCalledTimes(2);
    expect(state.quotaRefreshMock).toHaveBeenCalledOnce();
    expect(state.quotaRefreshMock).toHaveBeenCalledWith(ID_B, undefined, "account-change");
    expect(state.vault.credential).toEqual(CREDENTIAL);
  });

  it("rotates both imported tokens and only returns rotation metadata", async () => {
    const state = setup();
    state.repository.record = {
      ...state.repository.record,
      entity: { ...state.repository.record.entity, credentialSource: "codex-auth-file" },
    };
    state.refreshMock.mockImplementation(() => {
      state.vault.credential = {
        accessToken: "rotated-access-secret",
        refreshToken: "rotated-refresh-secret",
        expiresAt: "2026-07-22T02:00:00.000Z",
        tokenVersion: 2,
      };
      return Promise.resolve({
        accountId: ID,
        accessToken: "rotated-access-secret",
        attempts: 1,
        expiresAt: "2026-07-22T02:00:00.000Z",
        refreshTokenRotated: true,
        status: "refreshed",
      });
    });

    const response = await state.actions.rotateAccountTokens(ID);

    expect(response).toMatchObject({
      result: "rotated",
      refreshTokenRotated: true,
      accessTokenRotated: true,
      expiresAt: "2026-07-22T02:00:00.000Z",
    });
    expect(JSON.stringify(response)).not.toMatch(/rotated-(access|refresh)-secret/u);
  });

  it("projects metadata only and keeps credentials out of list/authorization DTOs", async () => {
    const { actions, authorizeMock, quotaRefreshMock } = setup();
    const list = await actions.list();
    expect(list.accounts[0]).toMatchObject({ id: ID, email: ACCOUNT.email });
    expect(JSON.stringify(list)).not.toMatch(/access-secret|refresh-secret|token/i);
    const authorized = await actions.authorize();
    expect(authorized.account.id).toBe(ID);
    expect(JSON.stringify(authorized)).not.toMatch(/access-secret|refresh-secret|token/i);
    expect(authorizeMock).toHaveBeenCalledWith({});
    expect(quotaRefreshMock).toHaveBeenCalledWith(ID, undefined, "account-change");
  });

  it("returns bounded non-secret insights and coalesces cached reads", async () => {
    const state = setup();

    const first = state.actions.insights(ID);
    const second = state.actions.insights(ID);
    await expect(first).resolves.toMatchObject({
      apiVersion: 1,
      accountId: ID,
      access: { plan: "plus" },
      profile: { totalThreads: 7 },
    });
    await expect(second).resolves.toEqual(await first);
    await expect(state.actions.insights(ID)).resolves.toEqual(await first);
    expect(state.accountInsightsMock).toHaveBeenCalledTimes(1);
    expect(state.accountInsightsMock).toHaveBeenCalledWith(ID, expect.any(AbortSignal));
    expect(JSON.stringify(await first)).not.toMatch(/access-secret|refresh-secret|token/i);
  });

  it("projects independent normalized quota windows without raw protocol data", async () => {
    const { actions, quotaSnapshots } = setup();
    quotaSnapshots.snapshot = {
      accountId: ID,
      windows: [
        {
          kind: "short",
          usedPercent: 25,
          remainingPercent: 75,
          resetsAt: "2026-07-22T05:00:00.000Z",
          observedAt: "2026-07-22T00:00:00.000Z",
          source: "response-headers",
          confidence: "exact",
        },
        {
          kind: "weekly",
          usedPercent: 50,
          remainingPercent: 50,
          resetsAt: "2026-07-29T00:00:00.000Z",
          observedAt: "2026-07-22T00:00:00.000Z",
          source: "response-headers",
          confidence: "estimated",
        },
      ],
      capturedAt: "2026-07-22T00:00:00.000Z",
      staleAfter: "2026-07-22T00:10:00.000Z",
    };
    const account = (await actions.list()).accounts[0];
    expect(account?.quota).toMatchObject({
      assessment: "fresh",
      availability: "available",
      windows: [
        { kind: "short", remainingPercent: 75 },
        { kind: "weekly", remainingPercent: 50 },
      ],
    });
    expect(JSON.stringify(account?.quota)).not.toMatch(/authorization|credential|rawHeaders/i);
  });

  it("projects available reset expiry dates without exposing credit identifiers", async () => {
    const { actions, quotaSnapshots } = setup();
    quotaSnapshots.snapshot = {
      accountId: ID,
      windows: [],
      resetCredits: {
        availableCount: 4,
        credits: [
          {
            id: "later-secret-id",
            resetType: "codex-rate-limits",
            status: "available",
            grantedAt: "2026-07-20T00:00:00.000Z",
            expiresAt: "2026-08-20T00:00:00.000Z",
          },
          {
            id: "redeemed-secret-id",
            resetType: "codex-rate-limits",
            status: "redeemed",
            grantedAt: "2026-07-19T00:00:00.000Z",
            expiresAt: "2026-07-25T00:00:00.000Z",
          },
          {
            id: "earlier-secret-id",
            resetType: "codex-rate-limits",
            status: "available",
            grantedAt: "2026-07-21T00:00:00.000Z",
            expiresAt: "2026-08-01T00:00:00.000Z",
          },
          {
            id: "undated-secret-id",
            resetType: "codex-rate-limits",
            status: "available",
            grantedAt: "2026-07-22T00:00:00.000Z",
          },
        ],
      },
      capturedAt: "2026-07-22T00:00:00.000Z",
      staleAfter: "2026-07-22T00:10:00.000Z",
    };
    const quota = (await actions.list()).accounts[0]?.quota;
    expect(quota?.resetCredits).toEqual({
      availableCount: 4,
      nextExpiresAt: "2026-08-01T00:00:00.000Z",
      availableExpirations: ["2026-08-01T00:00:00.000Z", "2026-08-20T00:00:00.000Z", null],
    });
    expect(JSON.stringify(quota)).not.toMatch(/secret-id/u);
  });

  it("updates enabled state and reports refresh results without exposing credentials", async () => {
    const { actions, quotaCancelMock, refreshMock, repository } = setup(result("reauth-required"));
    const disabled = await actions.setEnabled(ID, false);
    expect(disabled.account).toMatchObject({ id: ID, enabled: false, status: "disabled" });
    const test = await actions.test(ID);
    expect(test.result).toBe("reauth-required");
    expect(test.reason).toBe("reauth-required-reason");
    expect(refreshMock).toHaveBeenCalledWith(ID);
    expect(repository.record.entity.status).toBe("disabled");
    expect(quotaCancelMock).toHaveBeenCalledWith(ID);
  });

  it("runs account and quota checks immediately after enabling an account", async () => {
    const state = setup();
    await state.actions.setEnabled(ID, false);
    state.refreshMock.mockImplementation(() => {
      state.repository.record = {
        ...state.repository.record,
        entity: { ...state.repository.record.entity, status: "ready" },
      };
      return Promise.resolve(result("refreshed"));
    });

    const enabled = await state.actions.setEnabled(ID, true);

    expect(state.refreshMock).toHaveBeenLastCalledWith(ID);
    expect(state.quotaRefreshMock).toHaveBeenLastCalledWith(ID, undefined, "account-change");
    expect(enabled.account).toMatchObject({ enabled: true, status: "ready" });
  });

  it("updates routing priority without mutating credentials or native account state", async () => {
    const state = setup(result("refreshed"), {
      activeNativeAccountId: () => Promise.resolve(ID),
    });

    const response = await state.actions.setRoutingPriority(ID, 5);

    expect(response.account).toMatchObject({ id: ID, routingPriority: 5 });
    expect(state.repository.record.entity.routingPriority).toBe(5);
    expect(state.vault.putCalls).toBe(0);
    expect(state.refreshMock).not.toHaveBeenCalled();
  });

  it("returns newly persisted quota after a manual refresh", async () => {
    const state = setup();
    state.quotaRefreshMock.mockImplementation(() => {
      state.quotaSnapshots.snapshot = {
        accountId: ID,
        windows: [
          {
            kind: "short",
            usedPercent: 80,
            remainingPercent: 20,
            resetsAt: "2026-07-22T05:00:00.000Z",
            observedAt: "2026-07-22T00:05:00.000Z",
            source: "response-headers",
            confidence: "exact",
          },
        ],
        capturedAt: "2026-07-22T00:05:00.000Z",
        staleAfter: "2026-07-22T00:10:00.000Z",
      };
      return Promise.resolve(quotaResult("refreshed"));
    });

    await expect(state.actions.refreshQuota(ID)).resolves.toMatchObject({
      result: "refreshed",
      account: { quota: { windows: [{ remainingPercent: 20 }] } },
    });
  });

  it("refreshes every enabled account sequentially, continues after failure, and coalesces batches", async () => {
    const sleepMock = vi.fn().mockResolvedValue(undefined);
    const state = setup(result("refreshed"), { delayMs: 300, sleep: sleepMock });
    vi.spyOn(state.repository, "list").mockResolvedValue([
      state.repository.record,
      {
        entity: {
          ...ACCOUNT,
          id: ID_B,
          email: "second@example.com",
          normalizedEmail: "second@example.com",
        },
        revision: 1,
      },
      {
        entity: {
          ...ACCOUNT,
          id: ID_C,
          email: "disabled@example.com",
          normalizedEmail: "disabled@example.com",
          enabled: false,
          status: "disabled",
        },
        revision: 1,
      },
    ]);
    state.quotaRefreshMock
      .mockResolvedValueOnce(quotaResult("refreshed"))
      .mockRejectedValueOnce(new Error("provider unavailable"));

    const first = state.actions.refreshAllQuotas();
    const coalesced = state.actions.refreshAllQuotas();

    expect(coalesced).toBe(first);
    await expect(first).resolves.toEqual({
      apiVersion: 1,
      total: 3,
      eligible: 2,
      refreshed: 1,
      failed: 1,
      skipped: 1,
    });
    expect(state.quotaRefreshMock).toHaveBeenNthCalledWith(1, ID, undefined, "manual-all");
    expect(state.quotaRefreshMock).toHaveBeenNthCalledWith(2, ID_B, undefined, "manual-all");
    expect(sleepMock).toHaveBeenCalledTimes(1);
    expect(sleepMock).toHaveBeenCalledWith(300);
  });

  it("keeps a successful authorization when its initial quota probe fails", async () => {
    const state = setup();
    state.quotaRefreshMock.mockRejectedValueOnce(new Error("quota unavailable"));
    await expect(state.actions.authorize()).resolves.toMatchObject({ account: { id: ID } });
  });

  it("keeps a fresh quota authentication rejection after completing a successful login", async () => {
    const state = setup();
    const issue = {
      code: "authentication-rejected" as const,
      source: "quota-refresh" as const,
      observedAt: "2026-07-22T00:05:00.000Z",
    };
    state.quotaRefreshMock.mockImplementationOnce(async () => {
      await state.repository.update(
        { ...ACCOUNT, status: "reauth-required", issue },
        state.repository.record.revision,
      );
      return quotaResult("reauth-required");
    });
    const started = await state.actions.startAuthorization(ID);
    await vi.waitFor(() =>
      expect(state.actions.authorizationStatus(started.flowId).state).toBe("completed"),
    );
    expect(state.actions.authorizationStatus(started.flowId).result?.account).toMatchObject({
      status: "reauth-required",
      issue,
    });
    expect(state.repository.record.entity).toMatchObject({ status: "reauth-required", issue });
  });

  it("completes a valid login despite an inconclusive initial quota outage", async () => {
    const state = setup();
    state.quotaRefreshMock.mockRejectedValueOnce(new Error("fixture outage"));
    const started = await state.actions.startAuthorization(ID);
    await vi.waitFor(() =>
      expect(state.actions.authorizationStatus(started.flowId).state).toBe("completed"),
    );
    expect(state.actions.authorizationStatus(started.flowId).result?.account.status).toBe("ready");
  });

  it("exposes a cancellable authorization session without blocking the IPC call", async () => {
    const state = setup();
    const started = await state.actions.startAuthorization();
    expect(started).toMatchObject({
      flowId: "00000000-0000-4000-8000-000000000041",
      authorizationUrl: "https://auth.example.test/authorize",
    });
    expect(state.startMock).toHaveBeenCalledWith({});
    expect(state.actions.cancelAuthorization(started.flowId)).toMatchObject({
      flowId: started.flowId,
      cancelled: true,
    });
    expect(state.cancelMock).toHaveBeenCalledWith(started.flowId);
  });

  it("allows OAuth in native mode and reconciles a newly authorized active account", async () => {
    const onCredentialAuthorized = vi.fn().mockResolvedValue(undefined);
    const state = setup(result("refreshed"), {
      activeNativeAccountId: () => Promise.resolve(ID),
      onCredentialAuthorized,
    });

    const started = await state.actions.startAuthorization(ID);
    await vi.waitFor(() => {
      expect(state.actions.authorizationStatus(started.flowId).state).toBe("completed");
    });
    expect(onCredentialAuthorized).toHaveBeenCalledWith(ID);
    expect(state.startMock).toHaveBeenCalledWith({ targetAccountId: ID });
  });

  it("blocks destructive or rotating operations only for the active native account", async () => {
    const state = setup(result("refreshed"), {
      activeNativeAccountId: () => Promise.resolve(ID),
    });

    await expect(state.actions.test(ID)).rejects.toMatchObject({
      code: "ACCOUNT_ACTIVE_IN_NATIVE_MODE",
    });
    await expect(state.actions.setEnabled(ID, false)).rejects.toMatchObject({
      code: "ACCOUNT_ACTIVE_IN_NATIVE_MODE",
    });
    await expect(state.actions.remove(ID)).rejects.toMatchObject({
      code: "ACCOUNT_ACTIVE_IN_NATIVE_MODE",
    });
    await expect(state.actions.startAuthorization(ID)).resolves.toMatchObject({
      flowId: "00000000-0000-4000-8000-000000000041",
    });
  });

  it("fails closed when native ownership is unavailable while keeping reads available", async () => {
    const state = setup(result("refreshed"), {
      withInactiveNativeCredentialMutation: () =>
        Promise.reject(
          new AccountEnrollmentError(
            "NATIVE_STATUS_UNAVAILABLE",
            "native account ownership is uncertain",
          ),
        ),
    });

    await expect(state.actions.list()).resolves.toMatchObject({ accounts: [{ id: ID }] });
    await expect(state.actions.insights(ID)).resolves.toMatchObject({ accountId: ID });
    await expect(state.actions.refreshQuota(ID)).resolves.toMatchObject({ result: "refreshed" });
    await expect(state.actions.setEnabled(ID, false)).rejects.toMatchObject({
      code: "NATIVE_STATUS_UNAVAILABLE",
    });
    await expect(state.actions.remove(ID)).rejects.toMatchObject({
      code: "NATIVE_STATUS_UNAVAILABLE",
    });
    await expect(state.actions.test(ID)).rejects.toMatchObject({
      code: "NATIVE_STATUS_UNAVAILABLE",
    });
    await expect(state.actions.rotateAccountTokens(ID)).rejects.toMatchObject({
      code: "NATIVE_STATUS_UNAVAILABLE",
    });
    expect(state.repository.record.entity.enabled).toBe(true);
    expect(state.vault.removed).toBe(false);
    expect(state.refreshMock).not.toHaveBeenCalled();
    expect(state.quotaCancelMock).not.toHaveBeenCalled();
  });

  it("releases native ownership guard after refresh admission, before the network response", async () => {
    let releaseRefresh!: (value: RefreshOutcome) => void;
    let guardReleased = false;
    const state = setup(result("refreshed"), {
      withInactiveNativeCredentialMutation: async (_id, mutation) => {
        const result = await mutation();
        guardReleased = true;
        return result;
      },
    });
    state.refreshMock.mockImplementation(
      () =>
        new Promise<RefreshOutcome>((resolve) => {
          releaseRefresh = resolve;
        }),
    );

    const probe = state.actions.test(ID);
    await vi.waitFor(() => expect(guardReleased).toBe(true));
    expect(state.refreshMock).toHaveBeenCalledWith(ID);
    releaseRefresh(result("refreshed"));
    await expect(probe).resolves.toMatchObject({ result: "refreshed" });
  });

  it("reports a native credential reconciliation failure with its original error", async () => {
    const failure = Object.assign(new Error("Codex restart failed"), {
      code: "operation-failed",
    });
    const onAuthorizationSessionError = vi.fn();
    const state = setup(result("refreshed"), {
      onCredentialAuthorized: vi.fn().mockRejectedValue(failure),
      onAuthorizationSessionError,
    });

    const started = await state.actions.startAuthorization(ID);
    await vi.waitFor(() => {
      expect(state.actions.authorizationStatus(started.flowId)).toMatchObject({
        state: "failed",
        errorCode: "AUTHORIZATION_NATIVE_SYNC_FAILED",
      });
    });
    expect(onAuthorizationSessionError).toHaveBeenCalledWith(
      failure,
      "AUTHORIZATION_NATIVE_SYNC_FAILED",
    );
  });

  it("copies the pending authorization URL through the main-process clipboard", async () => {
    const state = setup();
    const started = await state.actions.startAuthorization();

    expect(state.actions.copyAuthorizationUrl(started.flowId)).toMatchObject({
      flowId: started.flowId,
      copied: true,
    });
    expect(state.copyTextMock).toHaveBeenCalledWith("https://auth.example.test/authorize");
  });

  it("copies the canonical account email through the main-process clipboard", async () => {
    const state = setup();

    await expect(state.actions.copyAccountEmail(ID)).resolves.toMatchObject({ copied: true });
    expect(state.copyTextMock).toHaveBeenCalledWith(ACCOUNT.email);
  });

  it("consumes an available quota reset credit and refreshes the snapshot", async () => {
    const state = setup();
    state.vault.credential = { ...CREDENTIAL, accountId: "provider-account" };
    state.quotaSnapshots.snapshot = {
      accountId: ID,
      windows: [
        {
          kind: "weekly",
          usedPercent: 80,
          remainingPercent: 20,
          observedAt: "2026-07-22T00:00:00.000Z",
          source: "upstream",
          confidence: "exact",
        },
      ],
      resetCredits: {
        availableCount: 3,
        credits: [
          {
            id: "credit-1",
            resetType: "codex-rate-limits",
            status: "available",
            grantedAt: "2026-07-22T00:00:00.000Z",
            expiresAt: "2026-08-20T00:00:00.000Z",
          },
          {
            id: "credit-next",
            resetType: "codex-rate-limits",
            status: "available",
            grantedAt: "2026-07-23T00:00:00.000Z",
            expiresAt: "2026-08-01T00:00:00.000Z",
          },
          {
            id: "credit-redeemed",
            resetType: "codex-rate-limits",
            status: "redeemed",
            grantedAt: "2026-07-20T00:00:00.000Z",
            expiresAt: "2026-07-25T00:00:00.000Z",
          },
        ],
      },
      capturedAt: "2026-07-22T00:00:00.000Z",
      staleAfter: "2026-07-22T00:10:00.000Z",
    };

    await expect(state.actions.consumeQuotaReset(ID)).resolves.toMatchObject({
      outcome: "reset",
      account: { id: ID },
    });
    const resetCalls = state.quotaResetMock.mock.calls as unknown as unknown[][];
    const resetInput = resetCalls.at(-1)?.[0];
    expect(resetInput).toMatchObject({
      providerAccountId: "provider-account",
      creditId: "credit-next",
    });
    expect(typeof (resetInput as { idempotencyKey?: unknown } | undefined)?.idempotencyKey).toBe(
      "string",
    );
    expect(state.quotaRefreshMock).toHaveBeenLastCalledWith(ID, undefined, "quota-reset");
  });

  it("removes vault secret before metadata and restores it on metadata failure", async () => {
    const successful = setup();
    await expect(successful.actions.remove(ID)).resolves.toMatchObject({ removed: true });
    expect(successful.vault.removed).toBe(true);

    const failed = setup();
    failed.repository.failRemove = true;
    await expect(failed.actions.remove(ID)).rejects.toThrow("metadata remove failed");
    expect(failed.vault.removed).toBe(true);
    expect(failed.vault.credential).toEqual(CREDENTIAL);
    expect(failed.vault.putCalls).toBe(1);
  });

  it("waits for an accepted credential commit before removing its account", async () => {
    const state = setup();
    let releaseCommit!: () => void;
    const commitGate = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    let enteredCommit!: () => void;
    const commitEntered = new Promise<void>((resolve) => {
      enteredCommit = resolve;
    });
    const rotated = { ...CREDENTIAL, refreshToken: "rotated-secret", tokenVersion: 2 };
    const commit = withCredentialMutationLock(state.vault, ID, async () => {
      enteredCommit();
      await commitGate;
      await state.vault.put(ID, rotated);
    });
    await commitEntered;

    const remove = state.actions.remove(ID);
    await Promise.resolve();
    expect(state.vault.removed).toBe(false);
    releaseCommit();
    await commit;
    await expect(remove).resolves.toMatchObject({ removed: true });
    expect(state.vault.credential).toBeNull();
  });
});
