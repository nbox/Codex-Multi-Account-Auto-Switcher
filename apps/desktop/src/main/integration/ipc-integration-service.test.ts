import { describe, expect, it, vi } from "vitest";

import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import { IpcIntegrationService, type IntegrationActions } from "./ipc-integration-service.js";

const status = {
  apiVersion: IPC_API_VERSION,
  code: "not-connected" as const,
  managed: false,
  configExists: false,
  bound: false,
  router: "not-checked" as const,
  cli: "found" as const,
  restartRequired: false,
};
const emptyPreview = {
  sourceProvider: "openai" as const,
  targetProvider: "codex-switcher" as const,
  jsonlFilesScanned: 0,
  jsonlFilesMatched: 0,
  jsonlRecordsMatched: 0,
  sqliteDatabasesScanned: 0,
  sqliteDatabasesMatched: 0,
  sqliteRowsMatched: 0,
  methods: [],
};
const historyStatus = {
  apiVersion: IPC_API_VERSION,
  forward: emptyPreview,
  reverse: {
    ...emptyPreview,
    sourceProvider: "codex-switcher" as const,
    targetProvider: "openai" as const,
  },
  repairRequired: false,
  backupAvailable: false,
  recovery: null,
};

class Endpoint implements IpcEndpoint {
  readonly handlers = new Map<string, (request: unknown) => unknown>();

  register(channel: string, handler: (request: unknown) => unknown): void {
    this.handlers.set(channel, handler);
  }

  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcIntegrationService", () => {
  it("validates requests, exposes only DTOs and unregisters every handler", async () => {
    const endpoint = new Endpoint();
    const repair = vi
      .fn<IntegrationActions["repair"]>()
      .mockResolvedValue({ apiVersion: 1, changed: false, status, errorCode: null });
    const activateNativeAccount = vi.fn<IntegrationActions["activateNativeAccount"]>();
    const removeActiveNativeAccount = vi.fn<IntegrationActions["removeActiveNativeAccount"]>();
    const suggestActiveAccountReplacement = vi
      .fn<IntegrationActions["suggestActiveAccountReplacement"]>()
      .mockResolvedValue({
        apiVersion: 1,
        replacementAccountId: "00000000-0000-4000-8000-000000000082",
      });
    const importNativeAccount = vi.fn<IntegrationActions["importNativeAccount"]>();
    const readHistory = vi
      .fn<IntegrationActions["historyStatus"]>()
      .mockResolvedValue(historyStatus);
    const restartCodex = vi.fn<IntegrationActions["restartCodex"]>().mockResolvedValue({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "not-requested",
    });
    const resolveNativeCredentialConflict =
      vi.fn<IntegrationActions["resolveNativeCredentialConflict"]>();
    const activateAutomaticIntegration =
      vi.fn<IntegrationActions["activateAutomaticIntegration"]>();
    const recoverNativeIntegration = vi.fn<IntegrationActions["recoverNativeIntegration"]>();
    const actions: IntegrationActions = {
      status: vi.fn().mockResolvedValue(status),
      connect: vi.fn().mockResolvedValue({ apiVersion: 1, changed: true, status, errorCode: null }),
      disconnect: vi
        .fn()
        .mockResolvedValue({ apiVersion: 1, changed: false, status, errorCode: null }),
      repair,
      historyStatus: readHistory,
      adoptSessionHistory: vi.fn().mockResolvedValue({
        apiVersion: 1,
        outcome: "restarted",
        historyOutcome: "adopted",
      }),
      restoreSessionHistory: vi.fn().mockResolvedValue({
        apiVersion: 1,
        outcome: "restarted",
        historyOutcome: "restored",
      }),
      restartCodex,
      modeStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        mode: "automatic-router",
        activeAccountId: null,
        available: true,
        errorCode: null,
      }),
      nativeSwitchGuardStatus: vi.fn().mockResolvedValue({
        apiVersion: 1,
        state: "ready",
      }),
      importNativeAccount: importNativeAccount.mockResolvedValue({
        apiVersion: 1,
        status: {
          apiVersion: 1,
          mode: "native-manual",
          activeAccountId: "00000000-0000-4000-8000-000000000081",
          available: true,
          errorCode: null,
        },
        outcome: null,
        errorCode: null,
      }),
      resolveNativeCredentialConflict: resolveNativeCredentialConflict.mockResolvedValue({
        apiVersion: 1,
        status: {
          apiVersion: 1,
          mode: "native-manual",
          activeAccountId: "00000000-0000-4000-8000-000000000081",
          available: true,
          errorCode: null,
        },
        outcome: null,
        errorCode: null,
      }),
      activateNativeAccount: activateNativeAccount.mockResolvedValue({
        apiVersion: 1,
        status: {
          apiVersion: 1,
          mode: "native-manual",
          activeAccountId: "00000000-0000-4000-8000-000000000081",
          available: true,
          errorCode: null,
        },
        outcome: "restarted",
        errorCode: null,
      }),
      removeActiveNativeAccount: removeActiveNativeAccount.mockResolvedValue({
        apiVersion: 1,
        status: {
          apiVersion: 1,
          mode: "native-manual",
          activeAccountId: null,
          available: true,
          errorCode: null,
        },
        outcome: "restarted",
        errorCode: null,
      }),
      suggestActiveAccountReplacement,
      activateAutomaticIntegration: activateAutomaticIntegration.mockResolvedValue({
        apiVersion: 1,
        status: {
          apiVersion: 1,
          mode: "automatic-router",
          activeAccountId: null,
          available: true,
          errorCode: null,
        },
        outcome: "restarted",
        errorCode: null,
      }),
      recoverNativeIntegration: recoverNativeIntegration.mockResolvedValue({
        apiVersion: 1,
        status: {
          apiVersion: 1,
          mode: "automatic-router",
          activeAccountId: null,
          available: true,
          errorCode: null,
        },
        outcome: "restarted",
        errorCode: null,
      }),
    };
    const service = new IpcIntegrationService(endpoint, actions);
    service.start();

