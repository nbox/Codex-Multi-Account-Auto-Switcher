import {
  CodexIntegrationError,
  CodexSessionRetagError,
  type CodexIntegrationService,
  type CodexRouterConnection,
  type CodexSessionRetagService,
} from "@codex-switcher/codex-integration";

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
 * Coordinates cross-component mode changes without inventing a second transaction system.
 * Each owning subsystem keeps its own journal; this workflow provides one stopped-Codex window,
 * prefix-safe ordering, and bounded in-process compensation.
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
        | "restoreAutomaticWhileStopped"
      >;
    },
  ) {}

  public async removeActiveNativeAccount(
    accountId: string,
    replacementAccountId: string | null,
  ): Promise<IntegrationModeTransitionResult> {
    try {
      await this.options.nativeAuthMode.preflightActiveAccountRemoval(
        accountId,
        replacementAccountId,
      );
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      return { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase };
    }

    const workflowFailure: { current: TransitionFailureError | null } = { current: null };
    const outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
      try {
        await this.options.nativeAuthMode.removeActiveAccountWhileStopped(
          accountId,
          replacementAccountId,
        );
      } catch (error) {
        const credentialFailure = failure(error, "credential", "operation-failed");
        workflowFailure.current = credentialFailure;
        throw credentialFailure;
      }
    });

    return {
      outcome,
      errorCode:
        workflowFailure.current === null && restartSucceeded(outcome)
          ? null
          : (workflowFailure.current?.code ?? "operation-failed"),
      failurePhase: workflowFailure.current?.phase ?? null,
    };
  }

  public async activateNativeAccount(accountId: string): Promise<IntegrationModeTransitionResult> {
    let previousMode: Awaited<ReturnType<NativeAuthModeManager["status"]>>;
    try {
      [, previousMode] = await Promise.all([
        this.options.nativeAuthMode.preflightAccount(accountId),
        this.options.nativeAuthMode.status(),
      ]);
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      return { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase };
    }

    const leavingAutomaticMode = previousMode.mode === "automatic-router";
    let integration: Awaited<ReturnType<CodexIntegrationService["inspect"]>>;
    let history: Awaited<ReturnType<CodexSessionRetagService["status"]>> | null;
    try {
      [integration, history] = await Promise.all([
        this.options.service.inspect(),
        leavingAutomaticMode ? this.options.sessionRetag.status() : Promise.resolve(null),
      ]);
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      return { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase };
    }
    if (history?.repairRequired === true) {
      return {
        outcome: null,
        errorCode: "history-repair-required",
        failurePhase: "history",
      };
    }
    const connection = this.options.router.connection();
    if (integration.managed && connection === null) {
      return { outcome: null, errorCode: "router-unavailable", failurePhase: "preflight" };
    }

    const workflowFailure: { current: TransitionFailureError | null } = { current: null };
    let historyChanged = false;
    let bindingDisconnected = false;
    const outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
      try {
        if (
          leavingAutomaticMode &&
          history !== null &&
          history.reverse.jsonlRecordsMatched + history.reverse.sqliteRowsMatched > 0
        ) {
          try {
            const result = await this.options.sessionRetag.reverse({
              confirmed: true,
              codexClosed: true,
            });
            historyChanged = result.changed;
          } catch (error) {
            throw failure(error, "history", "history-operation-failed");
          }
        }
        if (integration.managed || integration.bound) {
          try {
            await this.options.service.disconnect();
            bindingDisconnected = true;
          } catch (error) {
            throw failure(error, "binding", "integration-disconnect-failed");
          }
        }
        try {
          await this.options.nativeAuthMode.activateAccountWhileStopped(accountId);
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
            await this.options.service.connect({ consent: true, connection });
          }
          if (historyChanged) {
            await this.options.sessionRetag.apply({ confirmed: true, codexClosed: true });
          }
        } catch (error) {
          const compensated = compensationFailure(primary, error);
          workflowFailure.current = compensated;
          throw compensated;
        }
      }
    });

    return {
      outcome,
      errorCode:
        workflowFailure.current === null && restartSucceeded(outcome)
          ? null
          : (workflowFailure.current?.code ?? "operation-failed"),
      failurePhase: workflowFailure.current?.phase ?? null,
    };
  }

  public async activateAutomaticIntegration(): Promise<IntegrationModeTransitionResult> {
    const connection = this.options.router.connection();
    if (connection === null) {
      return { outcome: null, errorCode: "router-unavailable", failurePhase: "preflight" };
    }
    let previousMode: Awaited<ReturnType<NativeAuthModeManager["status"]>>;
    try {
      previousMode = await this.options.nativeAuthMode.status();
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      return { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase };
    }
    const leavingNativeMode = previousMode.mode === "native-manual";
    let history: Awaited<ReturnType<CodexSessionRetagService["status"]>> | null;
    try {
      history = leavingNativeMode ? await this.options.sessionRetag.status() : null;
    } catch (error) {
      const preflight = failure(error, "preflight", "operation-failed");
      return { outcome: null, errorCode: preflight.code, failurePhase: preflight.phase };
    }
    if (history?.repairRequired === true) {
      return {
        outcome: null,
        errorCode: "history-repair-required",
        failurePhase: "history",
      };
    }

    const workflowFailure: { current: TransitionFailureError | null } = { current: null };
    let nativeRestored = false;
    let bindingConnected = false;
    const outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
      try {
        try {
          await this.options.nativeAuthMode.restoreAutomaticWhileStopped();
          nativeRestored = true;
        } catch (error) {
          throw failure(error, "credential", "operation-failed");
        }
        try {
          await this.options.service.connect({ consent: true, connection });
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
            await this.options.sessionRetag.apply({ confirmed: true, codexClosed: true });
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
          if (bindingConnected) await this.options.service.disconnect();
          if (
            nativeRestored &&
            previousMode.mode === "native-manual" &&
            previousMode.activeAccountId !== null
          ) {
            await this.options.nativeAuthMode.activateAccountWhileStopped(
              previousMode.activeAccountId,
            );
          }
        } catch (error) {
          const compensated = compensationFailure(primary, error);
          workflowFailure.current = compensated;
          throw compensated;
        }
        if (subsystemRecoveryRequired(primary)) throw primary;
      }
    });

    return {
      outcome,
      errorCode:
        workflowFailure.current === null && restartSucceeded(outcome)
          ? null
          : (workflowFailure.current?.code ?? "operation-failed"),
      failurePhase: workflowFailure.current?.phase ?? null,
    };
  }
}
