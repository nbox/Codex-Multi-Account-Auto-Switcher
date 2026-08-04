import type {
  CodexIntegrationService,
  CodexIntegrationStatus,
  CodexRouterConnection,
  CodexSessionRetagService,
  CodexSessionRetagStatus,
} from "@codex-switcher/codex-integration";
import { CodexSessionRetagError } from "@codex-switcher/codex-integration";
import { accountId } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import type { CodexDesktopRestarter } from "./codex-desktop-restarter.js";
import {
  IntegrationModeTransitionCoordinator,
  type IntegrationModeTransitionResult,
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
    readonly historyApplyError?: Error;
    readonly reconnectError?: Error;
    readonly previousMode?: NativeAuthModeStatus;
  } = {},
) {
  const order: string[] = [];
  const service = {
    inspect: vi.fn().mockResolvedValue(integrationStatus),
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
      if (options.historyApplyError !== undefined) {
        return Promise.reject(options.historyApplyError);
      }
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
  } as unknown as Pick<
    NativeAuthModeManager,
    | "status"
    | "preflightAccount"
    | "preflightActiveAccountRemoval"
    | "activateAccountWhileStopped"
    | "removeActiveAccountWhileStopped"
    | "restoreAutomaticWhileStopped"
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
    router: { connection: () => CONNECTION },
    desktopRestarter,
    sessionRetag,
    nativeAuthMode,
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

  it("moves history, binding and native auth in one stopped-Codex window", async () => {
    const state = harness();

    expectSuccess(await state.coordinator.activateNativeAccount(ACCOUNT));

    expect(state.order).toEqual([
      "codex-stopped",
      "history-reverse",
      "disconnect",
      "native-activate",
      "codex-launched",
    ]);
  });

  it("compensates history and binding before relaunch when native activation fails safely", async () => {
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
      "history-reverse",
      "disconnect",
      "native-activate",
      "connect",
      "history-apply",
      "codex-launched",
    ]);
  });

  it("restores the prior native account when automatic history migration fails", async () => {
    const state = harness({
      historyApplyError: new Error("injected history failure"),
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
      errorCode: "history-operation-failed",
      failurePhase: "history",
    });
    expect(state.order).toEqual([
      "codex-stopped",
      "native-restore",
      "connect",
      "history-apply",
      "disconnect",
      "native-activate",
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

  it("compensates safe components but leaves Codex stopped for history repair", async () => {
    const state = harness({
      historyApplyError: new CodexSessionRetagError("repair-required", "injected history repair", {
        stage: "rollback",
        causeCode: "rollback-verification-failed",
      }),
      previousMode: {
        mode: "native-manual",
        activeAccountId: ACCOUNT as NativeAuthModeStatus["activeAccountId"],
        observedAccount: null,
        available: true,
        errorCode: null,
      },
    });

    await expect(state.coordinator.activateAutomaticIntegration()).resolves.toEqual({
      outcome: "stopped-action-failed",
      errorCode: "history-repair-required",
      failurePhase: "history",
    });
    expect(state.order).toContain("disconnect");
    expect(state.order).toContain("native-activate");
    expect(state.order.at(-1)).toBe("codex-left-stopped");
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