    await expect(
      endpoint.handlers.get(ipcChannels.getIntegrationStatus)?.({ apiVersion: 1 }),
    ).resolves.toEqual(status);
    await expect(
      endpoint.handlers.get(ipcChannels.connectIntegration)?.({ apiVersion: 1, consent: true }),
    ).resolves.toMatchObject({ changed: true, errorCode: null });
    await expect(
      endpoint.handlers.get(ipcChannels.repairIntegration)?.({
        apiVersion: 1,
        strategy: "restore-native",
      }),
    ).resolves.toMatchObject({ status });
    expect(repair).toHaveBeenCalledWith("restore-native");
    await expect(
      endpoint.handlers.get(ipcChannels.getSessionHistoryStatus)?.({ apiVersion: 1 }),
    ).resolves.toEqual(historyStatus);
    await expect(
      endpoint.handlers.get(ipcChannels.restartCodex)?.({
        apiVersion: 1,
        migrateChats: false,
      }),
    ).resolves.toEqual({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "not-requested",
    });
    const threadId = "00000000-0000-4000-8000-000000000083";
    const request = { apiVersion: 1, threadId };
    const getHistory = endpoint.handlers.get(ipcChannels.getSessionHistoryStatus)!;
    const restart = endpoint.handlers.get(ipcChannels.restartCodex)!;
    await expect(getHistory(request)).resolves.toEqual(historyStatus);
    expect(readHistory).toHaveBeenLastCalledWith(true, threadId);
    await expect(restart({ ...request, migrateChats: false })).rejects.toThrow();
    await expect(
      restart({ ...request, migrateChats: true, threadId: "../other" }),
    ).rejects.toThrow();
    expect(restartCodex).toHaveBeenCalledTimes(1);
    await expect(restart({ ...request, migrateChats: true })).resolves.toMatchObject({
      outcome: "restarted",
    });
    expect(restartCodex).toHaveBeenLastCalledWith(true, threadId);
    await expect(
      endpoint.handlers.get(ipcChannels.adoptSessionHistory)?.({ apiVersion: 1 }),
    ).resolves.toEqual({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "adopted",
    });
    await expect(
      endpoint.handlers.get(ipcChannels.restoreSessionHistory)?.({
        apiVersion: 1,
      }),
    ).resolves.toEqual({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "restored",
    });
    await expect(
      endpoint.handlers.get(ipcChannels.getIntegrationMode)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ mode: "automatic-router" });
    await expect(
      endpoint.handlers.get(ipcChannels.getNativeSwitchGuardStatus)?.({ apiVersion: 1 }),
    ).resolves.toEqual({ apiVersion: 1, state: "ready" });
    await expect(
      endpoint.handlers.get(ipcChannels.importNativeAccount)?.({
        apiVersion: 1,
        confirmed: true,
      }),
    ).resolves.toMatchObject({ status: { mode: "native-manual" } });
    expect(importNativeAccount).toHaveBeenCalledWith();
    const conflictRequest = {
      apiVersion: IPC_API_VERSION,
      accountId: "00000000-0000-4000-8000-000000000081",
      observedAuthSha256: "a".repeat(64),
      savedCredentialSha256: "b".repeat(64),
      choice: "codex" as const,
      confirmed: true,
    };
    await expect(
      endpoint.handlers.get(ipcChannels.resolveNativeCredentialConflict)?.(conflictRequest),
    ).resolves.toMatchObject({ status: { mode: "native-manual" } });
    expect(resolveNativeCredentialConflict).toHaveBeenCalledWith(conflictRequest);
    await expect(
      endpoint.handlers.get(ipcChannels.resolveNativeCredentialConflict)?.({
        ...conflictRequest,
        confirmed: false,
      }),
    ).rejects.toThrow();
    await expect(
      endpoint.handlers.get(ipcChannels.activateNativeAccount)?.({
        apiVersion: 1,
        accountId: "00000000-0000-4000-8000-000000000081",
      }),
    ).resolves.toMatchObject({ status: { mode: "native-manual" } });
    expect(activateNativeAccount).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000081");
    await expect(
      endpoint.handlers.get(ipcChannels.suggestActiveAccountReplacement)?.({
        apiVersion: 1,
        accountId: "00000000-0000-4000-8000-000000000081",
      }),
    ).resolves.toMatchObject({ replacementAccountId: "00000000-0000-4000-8000-000000000082" });
    expect(suggestActiveAccountReplacement).toHaveBeenCalledWith(
      "00000000-0000-4000-8000-000000000081",
    );
    expect(removeActiveNativeAccount).not.toHaveBeenCalled();
    await expect(
      endpoint.handlers.get(ipcChannels.suggestActiveAccountReplacement)?.({
        apiVersion: 1,
        accountId: "invalid",
      }),
    ).rejects.toThrow();
    expect(suggestActiveAccountReplacement).toHaveBeenCalledOnce();
    await expect(
      endpoint.handlers.get(ipcChannels.removeActiveNativeAccount)?.({
        apiVersion: 1,
        accountId: "00000000-0000-4000-8000-000000000081",
        replacementAccountId: null,
        confirmed: true,
      }),
    ).resolves.toMatchObject({ status: { mode: "native-manual", activeAccountId: null } });
    expect(removeActiveNativeAccount).toHaveBeenCalledWith(
      "00000000-0000-4000-8000-000000000081",
      null,
    );
    await expect(
      endpoint.handlers.get(ipcChannels.activateAutomaticIntegration)?.({
        apiVersion: 1,
      }),
    ).resolves.toMatchObject({ status: { mode: "automatic-router" } });
    expect(activateAutomaticIntegration).toHaveBeenCalledWith();
    await expect(
      endpoint.handlers.get(ipcChannels.recoverNativeIntegration)?.({ apiVersion: 1 }),
    ).resolves.toMatchObject({ status: { mode: "automatic-router" } });
    expect(recoverNativeIntegration).toHaveBeenCalledWith();
    await expect(
      endpoint.handlers.get(ipcChannels.activateNativeAccount)?.({
        apiVersion: 1,
        accountId: "not-a-valid-account-id",
      }),
    ).rejects.toThrow();
    await expect(
      endpoint.handlers.get(ipcChannels.disconnectIntegration)?.({
        apiVersion: 1,
        restoreChats: true,
      }),
    ).resolves.toMatchObject({ errorCode: null });
    await expect(
      endpoint.handlers.get(ipcChannels.connectIntegration)?.({ apiVersion: 1 }),
    ).rejects.toThrow();

    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
