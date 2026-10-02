import type { RefreshCoordinator } from "@codex-switcher/auth";
import type { AccountId, Clock } from "@codex-switcher/core";
import type { AccountCredentialPort } from "@codex-switcher/router";
import type { CredentialVault, OAuthCredentialSecret } from "@codex-switcher/storage";

const DEFAULT_EXPIRY_SKEW_MS = 5 * 60_000;

function expiryTime(credential: OAuthCredentialSecret): number | null {
  if (credential.expiresAt === undefined) return null;
  const parsed = Date.parse(credential.expiresAt);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The sole router-facing credential reader. It joins scheduled refresh with a
 * request-time freshness barrier so startup and resume races cannot leak an
 * expired access token into an upstream request.
 */
export class FreshAccountCredentialPort implements AccountCredentialPort {
  #closed = false;

  public close(): void {
    this.#closed = true;
  }

  public constructor(
    private readonly vault: CredentialVault,
    private readonly refresh: Pick<RefreshCoordinator, "refresh">,
    private readonly clock: Clock,
    private readonly expirySkewMs = DEFAULT_EXPIRY_SKEW_MS,
    private readonly nativeCredential?: {
      get(
        accountId: AccountId,
      ): Promise<{ accessToken: string; providerAccountId: string } | null | undefined>;
    },
  ) {}

  public async get(
    accountId: AccountId,
    options: Parameters<AccountCredentialPort["get"]>[1] = {},
  ): Promise<{
    readonly accessToken: string;
    readonly providerAccountId: string;
  } | null> {
    const cancelled = () => this.#closed || options.signal?.aborted === true;
    if (cancelled()) return null;
    const native = await this.nativeCredential?.get(accountId);
    if (cancelled()) return null;
    if (native !== undefined) {
      // Codex, not Switcher, owns this rotating token. A 401 does not prove
      // Codex has refreshed it, so never replay with the same native token.
      return options.forceRefresh === true ? null : native;
    }
    const before = await this.vault.get(accountId);
    if (cancelled()) return null;
    if (before === null || before.accessToken.length === 0) return null;

    const now = this.clock.now().getTime();
    const beforeExpiry = expiryTime(before);
    const shouldRefresh =
      options.forceRefresh === true ||
      (beforeExpiry !== null && beforeExpiry <= now + Math.max(0, this.expirySkewMs));
    let credential = before;

    if (shouldRefresh) {
      const outcome = await this.refresh.refresh(accountId, options.signal).catch(() => null);
      if (cancelled()) return null;
      const after = await this.vault.get(accountId);
      if (cancelled()) return null;
      if (after !== null) credential = after;

      if (options.forceRefresh === true) {
        const rotated =
          credential.tokenVersion > before.tokenVersion || outcome?.status === "refreshed";
        if (!rotated) return null;
      }
    }

    const currentExpiry = expiryTime(credential);
    if (currentExpiry !== null && currentExpiry <= this.clock.now().getTime()) return null;
    if (credential.accessToken.length === 0) return null;
    return {
      accessToken: credential.accessToken,
      providerAccountId: credential.accountId ?? credential.workspaceId ?? String(accountId),
    };
  }
}
