import {
  CodexIntegrationError,
  CodexSessionRetagError,
  type CodexCliDiscoveryResult,
  type CodexIntegrationService,
  type CodexIntegrationStatus,
  type CodexRouterConnection,
  type CodexSessionRecoveryAssessment,
  type CodexSessionRetagService,
  type CodexSessionRetagStatus,
} from "@codex-switcher/codex-integration";
import {
  IPC_API_VERSION,
  type IntegrationMutationResponse,
  type IntegrationModeMutationResponse,
  type IntegrationModeStatusResponse,
  type NativeSwitchGuardStatusResponse,
  type IntegrationStatusResponse,
  type RemoveAccountResponse,
  type RestartCodexResponse,
  type SessionHistoryStatusResponse,
  type SuggestActiveAccountReplacementResponse,
} from "@codex-switcher/shared-ipc";
import { accountId } from "@codex-switcher/core";

import type { IntegrationActions } from "./ipc-integration-service.js";
import type {
  CodexDesktopRestarter,
  CodexDesktopRestartOutcome,
} from "./codex-desktop-restarter.js";
import { NativeAuthModeError, type NativeAuthModeManager } from "./native-auth-mode.js";
import { IntegrationModeTransitionCoordinator } from "./integration-mode-transition-coordinator.js";
import type {
  IntegrationModeTransitionFailureDiagnostic,
  IntegrationModeTransitionStepDiagnostic,
} from "./integration-mode-transition-coordinator.js";

export interface DesktopIntegrationActionsOptions {
  readonly service: Pick<
    CodexIntegrationService,
    "inspect" | "verify" | "connect" | "disconnect" | "repair"
  >;
  readonly discover: () => CodexCliDiscoveryResult;
  readonly router: { connection(): CodexRouterConnection | null };
  readonly desktopRestarter: Pick<
    CodexDesktopRestarter,
    "preflightStoppedAction" | "restart" | "restartWithCodexStopped"
  >;
  readonly sessionRetag: Pick<
    CodexSessionRetagService,
    | "status"
    | "apply"
    | "reverse"
    | "restoreLatest"
    | "recoveryAssessment"
    | "adoptVerifiedCurrentState"
  >;
  readonly nativeAuthMode?: Pick<
    NativeAuthModeManager,
    | "status"
    | "importCurrentAccount"
    | "preflightAccount"
    | "preflightActiveAccountRemoval"
    | "preflightAutomaticRestore"
    | "activateAccountWhileStopped"
    | "removeActiveAccountWhileStopped"
    | "restoreAutomaticWhileStopped"
    | "selectInterfaceAccount"
    | "interfaceAccountId"
    | "activateInterfaceAccountWhileStopped"
    | "restoreAutomaticBaselineWhileStopped"
  > &
    Partial<
      Pick<
        NativeAuthModeManager,
        "adoptNativeCredentialConflict" | "restoreSavedNativeCredentialWhileStopped"
      >
    >;
  readonly removeAccount?: (accountId: string) => Promise<RemoveAccountResponse>;
  readonly onModeTransitionFailure?: (failure: IntegrationModeTransitionFailureDiagnostic) => void;
  readonly onModeTransitionStep?: (event: IntegrationModeTransitionStepDiagnostic) => void;
  readonly nativeSwitchGuardStatus?: () => Promise<NativeSwitchGuardStatusResponse>;
}

function cliStatus(result: CodexCliDiscoveryResult): IntegrationStatusResponse["cli"] {
  return result.status;
}

function statusDto(
  status: CodexIntegrationStatus,
  discovery: CodexCliDiscoveryResult,
): IntegrationStatusResponse {
  return {
    apiVersion: IPC_API_VERSION,
    code: status.code,
    managed: status.managed,
    configExists: status.configExists,
    bound: status.bound,
    router: status.router,
    cli: cliStatus(discovery),
    restartRequired: status.restartRequired,
  };
}

function errorCode(error: unknown): IntegrationMutationResponse["errorCode"] {
  if (error instanceof CodexIntegrationError) return error.code;
  if (error instanceof CodexSessionRetagError) {
    return error.code === "repair-required" ? "repair-required" : "history-operation-failed";
  }
  return "unknown";
}

