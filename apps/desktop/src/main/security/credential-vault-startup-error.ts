import type { VaultOpenResult } from "@codex-switcher/storage";

export type CredentialVaultOpenFailure = Exclude<VaultOpenResult, { readonly state: "ready" }>;

export class CredentialVaultStartupError extends Error {
  public constructor(public readonly failure: CredentialVaultOpenFailure) {
    super(`Credential vault is ${failure.state}`);
    this.name = "CredentialVaultStartupError";
  }
}
