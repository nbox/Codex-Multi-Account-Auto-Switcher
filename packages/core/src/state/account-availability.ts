import type { AccountAvailability } from "../domain/account.js";
import { InvalidStateTransitionError } from "../errors/domain-error.js";

const allowedTransitions = {
  unknown: ["ready", "refreshing", "reauth-required", "disabled", "error"],
  ready: ["refreshing", "cooldown", "quota-exhausted", "reauth-required", "disabled", "error"],
  refreshing: ["ready", "cooldown", "quota-exhausted", "reauth-required", "disabled", "error"],
  cooldown: ["ready", "refreshing", "quota-exhausted", "reauth-required", "disabled", "error"],
  "quota-exhausted": ["ready", "refreshing", "cooldown", "reauth-required", "disabled", "error"],
  "reauth-required": ["refreshing", "disabled", "error"],
  disabled: ["unknown"],
  error: ["unknown", "ready", "refreshing", "reauth-required", "disabled"],
} as const satisfies Record<AccountAvailability, readonly AccountAvailability[]>;

export function canTransitionAccountAvailability(
  from: AccountAvailability,
  to: AccountAvailability,
): boolean {
  if (from === to) return true;
  return (allowedTransitions[from] as readonly AccountAvailability[]).includes(to);
}

export function transitionAccountAvailability(
  from: AccountAvailability,
  to: AccountAvailability,
): AccountAvailability {
  if (!canTransitionAccountAvailability(from, to)) {
    throw new InvalidStateTransitionError("account-availability", from, to);
  }
  return to;
}
