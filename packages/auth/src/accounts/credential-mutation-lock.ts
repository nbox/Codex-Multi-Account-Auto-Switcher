import { createAsyncMutex, type AccountId, type AsyncMutex } from "@codex-switcher/core";

import type { OAuthCredentialVaultPort, OAuthStoredCredential } from "./credential-vault-port.js";

// Enrollment and refresh receive the same vault port in the desktop runtime.
// Share the short credential-commit lock without serializing provider requests.
const locks = new WeakMap<OAuthCredentialVaultPort, Map<AccountId, AsyncMutex>>();

export function withCredentialMutationLock<T>(
  vault: OAuthCredentialVaultPort,
  accountId: AccountId,
  action: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  let byAccount = locks.get(vault);
  if (byAccount === undefined) {
    byAccount = new Map();
    locks.set(vault, byAccount);
  }
  let mutex = byAccount.get(accountId);
  if (mutex === undefined) {
    mutex = createAsyncMutex();
    byAccount.set(accountId, mutex);
  }
  return mutex.runExclusive(action, signal);
}

export function credentialUnchanged(
  previous: OAuthStoredCredential,
  current: OAuthStoredCredential | null,
): boolean {
  return (
    current !== null &&
    current.accessToken === previous.accessToken &&
    current.refreshToken === previous.refreshToken &&
    current.idToken === previous.idToken &&
    current.expiresAt === previous.expiresAt &&
    current.accountId === previous.accountId &&
    current.workspaceId === previous.workspaceId &&
    current.tokenVersion === previous.tokenVersion
  );
}
