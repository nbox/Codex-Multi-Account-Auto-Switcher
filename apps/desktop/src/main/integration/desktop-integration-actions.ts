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
  type IntegrationRepairStrategy,
  type IntegrationModeMutationResponse,
  type IntegrationModeStatusResponse,
  type NativeSwitchGuardStatusResponse,
  type IntegrationStatusResponse,
  type RemoveAccountResponse,
  type RestartCodexResponse,
  type SessionHistoryStatusResponse,
  type SuggestActiveAccountReplacementResponse,
} from "@codex-switcher/shared-ipc";
import { accountId, createAsyncMutex } from "@codex-switcher/core";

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
  WindowsFileStoreSetup,
} from "./integration-mode-transition-coordinator.js";

export interface DesktopIntegrationActionsOptions {
  readonly service: Pick<
    CodexIntegrationService,
    "inspect" | "verify" | "connect" | "disconnect" | "repair"
  > &
    Partial<Pick<CodexIntegrationService, "detachUnverifiedProfile" | "adoptUnverifiedProfile">>;
  readonly discover: () => CodexCliDiscoveryResult;
  readonly router: { connection(): CodexRouterConnection | null };
  readonly desktopRestarter: Pick<
    CodexDesktopRestarter,
    "preflightStoppedAction" | "restart" | "restartWithCodexStopped"
  > &
    Partial<Pick<CodexDesktopRestarter, "inspect">>;
  readonly sessionRetag: Pick<
    CodexSessionRetagService,
    | "status"
    | "apply"
    | "reverse"
    | "restoreLatest"
    | "recoveryAssessment"
    | "adoptVerifiedCurrentState"
  > &
    Partial<Pick<CodexSessionRetagService, "statusNonBlocking">>;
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
        | "adoptNativeCredentialConflict"
        | "restoreSavedNativeCredentialWhileStopped"
        | "adoptCurrentNativeProfile"
      >
    >;
  readonly removeAccount?: (accountId: string) => Promise<RemoveAccountResponse>;
  readonly onModeTransitionFailure?: (failure: IntegrationModeTransitionFailureDiagnostic) => void;
  readonly onModeTransitionStep?: (event: IntegrationModeTransitionStepDiagnostic) => void;
  readonly nativeSwitchGuardStatus?: () => Promise<NativeSwitchGuardStatusResponse>;
  readonly windowsFileStoreSetup?: WindowsFileStoreSetup;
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
    ...(status.emergencyDetachAvailable === true ? { emergencyDetachAvailable: true } : {}),
  };
}

function errorCode(error: unknown): IntegrationMutationResponse["errorCode"] {
  if (error instanceof NativeAuthModeError) return error.code;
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
    repairRequired: recovery?.repairRequired ?? status.repairRequired,
    backupAvailable: status.backupAvailable,
    recovery,
    ...(status.failureCause === undefined ? {} : { failureCause: status.failureCause }),
  };
}

