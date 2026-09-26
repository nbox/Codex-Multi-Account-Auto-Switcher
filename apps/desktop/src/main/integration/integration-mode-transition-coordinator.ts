import {
  CodexIntegrationError,
  CodexSessionRetagError,
  type CodexIntegrationService,
  type CodexRouterConnection,
  type CodexSessionRetagService,
} from "@codex-switcher/codex-integration";
import { randomUUID } from "node:crypto";

import type {
  CodexDesktopRestarter,
  CodexDesktopRestartOutcome,
} from "./codex-desktop-restarter.js";
import { NativeAuthModeError, type NativeAuthModeManager } from "./native-auth-mode.js";

export type IntegrationModeTransitionFailurePhase =
  "preflight" | "history" | "binding" | "credential" | "compensation";

export type IntegrationModeTransitionErrorCode =
  | "router-unavailable"
  | "history-repair-required"
  | "history-operation-failed"
  | "integration-connect-failed"
  | "integration-disconnect-failed"
  | "integration-repair-required"
  | "compensation-failed"
  | NativeAuthModeError["code"]
  | "operation-failed";

export interface IntegrationModeTransitionResult {
  readonly outcome: CodexDesktopRestartOutcome | null;
  readonly errorCode: IntegrationModeTransitionErrorCode | null;
  readonly failurePhase: IntegrationModeTransitionFailurePhase | null;
}

export interface IntegrationModeTransitionFailureDiagnostic {
  readonly transitionId: string;
  readonly operation: "activate-automatic" | "activate-native" | "remove-active-native";
  readonly phase: IntegrationModeTransitionFailurePhase;
  readonly code: IntegrationModeTransitionErrorCode;
  readonly error: unknown;
}

export type IntegrationModeTransitionStep =
  | "transition"
  | "native-preflight"
  | "integration-preflight"
  | "history-preflight"
  | "restart-codex"
  | "history-reverse"
  | "history-apply"
  | "binding-disconnect"
  | "binding-connect"
  | "native-account-activate"
  | "native-account-remove"
  | "native-automatic-restore"
  | "interface-account-install"
  | "compensation-binding-connect"
  | "compensation-binding-disconnect"
  | "compensation-history-apply"
  | "compensation-native-account-activate";

export interface IntegrationModeTransitionStepDiagnostic {
  readonly transitionId: string;
  readonly operation: IntegrationModeTransitionFailureDiagnostic["operation"];
  readonly step: IntegrationModeTransitionStep;
  readonly state: "started" | "completed" | "failed";
  readonly durationMs?: number;
  readonly outcome?: CodexDesktopRestartOutcome;
  readonly error?: unknown;
}

class TransitionFailureError extends Error {
  public constructor(
    public readonly error: unknown,
    public readonly phase: IntegrationModeTransitionFailurePhase,
    public readonly code: IntegrationModeTransitionErrorCode,
  ) {
    super(error instanceof Error ? error.message : "Integration mode transition failed", {
      ...(error instanceof Error ? { cause: error } : {}),
    });
    this.name = "TransitionFailureError";
  }
}

function failure(
  error: unknown,
  phase: IntegrationModeTransitionFailurePhase,
  fallbackCode: IntegrationModeTransitionErrorCode,
): TransitionFailureError {
  return new TransitionFailureError(
    error,
    phase,
    error instanceof NativeAuthModeError
      ? error.code
      : error instanceof CodexIntegrationError && error.code === "repair-required"
        ? "integration-repair-required"
        : error instanceof CodexSessionRetagError
          ? error.code === "repair-required"
            ? "history-repair-required"
            : "history-operation-failed"
          : fallbackCode,
  );
}

function compensationFailure(
  primary: TransitionFailureError,
  error: unknown,
): TransitionFailureError {
  return new TransitionFailureError(
    new AggregateError(
      [
        primary.error instanceof Error
          ? primary.error
          : new Error("Integration mode transition failed"),
        error instanceof Error ? error : new Error("Integration mode compensation failed"),
      ],
      "Integration mode transition and compensation failed",
    ),
    "compensation",
    "compensation-failed",
  );
}

