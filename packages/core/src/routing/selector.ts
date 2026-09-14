import type {
  AccountAvailability,
  AccountRoutingPriority,
  ManagedAccount,
} from "../domain/account.js";
import type { AccountId } from "../domain/ids.js";

const MAX_SELECTION_CANDIDATES = 1_024;

export type ManualPinScope = "global" | "one-run";

export interface ManualAccountPin {
  readonly accountId: AccountId;
  /**
   * Selection never performs the fallback itself. This flag only authorizes a
   * caller to make a separate, visible automatic-selection decision.
   */
  readonly fallbackAllowed?: boolean;
}

export interface ManualAccountPins {
  readonly global?: ManualAccountPin;
  readonly oneRun?: ManualAccountPin;
}

export type ManualSelectionCandidate = Pick<ManagedAccount, "id" | "enabled" | "status">;

export type PrioritizedSelectionCandidate = ManualSelectionCandidate & {
  readonly routingPriority: AccountRoutingPriority;
};

export type ManualPinUnavailableReason =
  | "account-not-found"
  | "account-disabled"
  | "availability-unknown"
  | "cooldown-active"
  | "quota-exhausted"
  | "reauth-required"
  | "account-error";

export type ManualAccountSelection =
  | {
      readonly kind: "automatic";
    }
  | {
      readonly kind: "selected";
      readonly accountId: AccountId;
      readonly scope: ManualPinScope;
      readonly reason: "manual-pin";
    }
  | {
      readonly kind: "unavailable";
      readonly accountId: AccountId;
      readonly scope: ManualPinScope;
      readonly reason: ManualPinUnavailableReason;
      readonly fallbackAllowed: boolean;
    };

function unavailableReason(candidate: ManualSelectionCandidate): ManualPinUnavailableReason | null {
  if (!candidate.enabled || candidate.status === "disabled") return "account-disabled";

  const availabilityReasons = {
    unknown: "availability-unknown",
    ready: null,
    refreshing: null,
    cooldown: "cooldown-active",
    "quota-exhausted": "quota-exhausted",
    "reauth-required": "reauth-required",
    disabled: "account-disabled",
    error: "account-error",
  } as const satisfies Record<AccountAvailability, ManualPinUnavailableReason | null>;
  return availabilityReasons[candidate.status];
}

function requestedPin(
  pins: ManualAccountPins,
): { readonly pin: ManualAccountPin; readonly scope: ManualPinScope } | undefined {
  if (pins.oneRun !== undefined) return { pin: pins.oneRun, scope: "one-run" };
  if (pins.global !== undefined) return { pin: pins.global, scope: "global" };
  return undefined;
}

function indexCandidates(
  candidates: readonly ManualSelectionCandidate[],
): ReadonlyMap<AccountId, ManualSelectionCandidate> {
  if (candidates.length > MAX_SELECTION_CANDIDATES) {
    throw new RangeError(`Manual selection accepts at most ${MAX_SELECTION_CANDIDATES} candidates`);
  }

  const indexed = new Map<AccountId, ManualSelectionCandidate>();
  for (const candidate of candidates) {
    if (indexed.has(candidate.id)) {
      throw new TypeError("Manual selection candidates must have unique account IDs");
    }
    indexed.set(candidate.id, candidate);
  }
  return indexed;
}

/**
 * Resolves only an explicit manual pin. It never selects an alternative
 * account, mutates pin state, or performs automatic routing.
 *
 * A one-run pin wins over a global pin for the entire caller-owned run scope.
 * If the requested account is unavailable, the typed result preserves that
 * ownership even when explicit fallback permission exists.
 */
export function selectManualAccount(
  candidates: readonly ManualSelectionCandidate[],
  pins: ManualAccountPins,
): ManualAccountSelection {
  const indexed = indexCandidates(candidates);
  const requested = requestedPin(pins);
  if (requested === undefined) return { kind: "automatic" };

  const candidate = indexed.get(requested.pin.accountId);
  const reason = candidate === undefined ? "account-not-found" : unavailableReason(candidate);
  if (reason !== null) {
    return {
      kind: "unavailable",
      accountId: requested.pin.accountId,
      scope: requested.scope,
      reason,
      fallbackAllowed: requested.pin.fallbackAllowed === true,
    };
  }

  return {
    kind: "selected",
    accountId: requested.pin.accountId,
    scope: requested.scope,
    reason: "manual-pin",
  };
}
