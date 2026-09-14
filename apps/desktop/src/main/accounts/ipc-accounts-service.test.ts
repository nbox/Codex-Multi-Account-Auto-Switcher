import { describe, expect, it, vi } from "vitest";

import {
  IPC_API_VERSION,
  ipcChannels,
  type AccountInsightsResponse,
  type AccountMutationResponse,
  type AuthorizeAccountResponse,
  type CancelAuthorizationResponse,
  type ListAccountsResponse,
  type RemoveAccountResponse,
  type RefreshAllQuotasResponse,
  type RefreshQuotaResponse,
  type StartAuthorizationResponse,
  type TestAccountResponse,
  type ImportCredentialFileResponse,
  type RotateAccountTokensResponse,
} from "@codex-switcher/shared-ipc";

import { IpcAccountsService, type AccountActions } from "./ipc-accounts-service.js";
import type { InvokeHandler, IpcEndpoint } from "../bootstrap/ipc-endpoint.js";

const ACCOUNT_ID = "00000000-0000-4000-8000-000000000021";
const account = {
  id: ACCOUNT_ID,
  email: "user@example.com",
  status: "ready" as const,
  enabled: true,
  createdAt: "2026-07-22T00:00:00.000Z",
  updatedAt: "2026-07-22T00:00:00.000Z",
};

class TestEndpoint implements IpcEndpoint {
  readonly handlers = new Map<string, InvokeHandler>();

