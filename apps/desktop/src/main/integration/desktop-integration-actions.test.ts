import { describe, expect, it, vi } from "vitest";
import { CodexIntegrationError, CodexSessionRetagError } from "@codex-switcher/codex-integration";
import { accountId } from "@codex-switcher/core";

import { DesktopIntegrationActions } from "./desktop-integration-actions.js";
import type { CodexDesktopRestarter } from "./codex-desktop-restarter.js";
import { NativeAuthModeError } from "./native-auth-mode.js";

const status = {
  code: "connected-router-stopped" as const,
  managed: true,
  configExists: true,
  bound: true,
  router: "not-checked" as const,
  restartRequired: false,
  paths: {
    configPath: "/private/config.toml",
    statePath: "/private/state.json",
    backupPath: "/private/backup.json",
    leasePath: "/private/lease.lock",
  },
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
  forward: emptyPreview,
  reverse: {
    ...emptyPreview,
    sourceProvider: "codex-switcher" as const,
    targetProvider: "openai" as const,
  },
  repairRequired: false,
  backupAvailable: false,
};
function sessionRetag() {
  return {
    status: vi.fn().mockResolvedValue(historyStatus),
    recoveryAssessment: vi.fn().mockResolvedValue({
      repairRequired: false,
      journalState: "absent",
      failureStage: null,
      failureCause: null,
      backupState: "unavailable",
      sourceProvider: null,
      targetProvider: null,
      sourceRecords: 0,
      targetRecords: 0,
      sqliteIntegrity: "not-checked",
      currentState: "unavailable",
      filesChangedSinceBackup: null,
      adoptable: false,
    }),
    apply: vi.fn().mockResolvedValue({ ...emptyPreview, changed: false }),
    reverse: vi.fn().mockResolvedValue({ ...historyStatus.reverse, changed: false }),
    adoptVerifiedCurrentState: vi.fn().mockResolvedValue({
      adopted: true,
      backupRetained: true,
    }),
    restoreLatest: vi.fn().mockResolvedValue({ restored: true, backupId: "backup-id" }),
  };
}
function restarter(restart = vi.fn().mockResolvedValue("restarted" as const)) {
  return {
    preflightStoppedAction: vi
      .fn<CodexDesktopRestarter["preflightStoppedAction"]>()
      .mockResolvedValue("ready"),
    restart,
    restartWithCodexStopped: vi.fn().mockImplementation(async (action: () => Promise<void>) => {
      await action();
      return "restarted" as const;
    }),
  };
}