function historyStatusDto(
  status: CodexSessionRetagStatus,
  recovery: CodexSessionRecoveryAssessment | null,
): SessionHistoryStatusResponse {
  return {
    apiVersion: IPC_API_VERSION,
    forward: { ...status.forward, methods: [...status.forward.methods] },
    reverse: { ...status.reverse, methods: [...status.reverse.methods] },
    repairRequired: status.repairRequired,
    backupAvailable: status.backupAvailable,
    recovery,
  };
}

function historyFailure(
  error: unknown,
): Pick<RestartCodexResponse, "failureStage" | "failureCause"> {
  return error instanceof CodexSessionRetagError
    ? { failureStage: error.stage, failureCause: error.causeCode }
    : {};
}

function mutationFailure(
  error: unknown,
): Pick<IntegrationMutationResponse, "failureStage" | "failureCause"> {
  return error instanceof CodexSessionRetagError
    ? { failureStage: error.stage, failureCause: error.causeCode }
    : {};
}

function matchedHistoryCount(status: CodexSessionRetagStatus["reverse"]): number {
  return status.jsonlRecordsMatched + status.sqliteRowsMatched;
}

function restartSucceeded(outcome: CodexDesktopRestartOutcome): boolean {
  return outcome === "restarted" || outcome === "started";
}

function historyMutationWasDeferred(outcome: CodexDesktopRestartOutcome): boolean {
  return (
    outcome === "switcher-dependent" ||
    outcome === "not-found" ||
    outcome === "ambiguous" ||
    outcome === "unsupported" ||
    outcome === "process-check-failed" ||
    outcome === "quit-failed" ||
    outcome === "quit-timeout" ||
    outcome === "codex-cli-running"
  );
}

export class DesktopIntegrationActions implements IntegrationActions {
  readonly #modeTransitions: IntegrationModeTransitionCoordinator | null;

  public constructor(private readonly options: DesktopIntegrationActionsOptions) {
    this.#modeTransitions =
      options.nativeAuthMode === undefined
        ? null
        : new IntegrationModeTransitionCoordinator({
            service: options.service,
            router: options.router,
            desktopRestarter: options.desktopRestarter,
            sessionRetag: options.sessionRetag,
            nativeAuthMode: options.nativeAuthMode,
            ...(options.onModeTransitionFailure === undefined
              ? {}
              : { onFailure: options.onModeTransitionFailure }),
            ...(options.onModeTransitionStep === undefined
              ? {}
              : { onStep: options.onModeTransitionStep }),
          });
  }

  public async reconcileManagedBinding(): Promise<
    "not-managed" | "router-unavailable" | "recovery-required" | "unchanged" | "updated"
  > {
    const nativeStatus = await this.options.nativeAuthMode?.status();
    if (nativeStatus?.errorCode === "recovery-required") return "recovery-required";
    if (nativeStatus !== undefined && !nativeStatus.available) return "not-managed";
    if (nativeStatus?.mode === "native-manual") {
      return "not-managed";
    }
    // A legacy no-auth binding must not silently become a native-auth binding
    // until a real interface account has been installed with Codex stopped.
    if (
      this.options.nativeAuthMode !== undefined &&
      this.options.nativeAuthMode.interfaceAccountId() === null
    )
      return "not-managed";
    const status = await this.options.service.inspect();
    if (!status.managed) return "not-managed";
    const connection = this.options.router.connection();
    if (connection === null) return "router-unavailable";
    const result = await this.options.service.connect({ consent: true, connection });
    return result.changed ? "updated" : "unchanged";
  }

  public async status(): Promise<IntegrationStatusResponse> {
    const discovery = this.options.discover();
    let status = await this.options.service.inspect();
    const connection = this.options.router.connection();
    if (
      connection !== null &&
      status.managed &&
      (status.code === "connected-router-stopped" || status.code === "configuration-drift")
    ) {
      status = await this.options.service.verify({
        baseUrl: connection.baseUrl,
        bearerToken: connection.bearerToken,
      });
    }
    return statusDto(status, discovery);
  }