function restartSucceeded(outcome: CodexDesktopRestartOutcome): boolean {
  return outcome === "restarted" || outcome === "started";
}

function subsystemRecoveryRequired(primary: TransitionFailureError): boolean {
  return (
    (primary.error instanceof NativeAuthModeError && primary.error.code === "recovery-required") ||
    (primary.error instanceof CodexIntegrationError && primary.error.code === "repair-required") ||
    (primary.error instanceof CodexSessionRetagError && primary.error.code === "repair-required")
  );
}

/**
 * Coordinates mode changes while Codex is stopped. Each subsystem keeps its own recovery journal;
 * this coordinator defines the operation order and rolls back completed steps when a later step
 * fails.
 */
export class IntegrationModeTransitionCoordinator {
  public constructor(
    private readonly options: {
      readonly service: Pick<CodexIntegrationService, "inspect" | "connect" | "disconnect">;
      readonly router: { connection(): CodexRouterConnection | null };
      readonly desktopRestarter: Pick<CodexDesktopRestarter, "restartWithCodexStopped">;
      readonly sessionRetag: Pick<CodexSessionRetagService, "status" | "apply" | "reverse">;
      readonly nativeAuthMode: Pick<
        NativeAuthModeManager,
        | "status"
        | "preflightAccount"
        | "preflightActiveAccountRemoval"
        | "activateAccountWhileStopped"
        | "removeActiveAccountWhileStopped"
        | "preflightAutomaticRestore"
        | "restoreAutomaticWhileStopped"
        | "selectInterfaceAccount"
        | "interfaceAccountId"
        | "activateInterfaceAccountWhileStopped"
        | "restoreAutomaticBaselineWhileStopped"
      >;
      readonly onFailure?: (failure: IntegrationModeTransitionFailureDiagnostic) => void;
      readonly onStep?: (event: IntegrationModeTransitionStepDiagnostic) => void;
    },
  ) {}

