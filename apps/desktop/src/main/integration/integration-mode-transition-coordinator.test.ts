import type {
  CodexIntegrationService,
  CodexIntegrationStatus,
  CodexRouterConnection,
  CodexSessionRetagService,
  CodexSessionRetagStatus,
} from "@codex-switcher/codex-integration";
import { CodexIntegrationError } from "@codex-switcher/codex-integration";
import { accountId } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import type { CodexDesktopRestarter } from "./codex-desktop-restarter.js";
import {
  IntegrationModeTransitionCoordinator,
  type IntegrationModeTransitionFailureDiagnostic,
  type IntegrationModeTransitionStepDiagnostic,
  type IntegrationModeTransitionResult,
  type WindowsFileStoreSetup,
} from "./integration-mode-transition-coordinator.js";
import {
  NativeAuthModeError,
  type NativeAuthModeManager,
  type NativeAuthModeStatus,
} from "./native-auth-mode.js";

const ACCOUNT = "00000000-0000-4000-8000-000000000081";
const CONNECTION: CodexRouterConnection = {
  baseUrl: "http://127.0.0.1:4242/v1",
  bearerToken: "test-only-local-capability",
};

const integrationStatus = {
  managed: true,
  bound: true,
} as CodexIntegrationStatus;

const preview = {
  sourceProvider: "openai",
  targetProvider: "codex-switcher",
  jsonlFilesScanned: 1,
  jsonlFilesMatched: 1,
  jsonlRecordsMatched: 1,
  sqliteDatabasesScanned: 1,
  sqliteDatabasesMatched: 0,
  sqliteRowsMatched: 0,
  methods: ["jsonl"],
} as const;

const historyStatus: CodexSessionRetagStatus = {
  forward: preview,
  reverse: {
    ...preview,
    sourceProvider: "codex-switcher",
    targetProvider: "openai",
  },
  repairRequired: false,
  backupAvailable: true,
};