  public async modeStatus(): Promise<IntegrationModeStatusResponse> {
    if (this.options.nativeAuthMode === undefined) {
      return {
        apiVersion: IPC_API_VERSION,
        mode: "automatic-router",
        activeAccountId: null,
        available: false,
        errorCode: "operation-failed",
      };
    }
    const status = await this.options.nativeAuthMode.status();
    return { apiVersion: IPC_API_VERSION, ...status };
  }

  public async nativeSwitchGuardStatus(): Promise<NativeSwitchGuardStatusResponse> {
    return (
      this.options.nativeSwitchGuardStatus?.() ?? {
        apiVersion: IPC_API_VERSION,
        state: "ownership-unverified",
      }
    );
  }

  public async activateNativeAccount(
    rawAccountId: string,
  ): Promise<IntegrationModeMutationResponse> {
    if (this.#modeTransitions === null) {
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome: null,
        errorCode: "operation-failed",
        failurePhase: "preflight",
      };
    }
    const result = await this.#modeTransitions.activateNativeAccount(rawAccountId);
    return {
      apiVersion: IPC_API_VERSION,
      status: await this.modeStatus(),
      outcome: result.outcome,
      errorCode: result.errorCode,
      failurePhase: result.failurePhase,
    };
  }

  /** Read-only suggestion: deletion and credential changes still require separate confirmation. */
  public async suggestActiveAccountReplacement(
    rawAccountId: string,
  ): Promise<SuggestActiveAccountReplacementResponse> {
    try {
      const replacementAccountId =
        (await this.options.nativeAuthMode?.selectInterfaceAccount(accountId(rawAccountId))) ??
        null;
      return { apiVersion: IPC_API_VERSION, replacementAccountId };
    } catch (error) {
      if (error instanceof NativeAuthModeError && error.code === "credential-incomplete") {
        return { apiVersion: IPC_API_VERSION, replacementAccountId: null };
      }
      throw error;
    }
  }

  public async removeActiveNativeAccount(
    rawAccountId: string,
    replacementAccountId: string | null,
  ): Promise<IntegrationModeMutationResponse> {
    if (this.#modeTransitions === null || this.options.removeAccount === undefined) {
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome: null,
        errorCode: "operation-failed",
        failurePhase: "preflight",
      };
    }
    const currentMode = await this.options.nativeAuthMode!.status();
    if (currentMode.mode === "automatic-router" && currentMode.activeAccountId === rawAccountId) {
      if (replacementAccountId === null || replacementAccountId === rawAccountId) {
        return {
          apiVersion: IPC_API_VERSION,
          status: await this.modeStatus(),
          outcome: null,
          errorCode: "operation-failed",
          failurePhase: "preflight",
        };
      }
      try {
        await this.options.nativeAuthMode!.preflightAccount(replacementAccountId);
      } catch (error) {
        return {
          apiVersion: IPC_API_VERSION,
          status: await this.modeStatus(),
          outcome: null,
          errorCode: error instanceof NativeAuthModeError ? error.code : "operation-failed",
          failurePhase: "preflight",
        };
      }
      let credentialError: unknown;
      const outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
        try {
          await this.options.nativeAuthMode!.activateInterfaceAccountWhileStopped(
            replacementAccountId,
          );
        } catch (error) {
          credentialError = error;
          throw error;
        }
      });
      if (!restartSucceeded(outcome)) {
        return {
          apiVersion: IPC_API_VERSION,
          status: await this.modeStatus(),
          outcome,
          errorCode:
            credentialError instanceof NativeAuthModeError
              ? credentialError.code
              : "operation-failed",
          failurePhase: credentialError === undefined ? "preflight" : "credential",
        };
      }
      try {
        await this.options.removeAccount(rawAccountId);
      } catch {
        return {
          apiVersion: IPC_API_VERSION,
          status: await this.modeStatus(),
          outcome,
          errorCode: "operation-failed",
          failurePhase: "credential",
        };
      }
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome,
        errorCode: null,
        failurePhase: null,
      };
    }
    const result = await this.#modeTransitions.removeActiveNativeAccount(
      rawAccountId,
      replacementAccountId,
    );
    if (result.errorCode === null) {
      try {
        await this.options.removeAccount(rawAccountId);
      } catch {
        return {
          apiVersion: IPC_API_VERSION,
          status: await this.modeStatus(),
          outcome: result.outcome,
          errorCode: "operation-failed",
          failurePhase: "credential",
        };
      }
    }
    return {
      apiVersion: IPC_API_VERSION,
      status: await this.modeStatus(),
      outcome: result.outcome,
      errorCode: result.errorCode,
      failurePhase: result.failurePhase,
    };
  }

  public async importNativeAccount(): Promise<IntegrationModeMutationResponse> {
    if (this.options.nativeAuthMode === undefined) {
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome: null,
        errorCode: "operation-failed",
        failurePhase: "credential",
      };
    }
    try {
      await this.options.nativeAuthMode.importCurrentAccount();
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome: null,
        errorCode: null,
        failurePhase: null,
      };
    } catch (error) {
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome: null,
        errorCode: error instanceof NativeAuthModeError ? error.code : "operation-failed",
        failurePhase: "credential",
      };
    }
  }

  public async resolveNativeCredentialConflict(input: {
    accountId: string;
    observedAuthSha256: string;
    savedCredentialSha256: string;
    choice: "codex" | "saved";
  }): Promise<IntegrationModeMutationResponse> {
    const native = this.options.nativeAuthMode;
    if (
      native === undefined ||
      native.adoptNativeCredentialConflict === undefined ||
      native.restoreSavedNativeCredentialWhileStopped === undefined
    ) {
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome: null,
        errorCode: "operation-failed",
        failurePhase: "preflight",
      };
    }
    const restoreSavedNativeCredentialWhileStopped =
      native.restoreSavedNativeCredentialWhileStopped.bind(native);
    let outcome: CodexDesktopRestartOutcome | null = null;
    let failure: unknown;
    try {
      if (input.choice === "codex") {
        await native.adoptNativeCredentialConflict(
          input.accountId,
          input.observedAuthSha256,
          input.savedCredentialSha256,
        );
      } else {
        outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
          try {
            await restoreSavedNativeCredentialWhileStopped(
              input.accountId,
              input.observedAuthSha256,
              input.savedCredentialSha256,
            );
          } catch (error) {
            failure = error;
            throw error;
          }
        });
        if (!restartSucceeded(outcome)) {
          return {
            apiVersion: IPC_API_VERSION,
            status: await this.modeStatus(),
            outcome,
            errorCode: failure instanceof NativeAuthModeError ? failure.code : "operation-failed",
            failurePhase: failure === undefined ? "preflight" : "credential",
          };
        }
      }
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome,
        errorCode: null,
        failurePhase: null,
      };
    } catch (error) {
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome,
        errorCode: error instanceof NativeAuthModeError ? error.code : "operation-failed",
        failurePhase: "credential",
      };
    }
  }

  public async activateAutomaticIntegration(): Promise<IntegrationModeMutationResponse> {
    if (this.#modeTransitions === null) {
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome: null,
        errorCode: "operation-failed",
        failurePhase: "preflight",
      };
    }
    const result = await this.#modeTransitions.activateAutomaticIntegration();
    return {
      apiVersion: IPC_API_VERSION,
      status: await this.modeStatus(),
      outcome: result.outcome,
      errorCode: result.errorCode,
      failurePhase: result.failurePhase,
    };
  }

  public async connect(): Promise<IntegrationMutationResponse> {
    if (this.#modeTransitions !== null) {
      const transition = await this.#modeTransitions.activateAutomaticIntegration();
      return {
        apiVersion: IPC_API_VERSION,
        changed: transition.errorCode === null && restartSucceeded(transition.outcome!),
        status: await this.status(),
        errorCode:
          transition.errorCode === null
            ? null
            : transition.errorCode === "router-unavailable"
              ? "router-unavailable"
              : transition.errorCode === "history-operation-failed"
                ? "history-operation-failed"
                : "unknown",
      };
    }
    const connection = this.options.router.connection();
    if (connection === null) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: "router-unavailable",
      };
    }
    try {
      const preflight = await this.options.desktopRestarter.preflightStoppedAction();
      if (preflight === "codex-cli-running") {
        return {
          apiVersion: IPC_API_VERSION,
          changed: false,
          status: await this.status(),
          errorCode: "codex-processes-running",
        };
      }
      if (preflight === "process-check-failed") {
        return {
          apiVersion: IPC_API_VERSION,
          changed: false,
          status: await this.status(),
          errorCode: "unknown",
        };
      }
    } catch {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: "unknown",
      };
    }
    try {
      const result = await this.options.service.connect({ consent: true, connection });
      return {
        apiVersion: IPC_API_VERSION,
        changed: result.changed,
        status: statusDto(result.status, this.options.discover()),
        errorCode: null,
      };
    } catch (error) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: errorCode(error),
        ...mutationFailure(error),
      };
    }
  }

  public async disconnect(restoreChats: true): Promise<IntegrationMutationResponse> {
    void restoreChats;
    let history: CodexSessionRetagStatus;
    try {
      history = await this.options.sessionRetag.status();
    } catch (error) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: errorCode(error),
        ...mutationFailure(error),
      };
    }
    if (history.repairRequired) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: "repair-required",
      };
    }
    if (matchedHistoryCount(history.reverse) > 0) {
      const resultHolder: {
        current: Awaited<ReturnType<CodexIntegrationService["disconnect"]>> | null;
      } = { current: null };
      let workflowError: unknown;
      let outcome: CodexDesktopRestartOutcome;
      try {
        outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
          try {
            await this.options.sessionRetag.reverse({
              confirmed: true,
              codexClosed: true,
            });
          } catch (error) {
            workflowError = error;
            throw error;
          }
          try {
            resultHolder.current = await this.options.service.disconnect();
          } catch (error) {
            try {
              await this.options.sessionRetag.apply({
                confirmed: true,
                codexClosed: true,
              });
            } catch (compensationError) {
              workflowError = new AggregateError(
                [
                  error instanceof Error ? error : new Error("Integration disconnect failed"),
                  compensationError instanceof Error
                    ? compensationError
                    : new Error("Session retag compensation failed"),
                ],
                "Integration disconnect and compensation failed",
              );
              throw workflowError;
            }
            workflowError = error;
            throw error;
          }
        });
      } catch (error) {
        workflowError = error;
        outcome = "stopped-action-failed";
      }
      const result = resultHolder.current;
      if (result !== null) {
        return {
          apiVersion: IPC_API_VERSION,
          changed: result.changed,
          status: {
            ...statusDto(result.status, this.options.discover()),
            restartRequired: !restartSucceeded(outcome),
          },
          errorCode: restartSucceeded(outcome) ? null : "unknown",
          desktopOutcome: outcome,
        };
      }
      if (workflowError === undefined && historyMutationWasDeferred(outcome)) {
        try {
          const disconnected = await this.options.service.disconnect();
          return {
            apiVersion: IPC_API_VERSION,
            changed: disconnected.changed,
            status: statusDto(disconnected.status, this.options.discover()),
            errorCode:
              outcome === "codex-cli-running" || outcome === "switcher-dependent"
                ? "history-processes-running"
                : "history-stop-failed",
            desktopOutcome: outcome,
          };
        } catch (error) {
          return {
            apiVersion: IPC_API_VERSION,
            changed: false,
            status: await this.status(),
            errorCode: errorCode(error),
            ...mutationFailure(error),
          };
        }
      }
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: workflowError === undefined ? "unknown" : errorCode(workflowError),
        desktopOutcome: outcome,
        ...mutationFailure(workflowError),
      };
    }
    try {
      const result = await this.options.service.disconnect();
      return {
        apiVersion: IPC_API_VERSION,
        changed: result.changed,
        status: statusDto(result.status, this.options.discover()),
        errorCode: null,
      };
    } catch (error) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: errorCode(error),
        ...mutationFailure(error),
      };
    }
  }

  public async repair(
    strategy: "restore-native" | "reconnect",
  ): Promise<IntegrationMutationResponse> {
    if (
      strategy === "reconnect" &&
      this.#modeTransitions !== null &&
      this.options.nativeAuthMode?.interfaceAccountId() === null
    ) {
      return this.connect();
    }
    const connection = this.options.router.connection();
    try {
      const result = await this.options.service.repair(
        strategy === "reconnect"
          ? {
              strategy,
              consent: true,
              ...(connection === null ? {} : { connection }),
            }
          : { strategy },
      );
      return {
        apiVersion: IPC_API_VERSION,
        changed: result.changed,
        status: statusDto(result.status, this.options.discover()),
        errorCode: null,
      };
    } catch (error) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: errorCode(error),
        ...mutationFailure(error),
      };
    }
  }

  public async recoverNativeIntegration(): Promise<IntegrationModeMutationResponse> {
    if (this.options.nativeAuthMode === undefined) {
      return {
        apiVersion: IPC_API_VERSION,
        status: await this.modeStatus(),
        outcome: null,
        errorCode: "operation-failed",
        failurePhase: "preflight",
      };
    }
    const current = await this.modeStatus();
    if (current.errorCode !== "recovery-required") {
      return { apiVersion: IPC_API_VERSION, status: current, outcome: null, errorCode: null };
    }
    let history: CodexSessionRetagStatus;
    try {
      history = await this.options.sessionRetag.status();
    } catch {
      return {
        apiVersion: IPC_API_VERSION,
        status: current,
        outcome: null,
        errorCode: "history-operation-failed",
        failurePhase: "history",
      };
    }
    if (history.repairRequired) {
      return {
        apiVersion: IPC_API_VERSION,
        status: current,
        outcome: null,
        errorCode: "history-repair-required",
        failurePhase: "history",
      };
    }
    if (this.options.router.connection() === null) {
      return {
        apiVersion: IPC_API_VERSION,
        status: current,
        outcome: null,
        errorCode: "router-unavailable",
        failurePhase: "binding",
      };
    }
    let workflowError: unknown;
    let workflowErrorCode: IntegrationModeMutationResponse["errorCode"] = "operation-failed";
    let workflowFailurePhase: IntegrationModeMutationResponse["failurePhase"] = "preflight";
    let outcome: CodexDesktopRestartOutcome = "stopped-action-failed";
    let connected: Awaited<ReturnType<CodexIntegrationService["connect"]>> | null = null;
    try {
      outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
        try {
          await this.options.nativeAuthMode!.restoreAutomaticWhileStopped();
          const interfaceAccount = await this.options.nativeAuthMode!.selectInterfaceAccount();
          await this.options.nativeAuthMode!.activateInterfaceAccountWhileStopped(interfaceAccount);
        } catch (error) {
          workflowErrorCode =
            error instanceof NativeAuthModeError ? error.code : "operation-failed";
          workflowFailurePhase = "credential";
          throw error;
        }
        const connection = this.options.router.connection();
        if (connection === null) {
          workflowErrorCode = "router-unavailable";
          workflowFailurePhase = "binding";
          throw new CodexIntegrationError("router-unavailable", "The local router is unavailable");
        }
        try {
          const result = await this.options.service.connect({ consent: true, connection });
          if (result.status.code !== "connected-and-healthy") {
            throw new CodexIntegrationError(
              "router-unavailable",
              "The managed Codex binding did not pass router verification",
            );
          }
          connected = result;
        } catch (error) {
          workflowErrorCode =
            error instanceof CodexIntegrationError && error.code === "router-unavailable"
              ? "router-unavailable"
              : error instanceof CodexIntegrationError && error.code === "repair-required"
                ? "integration-repair-required"
                : "integration-connect-failed";
          workflowFailurePhase = "binding";
          throw error;
        }
        if (matchedHistoryCount(history.forward) > 0) {
          try {
            await this.options.sessionRetag.apply({ confirmed: true, codexClosed: true });
          } catch (error) {
            workflowErrorCode = "history-operation-failed";
            workflowFailurePhase = "history";
            try {
              await this.options.service.disconnect();
              connected = null;
            } catch {
              workflowErrorCode = "compensation-failed";
              workflowFailurePhase = "compensation";
            }
            throw error;
          }
        }
      });
    } catch (error) {
      workflowError = error;
    }
    const status = await this.modeStatus();
    if (connected !== null && restartSucceeded(outcome)) {
      return {
        apiVersion: IPC_API_VERSION,
        status,
        outcome,
        errorCode: null,
        failurePhase: null,
      };
    }
    return {
      apiVersion: IPC_API_VERSION,
      status,
      outcome,
      errorCode: workflowError === undefined ? "operation-failed" : workflowErrorCode,
      failurePhase: workflowFailurePhase,
    };
  }

  public async historyStatus(): Promise<SessionHistoryStatusResponse> {
    const status = await this.options.sessionRetag.status();
    const recovery = status.repairRequired
      ? await this.options.sessionRetag.recoveryAssessment()
      : null;
    return historyStatusDto(status, recovery);
  }

  public async adoptSessionHistory(): Promise<RestartCodexResponse> {
    let historyOutcome: RestartCodexResponse["historyOutcome"] = "not-requested";
    let historyError: unknown;
    let outcome: CodexDesktopRestartOutcome;
    try {
      outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
        try {
          const result = await this.options.sessionRetag.adoptVerifiedCurrentState({
            confirmed: true,
            codexClosed: true,
          });
          historyOutcome = result.adopted ? "adopted" : "failed";
        } catch (error) {
          historyError = error;
          throw error;
        }
      });
    } catch {
      outcome = "process-check-failed";
    }
    if (outcome === "stopped-action-failed") {
      historyOutcome =
        historyError instanceof CodexSessionRetagError && historyError.code === "repair-required"
          ? "repair-required"
          : "failed";
    }
    return {
      apiVersion: IPC_API_VERSION,
      outcome,
      historyOutcome,
      ...historyFailure(historyError),
    };
  }

  public async restoreSessionHistory(): Promise<RestartCodexResponse> {
    let historyOutcome: RestartCodexResponse["historyOutcome"] = "not-requested";
    let historyError: unknown;
    let outcome: CodexDesktopRestartOutcome;
    try {
      outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
        try {
          const result = await this.options.sessionRetag.restoreLatest({
            confirmed: true,
            codexClosed: true,
          });
          historyOutcome = result.restored ? "restored" : "no-backup";
        } catch (error) {
          historyError = error;
          throw error;
        }
      });
    } catch {
      outcome = "process-check-failed";
    }
    if (outcome === "stopped-action-failed") {
      historyOutcome =
        historyError instanceof CodexSessionRetagError && historyError.code === "repair-required"
          ? "repair-required"
          : "failed";
    }
    return {
      apiVersion: IPC_API_VERSION,
      outcome,
      historyOutcome,
      ...historyFailure(historyError),
    };
  }

  public async restartCodex(migrateChats: boolean): Promise<RestartCodexResponse> {
    let outcome: CodexDesktopRestartOutcome;
    let historyOutcome: RestartCodexResponse["historyOutcome"] = "not-requested";
    let historyError: unknown;
    try {
      const mode = await this.options.nativeAuthMode?.status();
      const automaticMode = mode?.mode === "automatic-router";
      if (!migrateChats && !automaticMode) {
        outcome = await this.options.desktopRestarter.restart();
      } else {
        outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
          if (automaticMode) {
            if (this.options.nativeAuthMode !== undefined) {
              const interfaceAccount = await this.options.nativeAuthMode.selectInterfaceAccount();
              await this.options.nativeAuthMode.activateInterfaceAccountWhileStopped(
                interfaceAccount,
              );
            }
            const connection = this.options.router.connection();
            if (connection === null) {
              throw new CodexIntegrationError(
                "router-unavailable",
                "The automatic router is not available for the Codex restart",
              );
            }
            const result = await this.options.service.connect({ consent: true, connection });
            if (result.status.code !== "connected-and-healthy") {
              throw new CodexIntegrationError(
                "router-unavailable",
                "The automatic router did not become healthy before the Codex restart",
              );
            }
          }
          if (migrateChats) {
            try {
              const result = await this.options.sessionRetag.apply({
                confirmed: true,
                codexClosed: true,
              });
              historyOutcome = result.changed ? "migrated" : "unchanged";
            } catch (error) {
              historyError = error;
              throw error;
            }
          }
        });
      }
    } catch {
      outcome = "process-check-failed";
    }
    if (outcome === "stopped-action-failed") {
      historyOutcome =
        historyError instanceof CodexSessionRetagError && historyError.code === "repair-required"
          ? "repair-required"
          : "failed";
    }
    return {
      apiVersion: IPC_API_VERSION,
      outcome,
      historyOutcome,
      ...historyFailure(historyError),
    };
  }
}
