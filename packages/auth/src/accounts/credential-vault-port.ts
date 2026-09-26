import type { AccountId } from "@codex-switcher/core";

export interface OAuthStoredCredential {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly idToken?: string;
  readonly expiresAt: string;
  readonly accountId?: string;
  readonly workspaceId?: string;
  readonly tokenVersion: number;
}

export interface OAuthCredentialVaultPort {
  get(accountId: AccountId): Promise<OAuthStoredCredential | null>;
  put(accountId: AccountId, credential: OAuthStoredCredential): Promise<void>;
  remove(accountId: AccountId): Promise<boolean>;
}
