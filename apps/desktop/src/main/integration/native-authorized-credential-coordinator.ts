import type { AccountId } from "@codex-switcher/core";

import type {
  CodexDesktopRestarter,
  CodexDesktopRestartOutcome,
} from "./codex-desktop-restarter.js";
import { NativeAuthModeError, type NativeAuthModeManager } from "./native-auth-mode.js";

function restartSucceeded(outcome: CodexDesktopRestartOutcome): boolean {
  return outcome === "restarted" || outcome === "started";
}

/**
 * Reconciles an OAuth result with the credential file owned by native mode.
 * Inactive and newly added accounts require no Codex mutation. The active
 * account is replaced only inside the restarter's stopped-Codex window.
 */
export class NativeAuthorizedCredentialCoordinator {
  public constructor(
    private readonly options: {
      readonly nativeAuthMode: Pick<
        NativeAuthModeManager,
        "status" | "replaceAuthorizedActiveCredentialWhileStopped"
      >;
      readonly desktopRestarter: Pick<CodexDesktopRestarter, "restartWithCodexStopped">;
    },
  ) {}

  public async reconcile(accountId: AccountId): Promise<"not-active" | CodexDesktopRestartOutcome> {
    const status = await this.options.nativeAuthMode.status();
    if (status.mode !== "native-manual" || status.activeAccountId !== accountId) {
      return "not-active";
    }

    let installationError: unknown;
    const outcome = await this.options.desktopRestarter.restartWithCodexStopped(async () => {
      try {
        const replaced =
          await this.options.nativeAuthMode.replaceAuthorizedActiveCredentialWhileStopped(
            accountId,
          );
        if (!replaced) {
          throw new NativeAuthModeError(
            "native-auth-drift",
            "Active native account changed during credential reconciliation",
          );
        }
      } catch (error) {
        installationError = error;
        throw error;
      }
    });
    if (!restartSucceeded(outcome)) {
      throw new NativeAuthModeError(
        installationError instanceof NativeAuthModeError
          ? installationError.code
          : "operation-failed",
        `Authorized native credential could not be activated (${outcome})`,
        installationError === undefined ? {} : { cause: installationError },
      );
    }
    return outcome;
  }
}
