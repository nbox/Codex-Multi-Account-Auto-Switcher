import type { AccountId } from "@codex-switcher/core";

import type {
  AccountSelectionAcceptance,
  AccountSelectionFailure,
  AccountSelectionQuotaFailure,
  AccountSelectionPort,
  AccountSelectionUnavailable,
  SelectedAccount,
} from "../upstream/account-aware-responses.js";
import type { SessionAffinityStore } from "./affinity.js";

type SelectionInput = Parameters<AccountSelectionPort["select"]>[0];

export interface EligibleSessionAccountPort {
  resolveEligible(accountId: AccountId, input: SelectionInput): Promise<SelectedAccount | null>;
}

/**
 * Adds a session preference in front of an automatic selector. The existing
 * account is revalidated for every request and a new binding is written only
 * through the explicit post-acceptance hook called by the upstream handler.
 */
export class SessionAffinitySelector implements AccountSelectionPort {
  readonly #store: SessionAffinityStore;
  readonly #eligibleAccounts: EligibleSessionAccountPort;
  readonly #fallback: AccountSelectionPort;

  public constructor(options: {
    readonly store: SessionAffinityStore;
    readonly eligibleAccounts: EligibleSessionAccountPort;
    readonly fallback: AccountSelectionPort;
  }) {
    this.#store = options.store;
    this.#eligibleAccounts = options.eligibleAccounts;
    this.#fallback = options.fallback;
  }

  public async select(input: SelectionInput): Promise<SelectedAccount | null> {
    if (input.signal.aborted) return null;
    if (input.requiredAccountId !== undefined) return this.#fallback.select(input);
    // A one-run account is owned by the child-process lifetime and must win
    // over any longer-lived session preference.
    if (input.oneRunAccountId !== undefined) return this.#fallback.select(input);
    const preferred = this.#store.getPreferredAccountId(input.sessionKey);
    if (preferred !== null) {
      if (input.excludeAccountIds?.includes(preferred) === true) {
        this.#store.forgetSession(input.sessionKey);
        return this.#fallback.select(input);
      }
      let resolved: SelectedAccount | null = null;
      try {
        resolved = await this.#eligibleAccounts.resolveEligible(preferred, input);
      } catch {
        resolved = null;
      }
      if (input.signal.aborted) return null;
      if (resolved !== null && resolved.accountId === preferred) return resolved;
      this.#store.forgetSession(input.sessionKey);
    }
    return this.#fallback.select(input);
  }

  public async recordAccepted(acceptance: AccountSelectionAcceptance): Promise<void> {
    if (acceptance.responseStatus < 200 || acceptance.responseStatus >= 300) return;
    if (acceptance.oneRunAccountId === undefined) {
      this.#store.remember(acceptance.sessionKey, acceptance.accountId);
    }
    await this.#fallback.recordAccepted?.(acceptance);
  }

  public recordFailure(failure: AccountSelectionFailure): void {
    this.#fallback.recordFailure?.(failure);
  }

  public takeUnavailableReason(requestId: string): string | undefined {
    return this.#fallback.takeUnavailableReason?.(requestId);
  }

  public takeUnavailableState(requestId: string): AccountSelectionUnavailable | undefined {
    return this.#fallback.takeUnavailableState?.(requestId);
  }

  public recordQuotaFailure(failure: AccountSelectionQuotaFailure): void | Promise<void> {
    return this.#fallback.recordQuotaFailure?.(failure);
  }

  public recordModelUnsupported(
    input: Parameters<NonNullable<AccountSelectionPort["recordModelUnsupported"]>>[0],
  ): void | Promise<void> {
    return this.#fallback.recordModelUnsupported?.(input);
  }
}