describe("DesktopIntegrationActions", () => {
  it("returns the journal and current process blocker without running a full recovery assessment", async () => {
    const retag = sessionRetag();
    const summary = {
      ...historyStatus,
      repairRequired: true,
      backupAvailable: true,
      failureCause: "insufficient-storage" as const,
    };
    const statusNonBlocking = vi.fn().mockResolvedValue(summary);
    const desktopRestarter = restarter();
    desktopRestarter.preflightStoppedAction.mockResolvedValueOnce("codex-cli-running");
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn().mockResolvedValue(status),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: { ...retag, statusNonBlocking },
    });
    await expect(actions.status()).resolves.not.toHaveProperty("stoppedActionPreflight");
    await expect(actions.status(true)).resolves.toMatchObject({
      stoppedActionPreflight: "codex-cli-running",
    });
    await expect(actions.historyStatus()).resolves.toMatchObject({
      repairRequired: true,
      failureCause: "insufficient-storage",
      recovery: null,
    });
    expect(retag.recoveryAssessment).not.toHaveBeenCalled();
    let finishAssessment!: () => void;
    const assessment = new Promise((resolve) => {
      finishAssessment = () => resolve({ repairRequired: true, backupState: "valid" });
    });
    retag.recoveryAssessment.mockReturnValueOnce(assessment);
    const a = actions.historyStatus(true);
    const b = actions.historyStatus(true);
    await Promise.resolve();
    await expect(actions.historyStatus()).resolves.toMatchObject({
      repairRequired: true,
      recovery: null,
    });
    expect(retag.recoveryAssessment).toHaveBeenCalledOnce();
    finishAssessment();
    await Promise.all([a, b]);
  });
  it("does not stop Codex on a known profile mismatch except for the explicit config-only exit", async () => {
    const desktopRestarter = restarter();
    const retag = sessionRetag();
    const detachUnverifiedProfile = vi.fn().mockResolvedValue({ changed: true });
    const service = {
      inspect: vi.fn().mockResolvedValue({
        ...status,
        code: "repair-required",
        emergencyDetachAvailable: true,
      }),
      verify: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      repair: vi.fn(),
      detachUnverifiedProfile,
    };
    const activateInterfaceAccountWhileStopped = vi.fn();
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: retag,
      nativeAuthMode: {
        status: vi.fn().mockResolvedValue({
          mode: "automatic-router",
          activeAccountId: null,
          observedAccount: null,
          available: false,
          errorCode: "native-profile-changed",
        }),
        importCurrentAccount: vi.fn(),
        preflightAccount: vi.fn(),
        preflightActiveAccountRemoval: vi.fn(),
        preflightAutomaticRestore: vi.fn(),
        activateAccountWhileStopped: vi.fn(),
        removeActiveAccountWhileStopped: vi.fn(),
        restoreAutomaticWhileStopped: vi.fn(),
        interfaceAccountId: vi.fn(),
        selectInterfaceAccount: vi.fn(),
        activateInterfaceAccountWhileStopped,
        restoreAutomaticBaselineWhileStopped: vi.fn(),
      },
    });
    await expect(actions.restartCodex(false)).resolves.toMatchObject({
      errorCode: "native-profile-changed",
      failurePhase: "preflight",
    });
    expect(desktopRestarter.restartWithCodexStopped).not.toHaveBeenCalled();
    await expect(actions.repair("open-without-switcher")).resolves.toMatchObject({
      changed: true,
      desktopOutcome: "restarted",
      errorCode: null,
    });
    expect(desktopRestarter.restartWithCodexStopped).toHaveBeenCalledOnce();
    expect(detachUnverifiedProfile).toHaveBeenCalledOnce();
    expect(activateInterfaceAccountWhileStopped).not.toHaveBeenCalled();
    expect(service.connect).not.toHaveBeenCalled();
    expect(retag.apply).not.toHaveBeenCalled();
    expect(retag.reverse).not.toHaveBeenCalled();
    await expect(actions.disconnect(true)).resolves.toMatchObject({
      changed: false,
      errorCode: "configuration-conflict",
    });
    expect(service.disconnect).not.toHaveBeenCalled();
    expect(retag.reverse).not.toHaveBeenCalled();
    service.inspect.mockResolvedValue({
      ...status,
      code: "not-connected",
      managed: false,
      bound: false,
    });
    retag.reverse.mockResolvedValue({ ...historyStatus.reverse, changed: true });
    await expect(actions.disconnect(true)).resolves.toMatchObject({
      changed: true,
      errorCode: null,
    });
    expect(service.disconnect).not.toHaveBeenCalled();
    expect(retag.reverse).toHaveBeenCalledOnce();
    expect(activateInterfaceAccountWhileStopped).not.toHaveBeenCalled();
  });

  it("disconnects without scanning or restoring history unless separately requested", async () => {
    const retag = sessionRetag();
    retag.status.mockRejectedValue(new Error("history scan must not gate disconnect"));
    const disconnect = vi.fn().mockResolvedValue({
      changed: true,
      status: { ...status, managed: false, bound: false, code: "not-connected" },
    });
    const desktopRestarter = restarter();
    const actions = new DesktopIntegrationActions({
      service: { inspect: vi.fn(), verify: vi.fn(), connect: vi.fn(), disconnect, repair: vi.fn() },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: retag,
    });
    await expect(actions.disconnect()).resolves.toMatchObject({ changed: true, errorCode: null });
    expect(retag.status).not.toHaveBeenCalled();
    expect(retag.reverse).not.toHaveBeenCalled();
    expect(desktopRestarter.restartWithCodexStopped).not.toHaveBeenCalled();
  });

  it("rejects concurrent restart, history and mode actions before they start, including direct callers", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn(async () => {
        await gate;
        return { changed: true, status };
      }),
      disconnect: vi.fn(),
      repair: vi.fn(),
    };
    const desktopRestarter = restarter();
    const retag = sessionRetag();
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => ({ baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "test" }) },
      desktopRestarter,
      sessionRetag: retag,
    });
    const connecting = actions.connect();
    await vi.waitFor(() => expect(service.connect).toHaveBeenCalledOnce());
    await expect(actions.restartCodex(false)).resolves.toMatchObject({ outcome: "busy" });
    await expect(actions.restoreSessionHistory()).resolves.toMatchObject({ outcome: "busy" });
    await expect(actions.activateNativeAccount("unused")).resolves.toMatchObject({
      outcome: "busy",
      errorCode: "busy",
    });
    expect(desktopRestarter.restart).not.toHaveBeenCalled();
    expect(retag.restoreLatest).not.toHaveBeenCalled();
    release();
    await connecting;
    await expect(actions.restartCodex(false)).resolves.toMatchObject({ outcome: "restarted" });
  });

  it("accepts a confirmed Codex login without restart and restores a saved login only with Codex stopped", async () => {
    const id = accountId("00000000-0000-4000-8000-000000000081");
    const nativeAuthMode = {
      status: vi.fn().mockResolvedValue({
        mode: "native-manual" as const,
        activeAccountId: id,
        observedAccount: null,
        available: true,
        errorCode: null,
      }),
      importCurrentAccount: vi.fn(),
      adoptNativeCredentialConflict: vi.fn().mockResolvedValue(undefined),
      restoreSavedNativeCredentialWhileStopped: vi.fn().mockResolvedValue(undefined),
      preflightAccount: vi.fn(),
      preflightActiveAccountRemoval: vi.fn(),
      preflightAutomaticRestore: vi.fn(),
      activateAccountWhileStopped: vi.fn(),
      removeActiveAccountWhileStopped: vi.fn(),
      restoreAutomaticWhileStopped: vi.fn(),
      interfaceAccountId: vi.fn().mockReturnValue(null),
      selectInterfaceAccount: vi.fn(),
      activateInterfaceAccountWhileStopped: vi.fn(),
      restoreAutomaticBaselineWhileStopped: vi.fn(),
    };
    const desktopRestarter = restarter();
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: sessionRetag(),
      nativeAuthMode,
    });
    const input = {
      accountId: id,
      observedAuthSha256: "a".repeat(64),
      savedCredentialSha256: "b".repeat(64),
    };

    await expect(
      actions.resolveNativeCredentialConflict({ ...input, choice: "codex" }),
    ).resolves.toMatchObject({
      errorCode: null,
      outcome: null,
    });
    expect(nativeAuthMode.adoptNativeCredentialConflict).toHaveBeenCalledWith(
      id,
      input.observedAuthSha256,
      input.savedCredentialSha256,
    );
    expect(desktopRestarter.restartWithCodexStopped).not.toHaveBeenCalled();

    await expect(
      actions.resolveNativeCredentialConflict({ ...input, choice: "saved" }),
    ).resolves.toMatchObject({
      errorCode: null,
      outcome: "restarted",
    });
    expect(nativeAuthMode.restoreSavedNativeCredentialWhileStopped).toHaveBeenCalledWith(
      id,
      input.observedAuthSha256,
      input.savedCredentialSha256,
    );
    expect(desktopRestarter.restartWithCodexStopped).toHaveBeenCalledOnce();
  });

  it("replaces an automatic interface account before removing its profile", async () => {
    const oldId = accountId("00000000-0000-4000-8000-000000000081");
    const replacementId = accountId("00000000-0000-4000-8000-000000000082");
    let activeId = oldId;
    const order: string[] = [];
    const nativeAuthMode = {
      status: vi.fn(() =>
        Promise.resolve({
          mode: "automatic-router" as const,
          activeAccountId: activeId,
          observedAccount: null,
          available: true,
          errorCode: null,
        }),
      ),
      importCurrentAccount: vi.fn(),
      preflightAccount: vi.fn().mockResolvedValue(undefined),
      preflightActiveAccountRemoval: vi.fn(),
      preflightAutomaticRestore: vi.fn(),
      activateAccountWhileStopped: vi.fn(),
      removeActiveAccountWhileStopped: vi.fn(),
      restoreAutomaticWhileStopped: vi.fn(),
      interfaceAccountId: vi.fn().mockReturnValue(oldId),
      selectInterfaceAccount: vi.fn().mockResolvedValue(replacementId),
      activateInterfaceAccountWhileStopped: vi.fn(() => {
        order.push("replace-login");
        activeId = replacementId;
        return Promise.resolve();
      }),
      restoreAutomaticBaselineWhileStopped: vi.fn(),
    };
    const removeAccount = vi.fn(() => {
      order.push("remove-profile");
      return Promise.resolve({ apiVersion: 1 as const, accountId: oldId, removed: true });
    });
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter: restarter(),
      sessionRetag: sessionRetag(),
      nativeAuthMode,
      removeAccount,
    });
    await expect(actions.suggestActiveAccountReplacement(oldId)).resolves.toEqual({
      apiVersion: 1,
      replacementAccountId: replacementId,
    });
    expect(nativeAuthMode.selectInterfaceAccount).toHaveBeenCalledWith(oldId);
    expect(order).toEqual([]);
    expect(removeAccount).not.toHaveBeenCalled();
    expect(nativeAuthMode.preflightAccount).not.toHaveBeenCalled();

    nativeAuthMode.selectInterfaceAccount.mockRejectedValueOnce(
      new NativeAuthModeError("credential-incomplete", "No eligible replacement"),
    );
    await expect(actions.suggestActiveAccountReplacement(oldId)).resolves.toEqual({
      apiVersion: 1,
      replacementAccountId: null,
    });
    nativeAuthMode.selectInterfaceAccount.mockRejectedValueOnce(new Error("Vault read failed"));
    await expect(actions.suggestActiveAccountReplacement(oldId)).rejects.toThrow(
      "Vault read failed",
    );
    expect(order).toEqual([]);

    await expect(actions.removeActiveNativeAccount(oldId, null)).resolves.toMatchObject({
      errorCode: "operation-failed",
      failurePhase: "preflight",
    });
    expect(removeAccount).not.toHaveBeenCalled();
    await expect(actions.removeActiveNativeAccount(oldId, replacementId)).resolves.toMatchObject({
      errorCode: null,
      outcome: "restarted",
      status: { activeAccountId: replacementId },
    });
    expect(order).toEqual(["replace-login", "remove-profile"]);
  });
  it("relinquishes the active native credential before deleting its stored profile", async () => {
    const order: string[] = [];
    let activeAccountId: ReturnType<typeof accountId> | null = accountId(
      "00000000-0000-4000-8000-000000000081",
    );
    const nativeAuthMode = {
      status: vi.fn(() =>
        Promise.resolve({
          mode: "native-manual" as const,
          activeAccountId,
          observedAccount: null,
          available: true,
          errorCode: null,
        }),
      ),
      importCurrentAccount: vi.fn(),
      preflightAccount: vi.fn(),
      preflightActiveAccountRemoval: vi.fn().mockResolvedValue(undefined),
      preflightAutomaticRestore: vi.fn().mockResolvedValue(undefined),
      activateAccountWhileStopped: vi.fn(),
      removeActiveAccountWhileStopped: vi.fn(() => {
        order.push("credential-relinquished");
        activeAccountId = null;
        return Promise.resolve();
      }),
      restoreAutomaticWhileStopped: vi.fn(),
      interfaceAccountId: vi.fn().mockReturnValue(null),
      selectInterfaceAccount: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000071"),
      activateInterfaceAccountWhileStopped: vi.fn(),
      restoreAutomaticBaselineWhileStopped: vi.fn(),
    };
    const removeAccount = vi.fn(() => {
      order.push("profile-removed");
      return Promise.resolve({
        apiVersion: 1 as const,
        accountId: "00000000-0000-4000-8000-000000000081",
        removed: true,
      });
    });
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter: restarter(),
      sessionRetag: sessionRetag(),
      nativeAuthMode,
      removeAccount,
    });

    await expect(
      actions.removeActiveNativeAccount("00000000-0000-4000-8000-000000000081", null),
    ).resolves.toMatchObject({
      errorCode: null,
      outcome: "restarted",
      status: { activeAccountId: null, mode: "native-manual" },
    });
    expect(order).toEqual(["credential-relinquished", "profile-removed"]);
  });

  it("verifies against the current router and never returns paths", async () => {
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi
        .fn()
        .mockResolvedValue({ ...status, code: "connected-and-healthy", router: "healthy" }),
      connect: vi.fn(),
      disconnect: vi.fn(),
      repair: vi.fn(),
    };
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({
        status: "found",
        candidate: { path: "/bin/codex", source: "path", launchMode: "direct" },
      }),
      router: {
        connection: () => ({ baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "secret" }),
      },
      desktopRestarter: restarter(),
      sessionRetag: sessionRetag(),
    });

    const result = await actions.status();
    expect(result).toMatchObject({
      code: "connected-and-healthy",
      router: "healthy",
      cli: "found",
    });
    expect(JSON.stringify(result)).not.toContain("/private");
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(service.verify).toHaveBeenCalledWith({
      baseUrl: "http://127.0.0.1:1456/v1",
      bearerToken: "secret",
    });
  });

  it("fails connect closed when the router is not running", async () => {
    const service = {
      inspect: vi
        .fn()
        .mockResolvedValue({ ...status, code: "not-connected", managed: false, bound: false }),
      verify: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      repair: vi.fn(),
    };
    const result = await new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter: restarter(vi.fn().mockResolvedValue("not-found")),
      sessionRetag: sessionRetag(),
    }).connect();
    expect(result).toMatchObject({ changed: false, errorCode: "router-unavailable" });
    expect(service.connect).not.toHaveBeenCalled();
  });

  it("preserves the restart requirement returned by a successful connection", async () => {
    const connection = {
      baseUrl: "http://127.0.0.1:1456/v1",
      bearerToken: "secret",
    };
    const connectedStatus = {
      ...status,
      code: "connected-and-healthy" as const,
      router: "healthy" as const,
      restartRequired: true,
    };
    const service = {
      inspect: vi.fn(),
      verify: vi.fn(),
      connect: vi.fn().mockResolvedValue({ changed: true, status: connectedStatus }),
      disconnect: vi.fn(),
      repair: vi.fn(),
    };
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({
        status: "found",
        candidate: { path: "/bin/codex", source: "path", launchMode: "direct" },
      }),
      router: { connection: () => connection },
      desktopRestarter: restarter(),
      sessionRetag: sessionRetag(),
    });

    const result = await actions.connect();
    expect(result).toMatchObject({
      changed: true,
      errorCode: null,
      status: {
        code: "connected-and-healthy",
        router: "healthy",
        restartRequired: true,
      },
    });
    expect(service.connect).toHaveBeenCalledWith({ consent: true, connection });
    expect(service.inspect).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("/private");
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("does not change the Codex binding while an independent Codex process is active", async () => {
    const service = {
      inspect: vi
        .fn()
        .mockResolvedValue({ ...status, code: "not-connected", managed: false, bound: false }),
      verify: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      repair: vi.fn(),
    };
    const desktopRestarter = restarter();
    desktopRestarter.preflightStoppedAction.mockResolvedValue("codex-cli-running");
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({
        status: "found",
        candidate: { path: "/bin/codex", source: "path", launchMode: "direct" },
      }),
      router: {
        connection: () => ({ baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "secret" }),
      },
      desktopRestarter,
      sessionRetag: sessionRetag(),
    });

    await expect(actions.connect()).resolves.toMatchObject({
      changed: false,
      errorCode: "codex-processes-running",
      status: { code: "not-connected" },
    });
    expect(service.connect).not.toHaveBeenCalled();
  });

  it("reconciles only an existing managed binding with the active router profile", async () => {
    const connection = {
      baseUrl: "http://127.0.0.1:1456/v1",
      bearerToken: "secret",
      supportsWebSockets: false,
    };
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn().mockResolvedValue({ changed: true, status }),
      disconnect: vi.fn(),
      repair: vi.fn(),
    };
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => connection },
      desktopRestarter: restarter(vi.fn().mockResolvedValue("not-found")),
      sessionRetag: sessionRetag(),
    });

    await expect(actions.reconcileManagedBinding()).resolves.toBe("updated");
    expect(service.connect).toHaveBeenCalledWith({ consent: true, connection });

    service.inspect.mockResolvedValue({ ...status, managed: false });
    await expect(actions.reconcileManagedBinding()).resolves.toBe("not-managed");
    expect(service.connect).toHaveBeenCalledTimes(1);
  });

  it("auto-adopts a verified device-only profile change without changing mode", async () => {
    const connection = {
      baseUrl: "http://127.0.0.1:1456/v1",
      bearerToken: "secret",
      supportsWebSockets: false,
    };
    const adoptBinding = vi.fn().mockResolvedValue({ changed: true, status });
    const adoptNative = vi.fn().mockResolvedValue(undefined);
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn().mockResolvedValue({ changed: true, status }),
      disconnect: vi.fn(),
      repair: vi.fn(),
      adoptUnverifiedProfile: adoptBinding,
    };
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => connection },
      desktopRestarter: restarter(),
      sessionRetag: sessionRetag(),
      nativeAuthMode: {
        status: vi
          .fn()
          .mockResolvedValueOnce({
            mode: "automatic-router" as const,
            activeAccountId: null,
            observedAccount: null,
            available: false,
            errorCode: "native-profile-changed" as const,
            profileAdoptionAvailable: true,
          })
          .mockResolvedValue({
            mode: "automatic-router" as const,
            activeAccountId: null,
            observedAccount: null,
            available: true,
            errorCode: null,
          }),
        adoptCurrentNativeProfile: adoptNative,
        importCurrentAccount: vi.fn(),
        preflightAccount: vi.fn(),
        preflightActiveAccountRemoval: vi.fn(),
        preflightAutomaticRestore: vi.fn(),
        activateAccountWhileStopped: vi.fn(),
        removeActiveAccountWhileStopped: vi.fn(),
        restoreAutomaticWhileStopped: vi.fn(),
        interfaceAccountId: vi.fn().mockReturnValue("account-a"),
        selectInterfaceAccount: vi.fn(),
        activateInterfaceAccountWhileStopped: vi.fn(),
        restoreAutomaticBaselineWhileStopped: vi.fn(),
      },
    });

    await expect(actions.reconcileManagedBinding()).resolves.toBe("updated");
    expect(adoptBinding).toHaveBeenCalledOnce();
    expect(adoptNative).toHaveBeenCalledWith({ allowManagedBinding: true });
    expect(service.connect).toHaveBeenCalledWith({ consent: true, connection });
  });

  it("does not reconcile a managed binding while native auth recovery is required", async () => {
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      repair: vi.fn(),
    };
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: {
        connection: () => ({ baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "secret" }),
      },
      desktopRestarter: restarter(),
      sessionRetag: sessionRetag(),
      nativeAuthMode: {
        status: vi.fn().mockResolvedValue({
          mode: "automatic-router" as const,
          activeAccountId: null,
          observedAccount: null,
          available: false,
          errorCode: "recovery-required" as const,
        }),
        importCurrentAccount: vi.fn(),
        preflightAccount: vi.fn(),
        preflightActiveAccountRemoval: vi.fn(),
        preflightAutomaticRestore: vi.fn(),
        activateAccountWhileStopped: vi.fn(),
        removeActiveAccountWhileStopped: vi.fn(),
        restoreAutomaticWhileStopped: vi.fn(),
        interfaceAccountId: vi.fn().mockReturnValue(null),
        selectInterfaceAccount: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000071"),
        activateInterfaceAccountWhileStopped: vi.fn(),
        restoreAutomaticBaselineWhileStopped: vi.fn(),
      },
    });

    await expect(actions.reconcileManagedBinding()).resolves.toBe("recovery-required");
    expect(service.inspect).not.toHaveBeenCalled();
    expect(service.connect).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "recovers native auth without touching history (history repair=%s)",
    async (repairRequired) => {
      const order: string[] = [];
      const connection = { baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "secret" };
      const service = {
        inspect: vi.fn().mockResolvedValue(status),
        verify: vi.fn(),
        connect: vi.fn(() => {
          order.push("binding");
          return Promise.resolve({
            changed: true,
            status: {
              ...status,
              code: "connected-and-healthy" as const,
              router: "healthy" as const,
            },
          });
        }),
        disconnect: vi.fn(),
        repair: vi.fn(),
      };
      let recoveryRequired = true;
      const restoreAutomaticWhileStopped = vi.fn(() => {
        order.push("credential");
        recoveryRequired = false;
        return Promise.resolve();
      });
      const retag = sessionRetag();
      retag.status.mockResolvedValue({
        ...historyStatus,
        repairRequired,
        forward: {
          ...historyStatus.forward,
          jsonlFilesMatched: 1,
          jsonlRecordsMatched: 1,
        },
      });
      retag.apply.mockImplementation(() => {
        order.push("history");
        return Promise.resolve({ ...emptyPreview, changed: true });
      });
      const actions = new DesktopIntegrationActions({
        service,
        discover: () => ({ status: "not-found", searchedPaths: [] }),
        router: { connection: () => connection },
        desktopRestarter: restarter(),
        sessionRetag: retag,
        nativeAuthMode: {
          status: vi.fn(() =>
            Promise.resolve({
              mode: "automatic-router" as const,
              activeAccountId: null,
              observedAccount: null,
              available: !recoveryRequired,
              errorCode: recoveryRequired ? ("recovery-required" as const) : null,
            }),
          ),
          importCurrentAccount: vi.fn(),
          preflightAccount: vi.fn(),
          preflightActiveAccountRemoval: vi.fn(),
          preflightAutomaticRestore: vi.fn(),
          activateAccountWhileStopped: vi.fn(),
          removeActiveAccountWhileStopped: vi.fn(),
          restoreAutomaticWhileStopped,
          interfaceAccountId: vi.fn().mockReturnValue(null),
          selectInterfaceAccount: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000071"),
          activateInterfaceAccountWhileStopped: vi.fn(),
          restoreAutomaticBaselineWhileStopped: vi.fn(),
        },
      });

      await expect(actions.recoverNativeIntegration()).resolves.toMatchObject({
        outcome: "restarted",
        errorCode: null,
        status: { available: true, errorCode: null },
      });
      expect(order).toEqual(["credential", "binding"]);
      expect(service.connect).toHaveBeenCalledWith({ consent: true, connection });
      expect(retag.status).not.toHaveBeenCalled();
      expect(retag.apply).not.toHaveBeenCalled();
      expect(retag.reverse).not.toHaveBeenCalled();
    },
  );

  it("preserves the credential failure during recovery without scanning history", async () => {
    const retag = sessionRetag();
    retag.status.mockResolvedValue({ ...historyStatus, repairRequired: true });
    const desktopRestarter = restarter();
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: {
        connection: () => ({ baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "secret" }),
      },
      desktopRestarter,
      sessionRetag: retag,
      nativeAuthMode: {
        status: vi.fn().mockResolvedValue({
          mode: "automatic-router" as const,
          activeAccountId: null,
          observedAccount: null,
          available: false,
          errorCode: "recovery-required" as const,
        }),
        importCurrentAccount: vi.fn(),
        preflightAccount: vi.fn(),
        preflightActiveAccountRemoval: vi.fn(),
        preflightAutomaticRestore: vi.fn(),
        activateAccountWhileStopped: vi.fn(),
        removeActiveAccountWhileStopped: vi.fn(),
        restoreAutomaticWhileStopped: vi
          .fn()
          .mockRejectedValue(new NativeAuthModeError("native-profile-changed", "profile moved")),
        interfaceAccountId: vi.fn().mockReturnValue(null),
        selectInterfaceAccount: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000071"),
        activateInterfaceAccountWhileStopped: vi.fn(),
        restoreAutomaticBaselineWhileStopped: vi.fn(),
      },
    });

    await expect(actions.recoverNativeIntegration()).resolves.toMatchObject({
      outcome: "stopped-action-failed",
      errorCode: "native-profile-changed",
      failurePhase: "credential",
      status: { errorCode: "recovery-required" },
    });
    expect(desktopRestarter.restartWithCodexStopped).toHaveBeenCalledOnce();
    expect(retag.status).not.toHaveBeenCalled();
  });

  it("reports missing native login after recovery launch without restoring history", async () => {
    const connection = { baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "secret" };
    const retag = sessionRetag();
    retag.status.mockResolvedValue({
      ...historyStatus,
      forward: {
        ...historyStatus.forward,
        jsonlFilesMatched: 1,
        jsonlRecordsMatched: 1,
      },
    });
    retag.apply.mockRejectedValue(
      new CodexSessionRetagError("operation-failed", "injected history failure"),
    );
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn().mockResolvedValue({
        changed: true,
        status: { ...status, code: "connected-and-healthy" as const, router: "healthy" as const },
      }),
      disconnect: vi.fn().mockResolvedValue({ changed: true, status }),
      repair: vi.fn(),
    };
    let recoveryRequired = true;
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => connection },
      desktopRestarter: restarter(),
      sessionRetag: retag,
      nativeAuthMode: {
        status: vi.fn(() =>
          Promise.resolve({
            mode: "automatic-router" as const,
            activeAccountId: null,
            observedAccount: null,
            available: false,
            errorCode: recoveryRequired
              ? ("recovery-required" as const)
              : ("native-auth-missing" as const),
          }),
        ),
        importCurrentAccount: vi.fn(),
        preflightAccount: vi.fn(),
        preflightActiveAccountRemoval: vi.fn(),
        preflightAutomaticRestore: vi.fn(),
        activateAccountWhileStopped: vi.fn(),
        removeActiveAccountWhileStopped: vi.fn(),
        restoreAutomaticWhileStopped: vi.fn(() => {
          recoveryRequired = false;
          return Promise.resolve();
        }),
        interfaceAccountId: vi.fn().mockReturnValue(null),
        selectInterfaceAccount: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000071"),
        activateInterfaceAccountWhileStopped: vi.fn(),
        restoreAutomaticBaselineWhileStopped: vi.fn(),
      },
    });

    await expect(actions.recoverNativeIntegration()).resolves.toMatchObject({
      outcome: "restarted",
      errorCode: "native-auth-missing",
      failurePhase: "credential",
    });
    expect(service.disconnect).not.toHaveBeenCalled();
    expect(retag.apply).not.toHaveBeenCalled();
  });

  it("projects only the bounded desktop restart outcome", async () => {
    const restart = vi.fn().mockResolvedValue("restarted" as const);
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter: restarter(restart),
      sessionRetag: sessionRetag(),
    });

    await expect(actions.restartCodex(false)).resolves.toEqual({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "not-requested",
    });
    expect(restart).toHaveBeenCalledOnce();
  });

  it("does not report a successful restart when the native login is missing after launch", async () => {
    const account = accountId("00000000-0000-4000-8000-000000000081");
    const nativeStatus = vi
      .fn()
      .mockResolvedValueOnce({
        mode: "native-manual" as const,
        activeAccountId: account,
        observedAccount: null,
        available: true,
        errorCode: null,
      })
      .mockResolvedValueOnce({
        mode: "native-manual" as const,
        activeAccountId: account,
        observedAccount: null,
        available: false,
        errorCode: "native-auth-missing" as const,
      });
    const restart = vi.fn().mockResolvedValue("restarted" as const);
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter: restarter(restart),
      sessionRetag: sessionRetag(),
      nativeAuthMode: {
        status: nativeStatus,
        importCurrentAccount: vi.fn(),
        preflightAccount: vi.fn(),
        preflightActiveAccountRemoval: vi.fn(),
        preflightAutomaticRestore: vi.fn(),
        activateAccountWhileStopped: vi.fn(),
        removeActiveAccountWhileStopped: vi.fn(),
        restoreAutomaticWhileStopped: vi.fn(),
        interfaceAccountId: vi.fn().mockReturnValue(account),
        selectInterfaceAccount: vi.fn().mockResolvedValue(account),
        activateInterfaceAccountWhileStopped: vi.fn(),
        restoreAutomaticBaselineWhileStopped: vi.fn(),
      },
    });

    await expect(actions.restartCodex(false)).resolves.toMatchObject({
      outcome: "restarted",
      errorCode: "native-auth-missing",
      failurePhase: "credential",
      historyOutcome: "not-requested",
    });
    expect(restart).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "reapplies the managed binding and preserves binding failure (failed=%s)",
    async (failedBinding) => {
      const desktopRestarter = restarter();
      const service = {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn().mockResolvedValue({
          changed: false,
          status: { ...status, code: "connected-and-healthy", router: "healthy" },
        }),
        disconnect: vi.fn(),
        repair: vi.fn(),
      };
      if (failedBinding)
        service.connect.mockRejectedValueOnce(
          new CodexIntegrationError("configuration-conflict", "managed keys changed"),
        );
      const actions = new DesktopIntegrationActions({
        service,
        discover: () => ({ status: "not-found", searchedPaths: [] }),
        router: {
          connection: () => ({ baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "secret" }),
        },
        desktopRestarter,
        sessionRetag: sessionRetag(),
        nativeAuthMode: {
          status: vi.fn().mockResolvedValue({
            mode: "automatic-router" as const,
            activeAccountId: null,
            observedAccount: null,
            available: true,
            errorCode: null,
          }),
          importCurrentAccount: vi.fn(),
          preflightAccount: vi.fn(),
          preflightActiveAccountRemoval: vi.fn(),
          activateAccountWhileStopped: vi.fn(),
          removeActiveAccountWhileStopped: vi.fn(),
          preflightAutomaticRestore: vi.fn(),
          restoreAutomaticWhileStopped: vi.fn(),
          interfaceAccountId: vi.fn().mockReturnValue(null),
          selectInterfaceAccount: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000071"),
          activateInterfaceAccountWhileStopped: vi.fn(),
          restoreAutomaticBaselineWhileStopped: vi.fn(),
        },
      });

      await expect(actions.restartCodex(false)).resolves.toEqual(
        failedBinding
          ? {
              apiVersion: 1,
              outcome: "stopped-action-failed",
              historyOutcome: "not-requested",
              errorCode: "configuration-conflict",
              failurePhase: "binding",
            }
          : {
              apiVersion: 1,
              outcome: "restarted",
              historyOutcome: "not-requested",
            },
      );
      expect(service.connect).toHaveBeenCalledWith({
        consent: true,
        connection: { baseUrl: "http://127.0.0.1:1456/v1", bearerToken: "secret" },
      });
      expect(desktopRestarter.restart).not.toHaveBeenCalled();
    },
  );

  it("migrates chat metadata only inside the confirmed stopped-Codex window", async () => {
    const retag = sessionRetag();
    retag.apply.mockResolvedValue({
      ...emptyPreview,
      changed: true,
      jsonlFilesUpdated: 1,
      sqliteRowsUpdated: 0,
      backupId: "backup-id",
    });
    const desktopRestarter = restarter();
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: retag,
    });

    await expect(actions.restartCodex(true)).resolves.toEqual({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "migrated",
    });
    expect(desktopRestarter.restart).not.toHaveBeenCalled();
    expect(desktopRestarter.restartWithCodexStopped).toHaveBeenCalledOnce();
    expect(retag.apply).toHaveBeenCalledWith({ confirmed: true, codexClosed: true });
  });

  it("restores the journal-selected history backup only inside the stopped-Codex window", async () => {
    const retag = sessionRetag();
    const desktopRestarter = restarter();
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: retag,
    });

    await expect(actions.restoreSessionHistory()).resolves.toEqual({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "restored",
    });
    expect(desktopRestarter.restart).not.toHaveBeenCalled();
    expect(retag.restoreLatest).toHaveBeenCalledWith({
      confirmed: true,
      codexClosed: true,
    });
  });

  it("adopts verified current history only inside the stopped-Codex window", async () => {
    const retag = sessionRetag();
    const desktopRestarter = restarter();
    const actions = new DesktopIntegrationActions({
      service: {
        inspect: vi.fn(),
        verify: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        repair: vi.fn(),
      },
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: retag,
    });

    await expect(actions.adoptSessionHistory()).resolves.toEqual({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "adopted",
    });
    expect(retag.adoptVerifiedCurrentState).toHaveBeenCalledWith({
      confirmed: true,
      codexClosed: true,
    });
  });

  it("reverses migrated chats and disconnects as one stopped-Codex workflow", async () => {
    const disconnectedStatus = {
      ...status,
      code: "not-connected" as const,
      managed: false,
      bound: false,
      restartRequired: true,
    };
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn().mockResolvedValue({ changed: true, status: disconnectedStatus }),
      repair: vi.fn(),
    };
    const retag = sessionRetag();
    retag.status.mockResolvedValue({
      ...historyStatus,
      reverse: {
        ...historyStatus.reverse,
        jsonlFilesScanned: 1,
        jsonlFilesMatched: 1,
        jsonlRecordsMatched: 1,
      },
    });
    const order: string[] = [];
    retag.reverse.mockImplementation(() => {
      order.push("reverse");
      return Promise.resolve({ ...historyStatus.reverse, changed: true });
    });
    service.disconnect.mockImplementation(() => {
      order.push("disconnect");
      return Promise.resolve({ changed: true, status: disconnectedStatus });
    });
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter: restarter(),
      sessionRetag: retag,
    });

    await expect(actions.disconnect(true)).resolves.toMatchObject({
      changed: true,
      errorCode: null,
      status: { code: "not-connected", restartRequired: false },
    });
    expect(order).toEqual(["reverse", "disconnect"]);
    expect(retag.reverse).toHaveBeenCalledWith({ confirmed: true, codexClosed: true });
  });

  it("preserves the typed chat-history failure returned from a stopped workflow", async () => {
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      repair: vi.fn(),
    };
    const retag = sessionRetag();
    retag.status.mockResolvedValue({
      ...historyStatus,
      reverse: {
        ...historyStatus.reverse,
        jsonlFilesScanned: 1,
        jsonlFilesMatched: 1,
        jsonlRecordsMatched: 1,
      },
    });
    retag.reverse.mockRejectedValue(
      new CodexSessionRetagError(
        "operation-failed",
        "Insufficient storage for a reversible chat-history update",
        { stage: "backup", causeCode: "insufficient-storage" },
      ),
    );
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter: restarter(),
      sessionRetag: retag,
    });

    await expect(actions.disconnect(true)).resolves.toMatchObject({
      changed: false,
      errorCode: "history-operation-failed",
      desktopOutcome: "stopped-action-failed",
      failureStage: "backup",
      failureCause: "insufficient-storage",
    });
    expect(service.disconnect).not.toHaveBeenCalled();
  });

  it("restores the native binding even when another Codex process defers chat restoration", async () => {
    const disconnectedStatus = {
      ...status,
      code: "not-connected" as const,
      managed: false,
      bound: false,
      restartRequired: true,
    };
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn().mockResolvedValue({ changed: true, status: disconnectedStatus }),
      repair: vi.fn(),
    };
    const retag = sessionRetag();
    retag.status.mockResolvedValue({
      ...historyStatus,
      reverse: {
        ...historyStatus.reverse,
        jsonlFilesScanned: 1,
        jsonlFilesMatched: 1,
        jsonlRecordsMatched: 1,
      },
    });
    const desktopRestarter = {
      preflightStoppedAction: vi.fn().mockResolvedValue("ready" as const),
      restart: vi.fn(),
      restartWithCodexStopped: vi.fn().mockResolvedValue("codex-cli-running" as const),
    };
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: retag,
    });

    await expect(actions.disconnect(true)).resolves.toMatchObject({
      changed: true,
      errorCode: "history-processes-running",
      status: { code: "not-connected", restartRequired: true },
    });
    expect(retag.reverse).not.toHaveBeenCalled();
    expect(service.disconnect).toHaveBeenCalledOnce();
  });

  it("restores the native binding when Codex misses the graceful quit deadline", async () => {
    const disconnectedStatus = {
      ...status,
      code: "not-connected" as const,
      managed: false,
      bound: false,
      restartRequired: true,
    };
    const service = {
      inspect: vi.fn().mockResolvedValue(status),
      verify: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn().mockResolvedValue({ changed: true, status: disconnectedStatus }),
      repair: vi.fn(),
    };
    const retag = sessionRetag();
    retag.status.mockResolvedValue({
      ...historyStatus,
      reverse: {
        ...historyStatus.reverse,
        jsonlFilesScanned: 25,
        jsonlFilesMatched: 25,
        jsonlRecordsMatched: 25,
      },
    });
    const desktopRestarter = {
      preflightStoppedAction: vi.fn().mockResolvedValue("ready" as const),
      restart: vi.fn(),
      restartWithCodexStopped: vi.fn().mockResolvedValue("quit-timeout" as const),
    };
    const actions = new DesktopIntegrationActions({
      service,
      discover: () => ({ status: "not-found", searchedPaths: [] }),
      router: { connection: () => null },
      desktopRestarter,
      sessionRetag: retag,
    });

    await expect(actions.disconnect(true)).resolves.toMatchObject({
      changed: true,
      errorCode: "history-stop-failed",
      desktopOutcome: "quit-timeout",
      status: { code: "not-connected", restartRequired: true },
    });
    expect(retag.reverse).not.toHaveBeenCalled();
    expect(service.disconnect).toHaveBeenCalledOnce();
  });
});