  register(channel: string, handler: InvokeHandler): void {
    this.handlers.set(channel, handler);
  }

  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

function actions(): {
  actions: AccountActions;
  authorize: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  setEnabled: ReturnType<typeof vi.fn>;
  setRoutingPriority: ReturnType<typeof vi.fn>;
  test: ReturnType<typeof vi.fn>;
  refreshQuota: ReturnType<typeof vi.fn>;
  refreshAllQuotas: ReturnType<typeof vi.fn>;
  startAuthorization: ReturnType<typeof vi.fn>;
  authorizationStatus: ReturnType<typeof vi.fn>;
  cancelAuthorization: ReturnType<typeof vi.fn>;
  copyAuthorizationUrl: ReturnType<typeof vi.fn>;
  copyAccountEmail: ReturnType<typeof vi.fn>;
  consumeQuotaReset: ReturnType<typeof vi.fn>;
  insights: ReturnType<typeof vi.fn>;
  importCredentialFile: ReturnType<typeof vi.fn>;
  rotateAccountTokens: ReturnType<typeof vi.fn>;
} {
  const list: ListAccountsResponse = { apiVersion: IPC_API_VERSION, accounts: [account] };
  const authorize: AuthorizeAccountResponse = {
    apiVersion: IPC_API_VERSION,
    account,
    kind: "created",
    browser: "opened",
  };
  const mutation: AccountMutationResponse = { apiVersion: IPC_API_VERSION, account };
  const test: TestAccountResponse = { apiVersion: IPC_API_VERSION, account, result: "refreshed" };
  const quota: RefreshQuotaResponse = {
    apiVersion: IPC_API_VERSION,
    account,
    result: "refreshed",
  };
  const allQuotas: RefreshAllQuotasResponse = {
    apiVersion: IPC_API_VERSION,
    total: 1,
    eligible: 1,
    refreshed: 1,
    failed: 0,
    skipped: 0,
  };
  const remove: RemoveAccountResponse = {
    apiVersion: IPC_API_VERSION,
    accountId: ACCOUNT_ID,
    removed: true,
  };
  const insights: AccountInsightsResponse = {
    apiVersion: IPC_API_VERSION,
    accountId: ACCOUNT_ID,
    fetchedAt: "2026-07-22T00:00:00.000Z",
    access: { plan: "plus", canAccessWithSession: true },
  };
  const startAuthorization: StartAuthorizationResponse = {
    apiVersion: IPC_API_VERSION,
    flowId: "00000000-0000-4000-8000-000000000031",
    authorizationUrl: "https://auth.example.test/authorize",
    browser: "opened",
  };
  const authorizationStatus = {
    apiVersion: IPC_API_VERSION,
    flowId: startAuthorization.flowId,
    state: "pending" as const,
  };
  const cancelAuthorization: CancelAuthorizationResponse = {
    apiVersion: IPC_API_VERSION,
    flowId: startAuthorization.flowId,
    cancelled: true,
  };
  const imported: ImportCredentialFileResponse = {
    apiVersion: IPC_API_VERSION,
    result: "imported",
    imported: 1,
    updated: 0,
    failed: 0,
    conflicts: 0,
    source: "codex-auth-file",
  };
  const rotated: RotateAccountTokensResponse = {
    apiVersion: IPC_API_VERSION,
    account: { ...account, credentialSource: "codex-auth-file" },
    result: "rotated",
    refreshTokenRotated: true,
    accessTokenRotated: true,
    expiresAt: "2026-07-22T01:00:00.000Z",
  };
  const listMock = vi.fn().mockResolvedValue(list);
  const authorizeMock = vi.fn().mockResolvedValue(authorize);
  const setEnabledMock = vi.fn().mockResolvedValue(mutation);
  const setRoutingPriorityMock = vi.fn().mockResolvedValue(mutation);
  const testMock = vi.fn().mockResolvedValue(test);
  const quotaMock = vi.fn().mockResolvedValue(quota);
  const allQuotasMock = vi.fn().mockResolvedValue(allQuotas);
  const removeMock = vi.fn().mockResolvedValue(remove);
  const startAuthorizationMock = vi.fn().mockResolvedValue(startAuthorization);
  const authorizationStatusMock = vi.fn().mockReturnValue(authorizationStatus);
  const cancelAuthorizationMock = vi.fn().mockReturnValue(cancelAuthorization);
  const copyAuthorizationUrlMock = vi.fn().mockReturnValue({
    apiVersion: IPC_API_VERSION,
    flowId: startAuthorization.flowId,
    copied: true,
  });
  const copyAccountEmailMock = vi.fn().mockResolvedValue({
    apiVersion: IPC_API_VERSION,
    copied: true,
  });
  const consumeQuotaResetMock = vi.fn().mockResolvedValue({
    apiVersion: IPC_API_VERSION,
    account,
    outcome: "reset",
  });
  const insightsMock = vi.fn().mockResolvedValue(insights);
  const importCredentialFileMock = vi.fn().mockResolvedValue(imported);
  const rotateAccountTokensMock = vi.fn().mockResolvedValue(rotated);
  return {
    actions: {
      list: listMock,
      importCredentialFile: importCredentialFileMock,
      rotateAccountTokens: rotateAccountTokensMock,
      insights: insightsMock,
      authorize: authorizeMock,
      startAuthorization: startAuthorizationMock,
      authorizationStatus: authorizationStatusMock,
      cancelAuthorization: cancelAuthorizationMock,
      copyAuthorizationUrl: copyAuthorizationUrlMock,
      copyAccountEmail: copyAccountEmailMock,
      setEnabled: setEnabledMock,
      setRoutingPriority: setRoutingPriorityMock,
      test: testMock,
      refreshQuota: quotaMock,
      refreshAllQuotas: allQuotasMock,
      consumeQuotaReset: consumeQuotaResetMock,
      remove: removeMock,
    },
    authorize: authorizeMock,
    remove: removeMock,
    setEnabled: setEnabledMock,
    setRoutingPriority: setRoutingPriorityMock,
    test: testMock,
    refreshQuota: quotaMock,
    refreshAllQuotas: allQuotasMock,
    startAuthorization: startAuthorizationMock,
    authorizationStatus: authorizationStatusMock,
    cancelAuthorization: cancelAuthorizationMock,
    copyAuthorizationUrl: copyAuthorizationUrlMock,
    copyAccountEmail: copyAccountEmailMock,
    consumeQuotaReset: consumeQuotaResetMock,
    insights: insightsMock,
    importCredentialFile: importCredentialFileMock,
    rotateAccountTokens: rotateAccountTokensMock,
  };
}

describe("IpcAccountsService", () => {
  it("registers all account channels, validates requests, and removes exact handlers", async () => {
    const endpoint = new TestEndpoint();
    const mocks = actions();
    const service = new IpcAccountsService(endpoint, mocks.actions);
    service.start();

    expect([...endpoint.handlers.keys()]).toEqual([
      ipcChannels.listAccounts,
      ipcChannels.importCredentialFile,
      ipcChannels.rotateAccountTokens,
      ipcChannels.getAccountInsights,
      ipcChannels.authorizeAccount,
      ipcChannels.startAuthorization,
      ipcChannels.getAuthorizationStatus,
      ipcChannels.cancelAuthorization,
      ipcChannels.copyAuthorizationUrl,
      ipcChannels.copyAccountEmail,
      ipcChannels.setAccountEnabled,
      ipcChannels.setAccountRoutingPriority,
      ipcChannels.testAccount,
      ipcChannels.refreshQuota,
      ipcChannels.refreshAllQuotas,
      ipcChannels.consumeQuotaReset,
      ipcChannels.removeAccount,
    ]);
    await expect(
      endpoint.handlers.get(ipcChannels.listAccounts)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ accounts: [{ id: ACCOUNT_ID }] });
    await expect(
      endpoint.handlers.get(ipcChannels.importCredentialFile)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ result: "imported", imported: 1 });
    await expect(
      endpoint.handlers.get(ipcChannels.rotateAccountTokens)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
      }),
    ).resolves.toMatchObject({ result: "rotated", refreshTokenRotated: true });
    await expect(
      endpoint.handlers.get(ipcChannels.getAccountInsights)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
      }),
    ).resolves.toMatchObject({ access: { plan: "plus" } });
    await expect(
      endpoint.handlers.get(ipcChannels.authorizeAccount)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ kind: "created" });
    await expect(
      endpoint.handlers.get(ipcChannels.startAuthorization)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ flowId: "00000000-0000-4000-8000-000000000031" });
    expect(
      endpoint.handlers.get(ipcChannels.getAuthorizationStatus)?.({
        apiVersion: 1,
        flowId: "00000000-0000-4000-8000-000000000031",
      }),
    ).toMatchObject({ state: "pending" });
    expect(
      endpoint.handlers.get(ipcChannels.cancelAuthorization)?.({
        apiVersion: 1,
        flowId: "00000000-0000-4000-8000-000000000031",
      }),
    ).toMatchObject({ cancelled: true });
    expect(
      endpoint.handlers.get(ipcChannels.copyAuthorizationUrl)?.({
        apiVersion: 1,
        flowId: "00000000-0000-4000-8000-000000000031",
      }),
    ).toMatchObject({ copied: true });
    await expect(
      endpoint.handlers.get(ipcChannels.copyAccountEmail)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
      }),
    ).resolves.toMatchObject({ copied: true });
    await expect(
      endpoint.handlers.get(ipcChannels.setAccountEnabled)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
        enabled: false,
      }),
    ).resolves.toMatchObject({ account: { id: ACCOUNT_ID } });
    await expect(
      endpoint.handlers.get(ipcChannels.setAccountRoutingPriority)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
        routingPriority: 5,
      }),
    ).resolves.toMatchObject({ account: { id: ACCOUNT_ID } });
    await expect(
      endpoint.handlers.get(ipcChannels.testAccount)?.({ apiVersion: 1, accountId: ACCOUNT_ID }),
    ).resolves.toMatchObject({ result: "refreshed" });
    await expect(
      endpoint.handlers.get(ipcChannels.refreshQuota)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
        trigger: "window-focus",
      }),
    ).resolves.toMatchObject({ result: "refreshed" });
    await expect(
      endpoint.handlers.get(ipcChannels.refreshAllQuotas)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ refreshed: 1, failed: 0 });
    await expect(
      endpoint.handlers.get(ipcChannels.consumeQuotaReset)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
        confirmed: true,
      }),
    ).resolves.toMatchObject({ outcome: "reset" });
    await expect(
      endpoint.handlers.get(ipcChannels.removeAccount)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
        confirmed: true,
      }),
    ).resolves.toMatchObject({ removed: true });
    await expect(
      endpoint.handlers.get(ipcChannels.removeAccount)?.({
        apiVersion: 1,
        accountId: ACCOUNT_ID,
        confirmed: false,
      }),
    ).rejects.toThrow();

    expect(mocks.authorize).toHaveBeenCalledWith(undefined);
    expect(mocks.importCredentialFile).toHaveBeenCalledWith();
    expect(mocks.rotateAccountTokens).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(mocks.startAuthorization).toHaveBeenCalledWith(undefined);
    expect(mocks.authorizationStatus).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000031");
    expect(mocks.cancelAuthorization).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000031");
    expect(mocks.copyAuthorizationUrl).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000031");
    expect(mocks.copyAccountEmail).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(mocks.setEnabled).toHaveBeenCalledWith(ACCOUNT_ID, false);
    expect(mocks.setRoutingPriority).toHaveBeenCalledWith(ACCOUNT_ID, 5);
    expect(mocks.test).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(mocks.refreshQuota).toHaveBeenCalledWith(ACCOUNT_ID, "window-focus");
    expect(mocks.refreshAllQuotas).toHaveBeenCalledWith();
    expect(mocks.consumeQuotaReset).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(mocks.remove).toHaveBeenCalledWith(ACCOUNT_ID);

    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
