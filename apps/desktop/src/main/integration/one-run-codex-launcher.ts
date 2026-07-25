import type { StdioOptions } from "node:child_process";

import {
  OneRunAccountPinRegistry,
  parseOneRunAccountPinDeepLink,
  type CodexCliDiscoveryResult,
  type CodexSessionHandle,
  type CodexSessionLauncher,
  type LaunchCodexSessionInput,
  type OneRunAccountPinGrant,
} from "@codex-switcher/codex-integration";
import type { AccountId } from "@codex-switcher/core";

export type DesktopOneRunCodexLauncherErrorCode =
  "cli-ambiguous" | "cli-invalid-override" | "cli-not-found";

export class DesktopOneRunCodexLauncherError extends Error {
  public constructor(
    public readonly code: DesktopOneRunCodexLauncherErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DesktopOneRunCodexLauncherError";
  }
}

export interface DesktopOneRunCodexLaunchInput {
  readonly deepLink: string;
  readonly arguments?: readonly string[];
  readonly cwd?: string;
  readonly temporaryEnvironment?: Readonly<Record<string, string | undefined>>;
  readonly stdio?: StdioOptions;
  readonly signal?: AbortSignal;
}

export interface CodexSessionLaunchPort {
  launch(input: LaunchCodexSessionInput): CodexSessionHandle;
}

export interface DesktopOneRunCodexLauncherOptions {
  readonly discoverCli: () => CodexCliDiscoveryResult;
  readonly sessionLauncher: CodexSessionLaunchPort | CodexSessionLauncher;
  readonly registry?: OneRunAccountPinRegistry;
}

/**
 * Main-process boundary for issuing and consuming product-owned launch links.
 * It neither registers an OS protocol nor changes a shortcut or Codex binary.
 */
export class DesktopOneRunCodexLauncher {
  readonly #discoverCli: () => CodexCliDiscoveryResult;
  readonly #sessionLauncher: CodexSessionLaunchPort;
  readonly #registry: OneRunAccountPinRegistry;

  public constructor(options: DesktopOneRunCodexLauncherOptions) {
    this.#discoverCli = options.discoverCli;
    this.#sessionLauncher = options.sessionLauncher;
    this.#registry = options.registry ?? new OneRunAccountPinRegistry();
  }

  public issue(accountId: AccountId): OneRunAccountPinGrant {
    return this.#registry.issue(accountId);
  }

  public resolve(runToken: string): AccountId | null {
    return this.#registry.resolve(runToken);
  }

  public launch(input: DesktopOneRunCodexLaunchInput): CodexSessionHandle {
    // Validate before discovery, but consume only after a deterministic CLI was found.
    parseOneRunAccountPinDeepLink(input.deepLink);
    const discovery = this.#discoverCli();
    if (discovery.status === "ambiguous") {
      throw new DesktopOneRunCodexLauncherError(
        "cli-ambiguous",
        "More than one Codex CLI candidate was found",
      );
    }
    if (discovery.status === "invalid-override") {
      throw new DesktopOneRunCodexLauncherError(
        "cli-invalid-override",
        "The configured Codex CLI override is invalid",
      );
    }
    if (discovery.status === "not-found") {
      throw new DesktopOneRunCodexLauncherError("cli-not-found", "Codex CLI was not found");
    }

    const lease = this.#registry.claim(input.deepLink);
    try {
      return this.#sessionLauncher.launch({
        candidate: discovery.candidate,
        ...(input.arguments === undefined ? {} : { arguments: input.arguments }),
        ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
        ...(input.temporaryEnvironment === undefined
          ? {}
          : { temporaryEnvironment: input.temporaryEnvironment }),
        ...(input.stdio === undefined ? {} : { stdio: input.stdio }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        oneRunPinLease: lease,
      });
    } catch (error) {
      lease.release();
      throw error;
    }
  }
}