  #trace(event: IntegrationModeTransitionStepDiagnostic): void {
    try {
      this.options.onStep?.(event);
    } catch {
      // Diagnostics must never alter transition or compensation behavior.
    }
  }

  async #step<T>(
    transitionId: string,
    operation: IntegrationModeTransitionFailureDiagnostic["operation"],
    step: IntegrationModeTransitionStep,
    action: () => Promise<T> | T,
  ): Promise<T> {
    const startedAt = Date.now();
    this.#trace({ transitionId, operation, step, state: "started" });
    try {
      const result = await action();
      this.#trace({
        transitionId,
        operation,
        step,
        state: "completed",
        durationMs: Math.max(0, Date.now() - startedAt),
      });
      return result;
    } catch (error) {
      this.#trace({
        transitionId,
        operation,
        step,
        state: "failed",
        durationMs: Math.max(0, Date.now() - startedAt),
        error,
      });
      throw error;
    }
  }

  #finish(
    transitionId: string,
    operation: IntegrationModeTransitionFailureDiagnostic["operation"],
    result: IntegrationModeTransitionResult,
    error?: unknown,
  ): IntegrationModeTransitionResult {
    this.#trace({
      transitionId,
      operation,
      step: "transition",
      state:
        result.errorCode === null && result.outcome !== null && restartSucceeded(result.outcome)
          ? "completed"
          : "failed",
      ...(result.outcome === null ? {} : { outcome: result.outcome }),
      ...(error === undefined ? {} : { error }),
    });
    return result;
  }

  #reportFailure(
    transitionId: string,
    operation: IntegrationModeTransitionFailureDiagnostic["operation"],
    failed: TransitionFailureError,
  ): void {
    try {
      this.options.onFailure?.({
        transitionId,
        operation,
        phase: failed.phase,
        code: failed.code,
        error: failed.error,
      });
    } catch {
      // Diagnostics must never alter transition or compensation behavior.
    }
  }

  public async removeActiveNativeAccount(
    accountId: string,
    replacementAccountId: string | null,
  ): Promise<IntegrationModeTransitionResult> {
    const transitionId = randomUUID();
    const operation = "remove-active-native" as const;
    this.#trace({ transitionId, operation, step: "transition", state: "started" });
    try {
      await this.#step(transitionId, operation, "native-preflight", () =>
        this.options.nativeAuthMode.preflightActiveAccountRemoval(accountId, replacementAccountId),
      );
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      this.#reportFailure(transitionId, operation, preflight);
      return this.#finish(
        transitionId,
        operation,
        { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase },
        preflight.error,
      );
    }

    const workflowFailure: { current: TransitionFailureError | null } = { current: null };
    const outcome = await this.#step(transitionId, operation, "restart-codex", () =>
      this.options.desktopRestarter.restartWithCodexStopped(async () => {
        try {
          await this.#step(transitionId, operation, "native-account-remove", () =>
            this.options.nativeAuthMode.removeActiveAccountWhileStopped(
              accountId,
              replacementAccountId,
              { transitionId, operation },
            ),
          );
        } catch (error) {
          const credentialFailure = failure(error, "credential", "operation-failed");
          workflowFailure.current = credentialFailure;
          throw credentialFailure;
        }
      }),
    );

    if (workflowFailure.current !== null) {
      this.#reportFailure(transitionId, operation, workflowFailure.current);
    }
    const result = {
      outcome,
      errorCode:
        workflowFailure.current === null && restartSucceeded(outcome)
          ? null
          : (workflowFailure.current?.code ?? "operation-failed"),
      failurePhase: workflowFailure.current?.phase ?? null,
    };
    return this.#finish(transitionId, operation, result, workflowFailure.current?.error);
  }

  public async activateNativeAccount(accountId: string): Promise<IntegrationModeTransitionResult> {
    const transitionId = randomUUID();
    const operation = "activate-native" as const;
    this.#trace({ transitionId, operation, step: "transition", state: "started" });
    let previousMode: Awaited<ReturnType<NativeAuthModeManager["status"]>>;
    try {
      previousMode = await this.#step(transitionId, operation, "native-preflight", async () => {
        const [, status] = await Promise.all([
          this.options.nativeAuthMode.preflightAccount(accountId),
          this.options.nativeAuthMode.status(),
        ]);
        return status;
      });
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      this.#reportFailure(transitionId, operation, preflight);
      return this.#finish(
        transitionId,
        operation,
        { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase },
        preflight.error,
      );
    }

    const leavingAutomaticMode = previousMode.mode === "automatic-router";
    let integration: Awaited<ReturnType<CodexIntegrationService["inspect"]>>;
    let history: Awaited<ReturnType<CodexSessionRetagService["status"]>> | null;
    try {
      integration = await this.#step(transitionId, operation, "integration-preflight", () =>
        this.options.service.inspect(),
      );
      history = leavingAutomaticMode
        ? await this.#step(transitionId, operation, "history-preflight", () =>
            this.options.sessionRetag.status(),
          )
        : null;
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      this.#reportFailure(transitionId, operation, preflight);
      return this.#finish(
        transitionId,
        operation,
        { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase },
        preflight.error,
      );
    }
    if (history?.repairRequired === true) {
      return this.#finish(transitionId, operation, {
        outcome: null,
        errorCode: "history-repair-required",
        failurePhase: "history",
      });
    }
    const connection = this.options.router.connection();
    if (integration.managed && connection === null) {
      return this.#finish(transitionId, operation, {
        outcome: null,
        errorCode: "router-unavailable",
        failurePhase: "preflight",
      });
    }

    const workflowFailure: { current: TransitionFailureError | null } = { current: null };
    let historyChanged = false;
    let bindingDisconnected = false;
    const outcome = await this.#step(transitionId, operation, "restart-codex", () =>
      this.options.desktopRestarter.restartWithCodexStopped(async () => {
        try {
          if (
            leavingAutomaticMode &&
            history !== null &&
            history.reverse.jsonlRecordsMatched + history.reverse.sqliteRowsMatched > 0
          ) {
            try {
              const result = await this.#step(transitionId, operation, "history-reverse", () =>
                this.options.sessionRetag.reverse({
                  confirmed: true,
                  codexClosed: true,
                }),
              );
              historyChanged = result.changed;
            } catch (error) {
              throw failure(error, "history", "history-operation-failed");
            }
          }
          if (integration.managed || integration.bound) {
            try {
              await this.#step(transitionId, operation, "binding-disconnect", () =>
                this.options.service.disconnect(),
              );
              bindingDisconnected = true;
            } catch (error) {
              throw failure(error, "binding", "integration-disconnect-failed");
            }
          }
          try {
            await this.#step(transitionId, operation, "native-account-activate", () =>
              this.options.nativeAuthMode.activateAccountWhileStopped(accountId, {
                transitionId,
                operation,
              }),
            );
          } catch (error) {
            throw failure(error, "credential", "operation-failed");
          }
        } catch (caught) {
          const primary =
            caught instanceof TransitionFailureError
              ? caught
              : failure(caught, "preflight", "operation-failed");
          workflowFailure.current = primary;
          if (subsystemRecoveryRequired(primary)) {
            throw primary;
          }
          try {
            if (bindingDisconnected && connection !== null) {
              await this.#step(transitionId, operation, "compensation-binding-connect", () =>
                this.options.service.connect({ consent: true, connection }),
              );
            }
            if (historyChanged) {
              await this.#step(transitionId, operation, "compensation-history-apply", () =>
                this.options.sessionRetag.apply({ confirmed: true, codexClosed: true }),
              );
            }
          } catch (error) {
            const compensated = compensationFailure(primary, error);
            workflowFailure.current = compensated;
            throw compensated;
          }
        }
      }),
    );

    if (workflowFailure.current !== null) {
      this.#reportFailure(transitionId, operation, workflowFailure.current);
    }
    const result = {
      outcome,
      errorCode:
        workflowFailure.current === null && restartSucceeded(outcome)
          ? null
          : (workflowFailure.current?.code ?? "operation-failed"),
      failurePhase: workflowFailure.current?.phase ?? null,
    };
    return this.#finish(transitionId, operation, result, workflowFailure.current?.error);
  }

  public async activateAutomaticIntegration(): Promise<IntegrationModeTransitionResult> {
    const transitionId = randomUUID();
    const operation = "activate-automatic" as const;
    this.#trace({ transitionId, operation, step: "transition", state: "started" });
    const connection = this.options.router.connection();
    if (connection === null) {
      return this.#finish(transitionId, operation, {
        outcome: null,
        errorCode: "router-unavailable",
        failurePhase: "preflight",
      });
    }
    let previousMode: Awaited<ReturnType<NativeAuthModeManager["status"]>>;
    let selectedInterfaceAccount: Awaited<
      ReturnType<NativeAuthModeManager["selectInterfaceAccount"]>
    >;
    const previousInterfaceAccount = this.options.nativeAuthMode.interfaceAccountId();
    try {
      previousMode = await this.#step(transitionId, operation, "native-preflight", async () => {
        const status = await this.options.nativeAuthMode.status();
        await this.options.nativeAuthMode.preflightAutomaticRestore({ transitionId, operation });
        return status;
      });
      selectedInterfaceAccount = await this.options.nativeAuthMode.selectInterfaceAccount();
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      this.#reportFailure(transitionId, operation, preflight);
      return this.#finish(
        transitionId,
        operation,
        { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase },
        preflight.error,
      );
    }
    const leavingNativeMode = previousMode.mode === "native-manual";
    let history: Awaited<ReturnType<CodexSessionRetagService["status"]>> | null;
    try {
      history = leavingNativeMode
        ? await this.#step(transitionId, operation, "history-preflight", () =>
            this.options.sessionRetag.status(),
          )
        : null;
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      this.#reportFailure(transitionId, operation, preflight);
      return this.#finish(
        transitionId,
        operation,
        { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase },
        preflight.error,
      );
    }
    if (history?.repairRequired === true) {
      return this.#finish(transitionId, operation, {
        outcome: null,
        errorCode: "history-repair-required",
        failurePhase: "history",
      });
    }

    const workflowFailure: { current: TransitionFailureError | null } = { current: null };
    let nativeRestored = false;
    let interfaceInstalled = false;
    let bindingConnected = false;
    const outcome = await this.#step(transitionId, operation, "restart-codex", () =>
      this.options.desktopRestarter.restartWithCodexStopped(async () => {
        try {
          try {
            await this.#step(transitionId, operation, "native-automatic-restore", () =>
              this.options.nativeAuthMode.restoreAutomaticWhileStopped({ transitionId, operation }),
            );
            nativeRestored = true;
          } catch (error) {
            throw failure(error, "credential", "operation-failed");
          }
          try {
            await this.#step(transitionId, operation, "interface-account-install", () =>
              this.options.nativeAuthMode.activateInterfaceAccountWhileStopped(
                selectedInterfaceAccount,
              ),
            );
            interfaceInstalled = true;
          } catch (error) {
            throw failure(error, "credential", "operation-failed");
          }
          try {
            await this.#step(transitionId, operation, "binding-connect", () =>
              this.options.service.connect({ consent: true, connection }),
            );
            bindingConnected = true;
          } catch (error) {
            throw failure(error, "binding", "integration-connect-failed");
          }
          if (
            leavingNativeMode &&
            history !== null &&
            history.forward.jsonlRecordsMatched + history.forward.sqliteRowsMatched > 0
          ) {
            try {
              await this.#step(transitionId, operation, "history-apply", () =>
                this.options.sessionRetag.apply({ confirmed: true, codexClosed: true }),
              );
            } catch (error) {
              throw failure(error, "history", "history-operation-failed");
            }
          }
        } catch (caught) {
          const primary =
            caught instanceof TransitionFailureError
              ? caught
              : failure(caught, "preflight", "operation-failed");
          workflowFailure.current = primary;
          if (
            primary.error instanceof NativeAuthModeError &&
            primary.error.code === "recovery-required"
          ) {
            throw primary;
          }
          try {
            if (bindingConnected) {
              await this.#step(transitionId, operation, "compensation-binding-disconnect", () =>
                this.options.service.disconnect(),
              );
            }
            if (interfaceInstalled && previousMode.mode === "automatic-router") {
              if (previousInterfaceAccount === null) {
                await this.options.nativeAuthMode.restoreAutomaticBaselineWhileStopped();
              } else {
                await this.options.nativeAuthMode.activateInterfaceAccountWhileStopped(
                  previousInterfaceAccount,
                );
              }
            }
            if (
              nativeRestored &&
              previousMode.mode === "native-manual" &&
              previousMode.activeAccountId !== null
            ) {
              await this.#step(
                transitionId,
                operation,
                "compensation-native-account-activate",
                () =>
                  this.options.nativeAuthMode.activateAccountWhileStopped(
                    previousMode.activeAccountId!,
                    { transitionId, operation },
                  ),
              );
            }
          } catch (error) {
            const compensated = compensationFailure(primary, error);
            workflowFailure.current = compensated;
            throw compensated;
          }
          if (subsystemRecoveryRequired(primary)) throw primary;
        }
      }),
    );

    if (workflowFailure.current !== null) {
      this.#reportFailure(transitionId, operation, workflowFailure.current);
    }
    const result = {
      outcome,
      errorCode:
        workflowFailure.current === null && restartSucceeded(outcome)
          ? null
          : (workflowFailure.current?.code ?? "operation-failed"),
      failurePhase: workflowFailure.current?.phase ?? null,
    };
    return this.#finish(transitionId, operation, result, workflowFailure.current?.error);
  }
}
