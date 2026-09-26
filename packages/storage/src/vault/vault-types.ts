import type { AccountId } from "@codex-switcher/core";

export interface OAuthCredentialSecret {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly idToken?: string;
  readonly expiresAt?: string;
  readonly accountId?: string;
  readonly workspaceId?: string;
  readonly tokenVersion: number;
}

export interface MasterKeyProtector {
  isAvailable(): boolean;
  protect(masterKey: Uint8Array): Promise<Uint8Array>;
  unprotect(protectedMasterKey: Uint8Array): Promise<Uint8Array>;
}

export interface CredentialVault {
  has(accountId: AccountId): boolean;
  get(accountId: AccountId): Promise<OAuthCredentialSecret | null>;
  put(accountId: AccountId, secret: OAuthCredentialSecret): Promise<void>;
  putIfUnchanged(
    accountId: AccountId,
    expectedFullSecret: OAuthCredentialSecret,
    next: OAuthCredentialSecret,
  ): Promise<boolean>;
  remove(accountId: AccountId): Promise<boolean>;
  close(): Promise<void>;
}

export type VaultOpenResult =
  | { readonly state: "ready"; readonly vault: CredentialVault }
  | {
      readonly state: "locked";
      readonly reason:
        "key-protection-unavailable" | "master-key-protect-failed" | "master-key-unprotect-failed";
    }
  | {
      readonly state: "corrupt";
      readonly reason: "invalid-document" | "key-verification-failed";
    }
  | { readonly state: "unavailable"; readonly reason: "persistence-unavailable" };

export type VaultErrorCode =
  "VAULT_CLOSED" | "INVALID_CREDENTIAL" | "CORRUPT_RECORD" | "PERSISTENCE_UNAVAILABLE";

export class VaultError extends Error {
  public constructor(
    public readonly code: VaultErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "VaultError";
  }
}
