import { describe, expect, it } from "vitest";

import { MigrationError } from "@codex-switcher/storage";

import { CredentialVaultStartupError } from "./security/credential-vault-startup-error.js";
import { startupErrorPresentation } from "./startup-error-message.js";

describe("startup error message", () => {
  const translations: Record<string, string> = {
    "main:dialogs.databaseTooNew": "Install a current build; data is unchanged.",
    "main:dialogs.keychainAccessDenied": "Protected credentials are unavailable.",
    "main:dialogs.keychainRecoverySteps": "Restart, allow Keychain access, and do not delete it.",
    "main:dialogs.credentialVaultLocked": "Unlock the operating-system credential store.",
    "main:dialogs.credentialVaultCorrupt": "The encrypted vault could not be verified.",
    "main:dialogs.credentialVaultUnavailable": "The encrypted vault could not be read.",
  };
  const translate = (key: string) => translations[key] ?? key;
  const messageFor = (error: unknown, fallback = "fallback") =>
    startupErrorPresentation(error, translate, fallback, "linux").message;

  it("explains a future database without exposing the raw migration failure", () => {
    const error = new MigrationError(
      "DATABASE_TOO_NEW",
      "Database schema version 3 is newer than supported version 2",
    );
    expect(messageFor(error)).toBe("Install a current build; data is unchanged.");
  });

  it("recognizes a wrapped migration failure", () => {
    const error = new Error("storage startup failed", {
      cause: new MigrationError("DATABASE_TOO_NEW", "private version detail"),
    });
    expect(messageFor(error)).toBe("Install a current build; data is unchanged.");
  });

  it("keeps the redacted generic fallback for unrelated failures", () => {
    expect(messageFor(new Error("ordinary failure"))).toBe("ordinary failure");
  });

  it("offers only macOS Keychain recovery for a locked credential vault", () => {
    const error = new Error("account runtime failed", {
      cause: new CredentialVaultStartupError({
        state: "locked",
        reason: "master-key-unprotect-failed",
      }),
    });

    expect(startupErrorPresentation(error, translate, "fallback", "darwin")).toEqual({
      message: "Protected credentials are unavailable.",
      detail: "Restart, allow Keychain access, and do not delete it.",
      recovery: "macos-keychain",
    });
    expect(startupErrorPresentation(error, translate, "fallback", "linux")).toEqual({
      message: "Unlock the operating-system credential store.",
      recovery: null,
    });
  });

  it("keeps corrupt and unavailable vault failures separate from access recovery", () => {
    expect(
      startupErrorPresentation(
        new CredentialVaultStartupError({ state: "corrupt", reason: "key-verification-failed" }),
        translate,
        "fallback",
        "darwin",
      ),
    ).toEqual({ message: "The encrypted vault could not be verified.", recovery: null });
    expect(
      startupErrorPresentation(
        new CredentialVaultStartupError({
          state: "unavailable",
          reason: "persistence-unavailable",
        }),
        translate,
        "fallback",
        "darwin",
      ),
    ).toEqual({ message: "The encrypted vault could not be read.", recovery: null });
  });
});