function historyFailure(
  error: unknown,
): Pick<RestartCodexResponse, "failureStage" | "failureCause" | "errorCode" | "failurePhase"> {
  return error instanceof CodexSessionRetagError
    ? {
        failureStage: error.stage,
        failureCause: error.causeCode,
        errorCode:
          error.code === "repair-required" ? "history-repair-required" : "history-operation-failed",
        failurePhase: "history",
      }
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
  readonly #mutationMutex = createAsyncMutex();
  #modeRead: Promise<IntegrationModeStatusResponse> | null = null;
  #historyAssessment: Promise<CodexSessionRecoveryAssessment> | null = null;

  public constructor(private readonly options: DesktopIntegrationActionsOptions) {
    this.#modeTransitions =
      options.nativeAuthMode === undefined
        ? null
        : new IntegrationModeTransitionCoordinator({
            service: options.service,
            router: options.router,
            desktopRestarter: options.desktopRestarter,
            nativeAuthMode: options.nativeAuthMode,
            ...(options.windowsFileStoreSetup === undefined
              ? {}
              : { windowsFileStoreSetup: options.windowsFileStoreSetup }),
            ...(options.onModeTransitionFailure === undefined
              ? {}
              : { onFailure: options.onModeTransitionFailure }),
            ...(options.onModeTransitionStep === undefined
              ? {}
              : { onStep: options.onModeTransitionStep }),
          });
  }

  #runMutation<T>(operation: () => Promise<T>, busy: () => Promise<T>): Promise<T> {
    // Reject duplicates before any credential or binding preflight. Queueing a
    // second mode change would execute an obsolete user intent after the first.
    return this.#mutationMutex.isLocked()
      ? busy()
      : this.#mutationMutex
          .runExclusive(operation)
          .finally(() => this.#mutationMutex.waitForIdle());
  }

  async #busyModeResult(): Promise<IntegrationModeMutationResponse> {
    return {
      apiVersion: IPC_API_VERSION,
      status: await this.modeStatus(),
      outcome: "busy",
      errorCode: "busy",
      failurePhase: "preflight",
    };
  }

  async #busyIntegrationResult(): Promise<IntegrationMutationResponse> {
    return {
      apiVersion: IPC_API_VERSION,
      changed: false,
      status: await this.status(),
      errorCode: "busy",
      desktopOutcome: "busy",
    };
  }

  #busyRestartResult(): Promise<RestartCodexResponse> {
    return Promise.resolve({
      apiVersion: IPC_API_VERSION,
      outcome: "busy",
      historyOutcome: "not-requested",
    });
  }

  async #restartStateError(
    automaticMode: boolean,
    expectedAccountId: string | null,
  ): Promise<IntegrationModeMutationResponse["errorCode"]> {
    if (this.options.nativeAuthMode === undefined) return null;
    try {
      const status = await this.options.nativeAuthMode.status({ readOnly: true });
      return (
        status.errorCode ??
        (status.mode === (automaticMode ? "automatic-router" : "native-manual") &&
        (automaticMode || status.activeAccountId === expectedAccountId)
          ? null
          : "native-auth-drift")
      );
    } catch (error) {
      return error instanceof NativeAuthModeError ? error.code : "operation-failed";
    }
  }

  public activateNativeAccount(accountId: string): Promise<IntegrationModeMutationResponse> {
    return this.#runMutation(
      () => this.#activateNativeAccount(accountId),
      () => this.#busyModeResult(),
    );
  }

  public activateAutomaticIntegration(): Promise<IntegrationModeMutationResponse> {
    return this.#runMutation(
      () => this.#activateAutomaticIntegration(),
      () => this.#busyModeResult(),
    );
  }

  public connect(allowFileStoreSetup?: true): Promise<IntegrationMutationResponse> {
    return this.#runMutation(
      () => this.#connect(allowFileStoreSetup),
      () => this.#busyIntegrationResult(),
    );
  }

  public disconnect(restoreChats = false): Promise<IntegrationMutationResponse> {
    return this.#runMutation(
      () => this.#disconnect(restoreChats),
      () => this.#busyIntegrationResult(),
    );
  }

  public repair(strategy: IntegrationRepairStrategy): Promise<IntegrationMutationResponse> {
    return this.#runMutation(
      () => this.#repair(strategy),
      () => this.#busyIntegrationResult(),
    );
  }

  public recoverNativeIntegration(): Promise<IntegrationModeMutationResponse> {
    return this.#runMutation(
      () => this.#recoverNativeIntegration(),
      () => this.#busyModeResult(),
    );
  }

  public importNativeAccount(): Promise<IntegrationModeMutationResponse> {
    return this.#runMutation(
      () => this.#importNativeAccount(),
      () => this.#busyModeResult(),
    );
  }

  public resolveNativeCredentialConflict(
    input: Parameters<IntegrationActions["resolveNativeCredentialConflict"]>[0],
  ): Promise<IntegrationModeMutationResponse> {
    return this.#runMutation(
      () => this.#resolveNativeCredentialConflict(input),
      () => this.#busyModeResult(),
    );
  }

  public removeActiveNativeAccount(
    accountId: string,
    replacementAccountId: string | null,
  ): Promise<IntegrationModeMutationResponse> {
    return this.#runMutation(
      () => this.#removeActiveNativeAccount(accountId, replacementAccountId),
      () => this.#busyModeResult(),
    );
  }

  public adoptSessionHistory(): Promise<RestartCodexResponse> {
    return this.#runMutation(
      () => this.#adoptSessionHistory(),
      () => this.#busyRestartResult(),
    );
  }

  public restoreSessionHistory(): Promise<RestartCodexResponse> {
    return this.#runMutation(
      () => this.#restoreSessionHistory(),
      () => this.#busyRestartResult(),
    );
  }

  public restartCodex(migrateChats: boolean): Promise<RestartCodexResponse> {
    return this.#runMutation(
      () => this.#restartCodex(migrateChats),
      () => this.#busyRestartResult(),
    );
  }

  public reconcileManagedBinding(): Promise<
    "not-managed" | "router-unavailable" | "recovery-required" | "unchanged" | "updated" | "busy"
  > {
    return this.#runMutation(
      () => this.#reconcileManagedBinding(),
      () => Promise.resolve("busy" as const),
    );
  }

  async #reconcileManagedBinding(): Promise<
    "not-managed" | "router-unavailable" | "recovery-required" | "unchanged" | "updated"
  > {
    let nativeStatus = await this.options.nativeAuthMode?.status();
    if (nativeStatus?.errorCode === "recovery-required") return "recovery-required";
    if (nativeStatus?.errorCode === "native-profile-changed") {
      // A device-id-only change is the one profile drift the existing
      // adoption checks can prove safe. Reconcile it at startup so a reboot
      // does not require the user to toggle integration modes manually.
      if (
        nativeStatus.profileAdoptionAvailable !== true ||
        this.options.service.adoptUnverifiedProfile === undefined ||
        this.options.nativeAuthMode?.adoptCurrentNativeProfile === undefined
      ) {
        return "not-managed";
      }
      await this.options.service.adoptUnverifiedProfile();
      await this.options.nativeAuthMode.adoptCurrentNativeProfile({ allowManagedBinding: true });
      nativeStatus = await this.options.nativeAuthMode.status();
    }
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

  public async status(checkStoppedAction?: true): Promise<IntegrationStatusResponse> {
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
    const [desktopState, stoppedActionPreflight] = await Promise.all([
      this.options.desktopRestarter.inspect?.(),
      checkStoppedAction ? this.options.desktopRestarter.preflightStoppedAction() : undefined,
    ]);
    return {
      ...statusDto(status, discovery),
      ...(desktopState === undefined ? {} : { desktopState }),
      ...(stoppedActionPreflight === undefined ? {} : { stoppedActionPreflight }),
      operationInProgress: this.#mutationMutex.isLocked(),
    };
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
    if (this.#modeRead !== null) return this.#modeRead;
    const read = this.options.nativeAuthMode
      .status({ readOnly: true })
      .then((status) => ({ apiVersion: IPC_API_VERSION, ...status }))
      .finally(() => {
        if (this.#modeRead === read) this.#modeRead = null;
      });
    this.#modeRead = read;
    return read;
  }

  public async nativeSwitchGuardStatus(): Promise<NativeSwitchGuardStatusResponse> {
    return (
      this.options.nativeSwitchGuardStatus?.() ?? {
        apiVersion: IPC_API_VERSION,
        state: "ownership-unverified",
      }
    );
  }

  async #activateNativeAccount(rawAccountId: string): Promise<IntegrationModeMutationResponse> {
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
    this.#modeRead = null;
    const status = await this.modeStatus();
    const statusError =
      status.errorCode ??
      (restartSucceeded(result.outcome!) &&
      (status.mode !== "native-manual" || status.activeAccountId !== rawAccountId)
        ? "native-auth-drift"
        : null);
    return {
      apiVersion: IPC_API_VERSION,
      status,
      outcome: result.outcome,
      errorCode: result.errorCode ?? statusError,
      failurePhase: result.failurePhase ?? (statusError === null ? null : "credential"),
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

  async #removeActiveNativeAccount(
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

  async #importNativeAccount(): Promise<IntegrationModeMutationResponse> {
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

  async #resolveNativeCredentialConflict(input: {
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

  async #activateAutomaticIntegration(
    allowFileStoreSetup?: true,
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
    const result = await this.#modeTransitions.activateAutomaticIntegration(allowFileStoreSetup);
    this.#modeRead = null;
    const status = await this.modeStatus();
    const statusError =
      status.errorCode ??
      (restartSucceeded(result.outcome!) && status.mode !== "automatic-router"
        ? "native-auth-drift"
        : null);
    return {
      apiVersion: IPC_API_VERSION,
      status,
      outcome: result.outcome,
      errorCode: result.errorCode ?? statusError,
      failurePhase: result.failurePhase ?? (statusError === null ? null : "credential"),
    };
  }

  async #connect(allowFileStoreSetup?: true): Promise<IntegrationMutationResponse> {
    if (this.#modeTransitions !== null) {
      const transition = await this.#activateAutomaticIntegration(allowFileStoreSetup);
      return {
        apiVersion: IPC_API_VERSION,
        changed: transition.errorCode === null && restartSucceeded(transition.outcome!),
        status: await this.status(),
        errorCode: transition.errorCode,
        failurePhase: transition.failurePhase,
        ...(transition.outcome === null ? {} : { desktopOutcome: transition.outcome }),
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

  async #disconnect(restoreChats: boolean): Promise<IntegrationMutationResponse> {
    if (!restoreChats) {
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
    if (this.#modeTransitions !== null) {
      // Modern mode transitions are explicit. Returning migrated chats to the native provider
      // must not disconnect a managed profile or silently pick a different account.
      const current = await this.status();
      if (current.code !== "not-connected" || current.managed || current.bound) {
        return {
          apiVersion: IPC_API_VERSION,
          changed: false,
          status: current,
          errorCode: "configuration-conflict",
        };
      }
      let changed = false;
      let historyError: unknown;
      const outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
        try {
          const stopped = await this.options.service.inspect();
          if (stopped.code !== "not-connected" || stopped.managed || stopped.bound) {
            throw new CodexIntegrationError(
              "configuration-conflict",
              "Codex configuration changed before chat restoration",
            );
          }
          changed = (
            await this.options.sessionRetag.reverse({ confirmed: true, codexClosed: true })
          ).changed;
        } catch (error) {
          historyError = error;
          throw error;
        }
      });
      return {
        apiVersion: IPC_API_VERSION,
        changed,
        status: await this.status(),
        errorCode: restartSucceeded(outcome) ? null : errorCode(historyError),
        desktopOutcome: outcome,
        ...mutationFailure(historyError),
      };
    }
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

  async #openWithoutSwitcher(): Promise<IntegrationMutationResponse> {
    const status = await this.status();
    if (
      status.emergencyDetachAvailable !== true ||
      this.options.service.detachUnverifiedProfile === undefined ||
      (await this.modeStatus()).errorCode !== "native-profile-changed"
    ) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status,
        errorCode: "configuration-conflict",
      };
    }
    let changed = false;
    let failure: unknown;
    const outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
      try {
        changed = (await this.options.service.detachUnverifiedProfile!()).changed;
      } catch (error) {
        failure = error;
        throw error;
      }
    });
    return {
      apiVersion: IPC_API_VERSION,
      changed,
      status: { ...(await this.status()), restartRequired: changed && !restartSucceeded(outcome) },
      errorCode: restartSucceeded(outcome) && changed ? null : errorCode(failure),
      desktopOutcome: outcome,
    };
  }

  async #repair(strategy: IntegrationRepairStrategy): Promise<IntegrationMutationResponse> {
    if (strategy === "open-without-switcher") return this.#openWithoutSwitcher();
    if (strategy === "adopt-native-profile") return this.#adoptNativeProfile();
    if (
      strategy === "reconnect" &&
      this.#modeTransitions !== null &&
      this.options.nativeAuthMode?.interfaceAccountId() === null
    ) {
      return this.#connect();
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

  async #adoptNativeProfile(): Promise<IntegrationMutationResponse> {
    const nativeAuthMode = this.options.nativeAuthMode;
    if (nativeAuthMode?.adoptCurrentNativeProfile === undefined) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: "operation-failed",
      };
    }
    try {
      if (this.options.service.adoptUnverifiedProfile !== undefined) {
        await this.options.service.adoptUnverifiedProfile();
      }
      await nativeAuthMode.adoptCurrentNativeProfile({ allowManagedBinding: true });
      return {
        apiVersion: IPC_API_VERSION,
        changed: true,
        status: await this.status(),
        errorCode: null,
      };
    } catch (error) {
      return {
        apiVersion: IPC_API_VERSION,
        changed: false,
        status: await this.status(),
        errorCode: errorCode(error),
      };
    }
  }

  async #recoverNativeIntegration(): Promise<IntegrationModeMutationResponse> {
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
      return {
        apiVersion: IPC_API_VERSION,
        status: current,
        outcome: null,
        errorCode: current.errorCode,
        failurePhase: current.errorCode === null ? null : "preflight",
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
          workflowError = error;
          workflowErrorCode =
            error instanceof NativeAuthModeError ? error.code : "operation-failed";
          workflowFailurePhase = "credential";
          throw error;
        }
        const connection = this.options.router.connection();
        if (connection === null) {
          workflowErrorCode = "router-unavailable";
          workflowFailurePhase = "binding";
          workflowError = new CodexIntegrationError(
            "router-unavailable",
            "The local router is unavailable",
          );
          throw workflowError;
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
          workflowError = error;
          workflowErrorCode =
            error instanceof CodexIntegrationError
              ? error.code === "repair-required"
                ? "integration-repair-required"
                : error.code
              : "integration-connect-failed";
          workflowFailurePhase = "binding";
          throw error;
        }
      });
    } catch (error) {
      workflowError = error;
    }
    this.#modeRead = null;
    const status = await this.modeStatus();
    if (
      connected !== null &&
      restartSucceeded(outcome) &&
      status.errorCode === null &&
      status.mode === "automatic-router"
    ) {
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
      errorCode:
        workflowError === undefined
          ? (status.errorCode ??
            (restartSucceeded(outcome) ? "native-auth-drift" : "operation-failed"))
          : workflowErrorCode,
      failurePhase:
        workflowError === undefined
          ? restartSucceeded(outcome)
            ? "credential"
            : "preflight"
          : workflowFailurePhase,
    };
  }

  public async historyStatus(assessRecovery?: true): Promise<SessionHistoryStatusResponse> {
    const status = await (this.options.sessionRetag.statusNonBlocking?.() ??
      this.options.sessionRetag.status());
    let recovery: CodexSessionRecoveryAssessment | null = null;
    if (assessRecovery && status.repairRequired) {
      this.#historyAssessment ??= this.options.sessionRetag.recoveryAssessment().finally(() => {
        this.#historyAssessment = null;
      });
      recovery = await this.#historyAssessment;
    }
    return historyStatusDto(status, recovery);
  }

  async #adoptSessionHistory(): Promise<RestartCodexResponse> {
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

  async #restoreSessionHistory(): Promise<RestartCodexResponse> {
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

  async #restartCodex(migrateChats: boolean): Promise<RestartCodexResponse> {
    let outcome: CodexDesktopRestartOutcome;
    let historyOutcome: RestartCodexResponse["historyOutcome"] = "not-requested";
    let operationError: unknown;
    const failure: { phase: NonNullable<IntegrationModeMutationResponse["failurePhase"]> } = {
      phase: "preflight",
    };
    let failureCode: IntegrationModeMutationResponse["errorCode"] = null;
    try {
      const mode = await this.options.nativeAuthMode?.status({ readOnly: true });
      if (mode?.errorCode === "native-profile-changed") {
        return {
          apiVersion: IPC_API_VERSION,
          outcome: "stopped-action-failed",
          historyOutcome,
          errorCode: mode.errorCode,
          failurePhase: "preflight",
        };
      }
      const automaticMode = mode?.mode === "automatic-router";
      if (!migrateChats && !automaticMode) {
        outcome = await this.options.desktopRestarter.restart();
      } else {
        outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
          try {
            if (automaticMode) {
              failure.phase = "credential";
              if (this.options.nativeAuthMode !== undefined) {
                const interfaceAccount = await this.options.nativeAuthMode.selectInterfaceAccount();
                await this.options.nativeAuthMode.activateInterfaceAccountWhileStopped(
                  interfaceAccount,
                );
              }
              failure.phase = "binding";
              const connection = this.options.router.connection();
              if (connection === null) {
                throw new CodexIntegrationError(
                  "router-unavailable",
                  "The automatic router is unavailable",
                );
              }
              const result = await this.options.service.connect({ consent: true, connection });
              if (result.status.code !== "connected-and-healthy") {
                throw new CodexIntegrationError(
                  "router-unavailable",
                  "The automatic router did not pass verification",
                );
              }
            }
            if (migrateChats) {
              failure.phase = "history";
              const result = await this.options.sessionRetag.apply({
                confirmed: true,
                codexClosed: true,
              });
              historyOutcome = result.changed ? "migrated" : "unchanged";
            }
          } catch (error) {
            operationError = error;
            throw error;
          }
        });
      }
      if (restartSucceeded(outcome)) {
        failureCode = await this.#restartStateError(automaticMode, mode?.activeAccountId ?? null);
        if (failureCode !== null) failure.phase = "credential";
      }
    } catch (error) {
      operationError ??= error;
      outcome =
        operationError === error && failure.phase === "preflight"
          ? "process-check-failed"
          : "stopped-action-failed";
    }
    if (operationError !== undefined) {
      failureCode =
        operationError instanceof NativeAuthModeError
          ? operationError.code
          : operationError instanceof CodexSessionRetagError
            ? operationError.code === "repair-required"
              ? "history-repair-required"
              : "history-operation-failed"
            : operationError instanceof CodexIntegrationError
              ? operationError.code === "repair-required"
                ? "integration-repair-required"
                : operationError.code
              : "operation-failed";
      if (failure.phase === "history") {
        historyOutcome = failureCode === "history-repair-required" ? "repair-required" : "failed";
      }
    }
    return {
      apiVersion: IPC_API_VERSION,
      outcome,
      historyOutcome,
      ...(failureCode === null ? {} : { errorCode: failureCode, failurePhase: failure.phase }),
      ...historyFailure(operationError),
    };
  }
}