function harness(
  options: {
    readonly activationError?: Error;
    readonly automaticPreflightError?: Error;
    readonly onFailure?: (failure: IntegrationModeTransitionFailureDiagnostic) => void;
    readonly onStep?: (event: IntegrationModeTransitionStepDiagnostic) => void;
    readonly reconnectError?: Error;
    readonly previousMode?: NativeAuthModeStatus;
    readonly repairRequired?: boolean;
    readonly routerStopped?: boolean;
    readonly seamlessProvider?: true;
    readonly windowsFileStoreSetup?: WindowsFileStoreSetup;
  } = {},
) {
  const order: string[] = [];
  const service = {
    inspect: vi
      .fn()
      .mockResolvedValue(
        options.repairRequired
          ? { ...integrationStatus, code: "repair-required", managed: false }
          : integrationStatus,
      ),
    adoptUnverifiedProfile: vi.fn(() => {
      order.push("binding-profile-adopt");
      return Promise.resolve();
    }),
    connect: vi.fn(() => {
      order.push("connect");
      if (order.includes("disconnect") && options.reconnectError !== undefined) {
        return Promise.reject(options.reconnectError);
      }
      return Promise.resolve(undefined);
    }),
    disconnect: vi.fn(() => {
      order.push("disconnect");
      return Promise.resolve();
    }),
  } as unknown as Pick<CodexIntegrationService, "inspect" | "connect" | "disconnect">;
  const sessionRetag = {
    status: vi.fn().mockResolvedValue(historyStatus),
    apply: vi.fn(() => {
      order.push("history-apply");
      return Promise.resolve({ changed: true });
    }),
    reverse: vi.fn(() => {
      order.push("history-reverse");
      return Promise.resolve({ changed: true });
    }),
  } as unknown as Pick<CodexSessionRetagService, "status" | "apply" | "reverse">;
  const nativeAuthMode = {
    status: vi.fn().mockResolvedValue(
      options.previousMode ?? {
        mode: "automatic-router",
        activeAccountId: null,
        available: true,
        errorCode: null,
      },
    ),
    preflightAccount: vi.fn().mockResolvedValue(undefined),
    preflightActiveAccountRemoval: vi.fn().mockResolvedValue(undefined),
    preflightAutomaticRestore: vi.fn(() =>
      options.automaticPreflightError === undefined
        ? Promise.resolve()
        : Promise.reject(options.automaticPreflightError),
    ),
    activateAccountWhileStopped: vi.fn(() => {
      order.push("native-activate");
      return options.activationError === undefined
        ? Promise.resolve()
        : Promise.reject(options.activationError);
    }),
    removeActiveAccountWhileStopped: vi.fn(() => {
      order.push("native-remove-active");
      return options.activationError === undefined
        ? Promise.resolve()
        : Promise.reject(options.activationError);
    }),
    restoreAutomaticWhileStopped: vi.fn(() => {
      order.push("native-restore");
      return Promise.resolve();
    }),
    interfaceAccountId: vi.fn().mockReturnValue(null),
    selectInterfaceAccount: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000071"),
    activateInterfaceAccountWhileStopped: vi.fn(() => {
      order.push("interface-install");
      return Promise.resolve();
    }),
    restoreAutomaticBaselineWhileStopped: vi.fn(() => {
      order.push("interface-rollback");
      return Promise.resolve();
    }),
    adoptCurrentNativeProfile: vi.fn(() => {
      order.push("native-profile-adopt");
      return Promise.resolve();
    }),
  } as unknown as Pick<
    NativeAuthModeManager,
    | "status"
    | "preflightAccount"
    | "preflightActiveAccountRemoval"
    | "preflightAutomaticRestore"
    | "activateAccountWhileStopped"
    | "removeActiveAccountWhileStopped"
    | "restoreAutomaticWhileStopped"
    | "interfaceAccountId"
    | "selectInterfaceAccount"
    | "activateInterfaceAccountWhileStopped"
    | "restoreAutomaticBaselineWhileStopped"
    | "adoptCurrentNativeProfile"
  >;
  const desktopRestarter = {
    restartWithCodexStopped: vi.fn(
      async (action: () => Promise<void>): Promise<"restarted" | "stopped-action-failed"> => {
        order.push("codex-stopped");
        try {
          await action();
          order.push("codex-launched");
          return "restarted";
        } catch {
          order.push("codex-left-stopped");
          return "stopped-action-failed";
        }
      },
    ),
  } as Pick<CodexDesktopRestarter, "restartWithCodexStopped">;
  const coordinator = new IntegrationModeTransitionCoordinator({
    service,
    router: {
      connection: () =>
        options.routerStopped === true
          ? null
          : options.seamlessProvider === true
            ? { ...CONNECTION, nativeProviderDiagnostic: true }
            : CONNECTION,
    },
    ...(options.seamlessProvider === true ? { seamlessProvider: true } : {}),
    desktopRestarter,
    nativeAuthMode,
    ...(options.windowsFileStoreSetup === undefined
      ? {}
      : { windowsFileStoreSetup: options.windowsFileStoreSetup }),
    ...(options.onFailure === undefined ? {} : { onFailure: options.onFailure }),
    ...(options.onStep === undefined ? {} : { onStep: options.onStep }),
  });
  return { coordinator, order, service, sessionRetag, nativeAuthMode, desktopRestarter };
}

function expectSuccess(result: IntegrationModeTransitionResult): void {
  expect(result).toEqual({
    outcome: "restarted",
    errorCode: null,
    failurePhase: null,
  });
}

