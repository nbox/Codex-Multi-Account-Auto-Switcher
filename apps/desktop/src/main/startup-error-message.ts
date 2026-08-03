import { MigrationError } from "@codex-switcher/storage";
import type { TranslationKey } from "@codex-switcher/localization";

import { safeErrorMessage } from "./diagnostics/redaction.js";
import { CredentialVaultStartupError } from "./security/credential-vault-startup-error.js";

type Translate = (key: TranslationKey) => string;

export interface StartupErrorPresentation {
  readonly message: string;
  readonly detail?: string;
  readonly recovery: "macos-keychain" | null;
}

function findMigrationError(error: unknown): MigrationError | null {
  const visited = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !visited.has(current)) {
    if (current instanceof MigrationError) return current;
    visited.add(current);
    current = current.cause;
  }
  return null;
}

export function startupErrorPresentation(
  error: unknown,
  translate: Translate,
  fallback: string,
  platform: NodeJS.Platform,
): StartupErrorPresentation {
  const migrationError = findMigrationError(error);
  if (migrationError?.code === "DATABASE_TOO_NEW") {
    return { message: translate("main:dialogs.databaseTooNew"), recovery: null };
  }
  const vaultError = findCause(error, CredentialVaultStartupError);
  if (vaultError?.failure.state === "locked") {
    if (platform === "darwin") {
      return {
        message: translate("main:dialogs.keychainAccessDenied"),
        detail: translate("main:dialogs.keychainRecoverySteps"),
        recovery: "macos-keychain",
      };
    }
    return { message: translate("main:dialogs.credentialVaultLocked"), recovery: null };
  }
  if (vaultError?.failure.state === "corrupt") {
    return { message: translate("main:dialogs.credentialVaultCorrupt"), recovery: null };
  }
  if (vaultError?.failure.state === "unavailable") {
    return { message: translate("main:dialogs.credentialVaultUnavailable"), recovery: null };
  }
  return { message: safeErrorMessage(error, fallback), recovery: null };
}

function findCause<T extends Error>(
  error: unknown,
  ErrorType: abstract new (...args: never[]) => T,
): T | null {
  const visited = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !visited.has(current)) {
    if (current instanceof ErrorType) return current;
    visited.add(current);
    current = current.cause;
  }
  return null;
}