describe("IntegrationModeTransitionCoordinator", () => {
  it.each(["openai", "codex-switcher"] as const)(
    "restores the exact prior %s route when native credential installation fails",
    async (chatHistoryTarget) => {
      const state = harness({
        seamlessProvider: true,
        activationError: new NativeAuthModeError("operation-failed", "test failure"),
      });
      vi.mocked(state.service.inspect).mockResolvedValue({
        ...integrationStatus,
        chatHistoryTarget,
      });
      await expect(state.coordinator.activateNativeAccount(ACCOUNT)).resolves.toMatchObject({
        outcome: "restarted",
        errorCode: "operation-failed",
        failurePhase: "credential",
      });
      const { disconnect, connect } = vi.mocked(state.service);
      expect(disconnect).toHaveBeenCalledWith(undefined, "native-mode");
      expect(connect).toHaveBeenCalledWith({
        consent: true,
        connection: { ...CONNECTION, nativeProviderDiagnostic: chatHistoryTarget === "openai" },
      });
      expect(state.order).toEqual([
        "codex-stopped",
        "disconnect",
        "native-activate",
        "connect",
        "codex-launched",
      ]);
    },
  );

  function fileStoreHarness(configure = true) {
    const undo = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const prepare = vi.fn<WindowsFileStoreSetup["prepare"]>().mockResolvedValue(undo);
    const assertPolicy = vi
      .fn<WindowsFileStoreSetup["assertPolicy"]>()
      .mockResolvedValue(undefined);
    const verify = vi.fn<WindowsFileStoreSetup["verify"]>().mockResolvedValue(undefined);
    const state = harness({
      windowsFileStoreSetup: { assertPolicy, prepare, verify },
    });
    vi.mocked(state.service.inspect).mockResolvedValue({
      ...integrationStatus,
      code: "not-connected",
      managed: false,
      bound: false,
    });
    vi.mocked(state.nativeAuthMode.status).mockImplementation(() =>
      Promise.resolve(
        state.order.includes("interface-install")
          ? {
              mode: "automatic-router",
              activeAccountId: accountId("00000000-0000-4000-8000-000000000071"),
              observedAccount: null,
              available: true,
              errorCode: null,
            }
          : {
              mode: "automatic-router",
              activeAccountId: null,
              observedAccount: null,
              available: false,
              errorCode: configure ? "credential-store-unsupported" : "native-auth-missing",
              ...(configure ? { fileStoreSetupAvailable: true as const } : {}),
            },
      ),
    );
    return { ...state, assertPolicy, prepare, verify, undo };
  }

  it("does not stop Codex or write its config without file-store consent", async () => {
    const state = fileStoreHarness();
    await expect(state.coordinator.activateAutomaticIntegration()).resolves.toMatchObject({
      errorCode: "credential-store-unsupported",
      outcome: null,
    });
    expect(state.desktopRestarter.restartWithCodexStopped).not.toHaveBeenCalled();
    expect(state.prepare).not.toHaveBeenCalled();
  });

  it("prepares and verifies Windows sign-in before connecting or reopening Codex", async () => {
    const state = fileStoreHarness();
    state.prepare.mockImplementation(() => {
      state.order.push("prepare");
      return Promise.resolve(state.undo);
    });
    state.verify.mockImplementation(() => {
      state.order.push("verify");
      return Promise.resolve();
    });
    expectSuccess(await state.coordinator.activateAutomaticIntegration(true));
    expect(state.order).toEqual([
      "codex-stopped",
      "prepare",
      "native-restore",
      "interface-install",
      "verify",
      "connect",
      "codex-launched",
    ]);
    expect(state.undo).not.toHaveBeenCalled();
  });

  it("does not change sign-in or bind the router when managed policy rejects setup", async () => {
    const state = fileStoreHarness();
    state.assertPolicy.mockRejectedValue(
      new NativeAuthModeError("file-store-policy-blocked", "restricted"),
    );
    await expect(state.coordinator.activateAutomaticIntegration(true)).resolves.toMatchObject({
      errorCode: "file-store-policy-blocked",
    });
    expect(state.service.connect).not.toHaveBeenCalled();
    expect(state.prepare).not.toHaveBeenCalled();
    expect(state.nativeAuthMode.activateInterfaceAccountWhileStopped).not.toHaveBeenCalled();
  });

  it("rolls back the sign-in and file store if verification fails", async () => {
    const state = fileStoreHarness();
    state.verify.mockRejectedValue(
      new NativeAuthModeError("file-store-setup-failed", "unverified"),
    );
    state.undo.mockImplementation(() => {
      state.order.push("config-rollback");
      return Promise.resolve();
    });
    await expect(state.coordinator.activateAutomaticIntegration(true)).resolves.toMatchObject({
      errorCode: "file-store-setup-failed",
    });
    expect(state.service.connect).not.toHaveBeenCalled();
    expect(state.nativeAuthMode.restoreAutomaticBaselineWhileStopped).toHaveBeenCalledWith(true);
    expect(state.order.slice(-3)).toEqual([
      "interface-rollback",
      "config-rollback",
      "codex-launched",
    ]);
  });

  it("verifies an existing file setting without editing it and leaves Codex closed if binding needs repair", async () => {
    const state = fileStoreHarness(false);
    vi.mocked(state.service.connect).mockRejectedValue(
      new CodexIntegrationError("repair-required", "binding drifted"),
    );
    await expect(state.coordinator.activateAutomaticIntegration()).resolves.toMatchObject({
      outcome: "stopped-action-failed",
      errorCode: "integration-repair-required",
    });
    expect(state.prepare).not.toHaveBeenCalled();
    expect(state.verify).toHaveBeenCalledOnce();
    expect(state.order.at(-1)).toBe("codex-left-stopped");
  });

  it("restores binding, sign-in and config in order after a confirmed launch rejection", async () => {
    const state = fileStoreHarness();
    state.undo.mockImplementation(() => {
      state.order.push("config-rollback");
      return Promise.resolve();
    });
    vi.mocked(state.desktopRestarter.restartWithCodexStopped).mockImplementation(
      async (run, rollback) => {
        await run?.();
        await rollback?.();
        return "launch-failed";
      },
    );
    await expect(state.coordinator.activateAutomaticIntegration(true)).resolves.toMatchObject({
      outcome: "launch-failed",
      errorCode: "operation-failed",
    });
    expect(state.order.slice(-3)).toEqual(["disconnect", "interface-rollback", "config-rollback"]);
  });
  it("can leave automatic mode when the router is stopped", async () => {
    const state = harness({ routerStopped: true });
    expectSuccess(await state.coordinator.activateNativeAccount(ACCOUNT));
    expect(state.order).toEqual([
      "codex-stopped",
      "disconnect",
      "native-activate",
      "codex-launched",
    ]);
    expect(state.sessionRetag.status).not.toHaveBeenCalled();
  });

  it("does not relaunch after a failed offline exit whose binding cannot be compensated", async () => {
    const state = harness({
      routerStopped: true,
      activationError: new NativeAuthModeError("credential-incomplete", "unusable saved account"),
    });
    await expect(state.coordinator.activateNativeAccount(ACCOUNT)).resolves.toMatchObject({
      outcome: "stopped-action-failed",
      errorCode: "compensation-failed",
      failurePhase: "compensation",
    });
    expect(state.order.at(-1)).toBe("codex-left-stopped");
  });

  it("relinquishes an active native account in one stopped-Codex window", async () => {
    const state = harness({
      previousMode: {
        mode: "native-manual",
        activeAccountId: accountId(ACCOUNT),
        observedAccount: null,
        available: true,
        errorCode: null,
      },
    });

    expectSuccess(await state.coordinator.removeActiveNativeAccount(ACCOUNT, null));

    expect(state.nativeAuthMode.preflightActiveAccountRemoval).toHaveBeenCalledWith(ACCOUNT, null);
    expect(state.order).toEqual(["codex-stopped", "native-remove-active", "codex-launched"]);
  });

  it("moves binding and native auth in one stopped-Codex window", async () => {
    const state = harness();

    expectSuccess(await state.coordinator.activateNativeAccount(ACCOUNT));

    expect(state.order).toEqual([
      "codex-stopped",
      "disconnect",
      "native-activate",
      "codex-launched",
    ]);
    expect(state.sessionRetag.status).not.toHaveBeenCalled();
    expect(state.sessionRetag.reverse).not.toHaveBeenCalled();
  });

  it("reconciles a device-only binding drift before native account activation", async () => {
    const state = harness({ repairRequired: true });

    expectSuccess(await state.coordinator.activateNativeAccount(ACCOUNT));
    expect(state.order).toEqual([
      "codex-stopped",
      "binding-profile-adopt",
      "native-profile-adopt",
      "disconnect",
      "native-activate",
      "codex-launched",
    ]);
    expect(state.nativeAuthMode.adoptCurrentNativeProfile).toHaveBeenCalledWith({
      allowManagedBinding: true,
    });
  });

  it("compensates binding before relaunch when native activation fails safely", async () => {
    const state = harness({
      activationError: new NativeAuthModeError("operation-failed", "injected failure"),
    });

    await expect(state.coordinator.activateNativeAccount(ACCOUNT)).resolves.toEqual({
      outcome: "restarted",
      errorCode: "operation-failed",
      failurePhase: "credential",
    });
    expect(state.order).toEqual([
      "codex-stopped",
      "disconnect",
      "native-activate",
      "connect",
      "codex-launched",
    ]);
    expect(state.sessionRetag.reverse).not.toHaveBeenCalled();
    expect(state.sessionRetag.apply).not.toHaveBeenCalled();
  });

  it("does not perform history migration when entering automatic mode", async () => {
    const state = harness({
      previousMode: {
        mode: "native-manual",
        activeAccountId: ACCOUNT as NativeAuthModeStatus["activeAccountId"],
        observedAccount: null,
        available: true,
        errorCode: null,
      },
    });

    await expect(state.coordinator.activateAutomaticIntegration()).resolves.toEqual({
      outcome: "restarted",
      errorCode: null,
      failurePhase: null,
    });
    expect(state.order).toEqual([
      "codex-stopped",
      "native-restore",
      "interface-install",
      "connect",
      "codex-launched",
    ]);
    expect(state.sessionRetag.status).not.toHaveBeenCalled();
    expect(state.sessionRetag.apply).not.toHaveBeenCalled();
  });

  it("reconciles a device-only binding drift before automatic reconnect", async () => {
    const state = harness({
      repairRequired: true,
      previousMode: {
        mode: "native-manual",
        activeAccountId: ACCOUNT as NativeAuthModeStatus["activeAccountId"],
        observedAccount: null,
        available: true,
        errorCode: null,
      },
    });

    await expect(state.coordinator.activateAutomaticIntegration()).resolves.toEqual({
      outcome: "restarted",
      errorCode: null,
      failurePhase: null,
    });
    expect(state.order).toEqual([
      "codex-stopped",
      "binding-profile-adopt",
      "native-profile-adopt",
      "native-restore",
      "interface-install",
      "connect",
      "codex-launched",
    ]);
  });

  it("leaves Codex stopped and reports compensation failure for an ambiguous state", async () => {
    const state = harness({
      activationError: new NativeAuthModeError("operation-failed", "injected failure"),
      reconnectError: new Error("injected compensation failure"),
    });

    await expect(state.coordinator.activateNativeAccount(ACCOUNT)).resolves.toEqual({
      outcome: "stopped-action-failed",
      errorCode: "compensation-failed",
      failurePhase: "compensation",
    });
    expect(state.order.at(-1)).toBe("codex-left-stopped");
  });

  it("does not block automatic mode on an existing history repair state", async () => {
    const state = harness({
      previousMode: {
        mode: "native-manual",
        activeAccountId: ACCOUNT as NativeAuthModeStatus["activeAccountId"],
        observedAccount: null,
        available: true,
        errorCode: null,
      },
    });

    await expect(state.coordinator.activateAutomaticIntegration()).resolves.toEqual({
      outcome: "restarted",
      errorCode: null,
      failurePhase: null,
    });
    expect(state.sessionRetag.status).not.toHaveBeenCalled();
    expect(state.sessionRetag.apply).not.toHaveBeenCalled();
  });

  it("does not stop Codex when native preflight fails", async () => {
    const state = harness();
    vi.mocked(state.nativeAuthMode.preflightAccount).mockRejectedValueOnce(
      new NativeAuthModeError("credential-store-unsupported", "unsupported"),
    );

    await expect(state.coordinator.activateNativeAccount(ACCOUNT)).resolves.toEqual({
      outcome: null,
      errorCode: "credential-store-unsupported",
      failurePhase: "preflight",
    });
    expect(state.desktopRestarter.restartWithCodexStopped).not.toHaveBeenCalled();
  });

  it("validates the automatic credential restore before stopping Codex and reports the cause", async () => {
    const onFailure = vi.fn<(failure: IntegrationModeTransitionFailureDiagnostic) => void>();
    const error = new NativeAuthModeError(
      "recovery-required",
      "encrypted native credential backup cannot be decrypted",
    );
    const state = harness({ automaticPreflightError: error, onFailure });

    await expect(state.coordinator.activateAutomaticIntegration()).resolves.toEqual({
      outcome: null,
      errorCode: "recovery-required",
      failurePhase: "preflight",
    });
    expect(state.desktopRestarter.restartWithCodexStopped).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledTimes(1);
    const failure = onFailure.mock.calls[0]?.[0];
    expect(failure).toMatchObject({
      operation: "activate-automatic",
      phase: "preflight",
      code: "recovery-required",
      error,
    });
    expect(typeof failure?.transitionId).toBe("string");
  });

  it("reports the original credential exception after safe compensation", async () => {
    const onFailure = vi.fn<(failure: IntegrationModeTransitionFailureDiagnostic) => void>();
    const error = new NativeAuthModeError("operation-failed", "injected credential failure");
    const state = harness({ activationError: error, onFailure });

    await state.coordinator.activateNativeAccount(ACCOUNT);

    expect(onFailure).toHaveBeenCalledTimes(1);
    const failure = onFailure.mock.calls[0]?.[0];
    expect(failure).toMatchObject({
      operation: "activate-native",
      phase: "credential",
      code: "operation-failed",
      error,
    });
    expect(typeof failure?.transitionId).toBe("string");
  });

  it("emits correlated transition steps with durations", async () => {
    const onStep = vi.fn<(event: IntegrationModeTransitionStepDiagnostic) => void>();
    const state = harness({ onStep });

    expectSuccess(await state.coordinator.activateNativeAccount(ACCOUNT));

    const started = onStep.mock.calls.find(
      ([event]) => event.step === "native-account-activate" && event.state === "started",
    )?.[0];
    const completed = onStep.mock.calls.find(
      ([event]) => event.step === "native-account-activate" && event.state === "completed",
    )?.[0];
    expect(started?.transitionId).toEqual(completed?.transitionId);
    expect(started?.operation).toBe("activate-native");
    expect(completed?.durationMs).toEqual(expect.any(Number));
    expect(onStep.mock.calls.at(-1)?.[0]).toMatchObject({
      step: "transition",
      state: "completed",
      operation: "activate-native",
    });
  });

  it("does not retag history when switching between native accounts", async () => {
    const state = harness({
      previousMode: {
        mode: "native-manual",
        activeAccountId: ACCOUNT as NativeAuthModeStatus["activeAccountId"],
        observedAccount: null,
        available: true,
        errorCode: null,
      },
    });

    expectSuccess(await state.coordinator.activateNativeAccount(ACCOUNT));

    expect(state.sessionRetag.status).not.toHaveBeenCalled();
    expect(state.sessionRetag.reverse).not.toHaveBeenCalled();
    expect(state.order).toEqual([
      "codex-stopped",
      "disconnect",
      "native-activate",
      "codex-launched",
    ]);
  });
});
