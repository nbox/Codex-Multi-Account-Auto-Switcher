import {
  withAccountAvailability,
  type AccountAvailability,
  type AccountIssue,
  type AccountIssueSource,
  type ManagedAccount,
} from "../domain/account.js";
import { canTransitionAccountAvailability } from "./account-availability.js";

/** A success names the domain it actually verified; a failure cannot repair another cause. */
export type AccountAvailabilityEvidence = "failure" | AccountIssueSource;

function resolvesAttention(
  account: ManagedAccount,
  evidence: AccountAvailabilityEvidence,
): boolean {
  if (evidence === "failure") return false;
  // An access-token probe cannot establish that a rejected refresh-token chain works.
  if (account.issue?.code === "refresh-rejected") return evidence === "credential-refresh";
  if (account.issue !== undefined) return account.issue.source === evidence;
  // Legacy reauthentication rows may lack an issue, but a new credential chain repairs them.
  return account.status === "reauth-required" && evidence === "credential-refresh";
}

/** Keep an unresolved Attention cause durable across unrelated/inconclusive observations. */
export function withAccountAvailabilityObservation(
  account: ManagedAccount,
  target: AccountAvailability,
  evidence: AccountAvailabilityEvidence,
  issue?: AccountIssue,
): ManagedAccount {
  if (!account.enabled || account.status === "disabled") return account;
  if (
    account.status === "quota-exhausted" &&
    (target === "cooldown" || (target === "ready" && evidence !== "quota-refresh"))
  ) {
    // A token refresh, health check, or failed probe does not restore capacity.
    return account;
  }
  if (
    (account.status === "reauth-required" || account.status === "error") &&
    !resolvesAttention(account, evidence)
  ) {
    // A proven missing/rejected refresh chain outranks a generic check failure. Otherwise
    // a later access/quota success could incorrectly erase that stronger blocker.
    if (
      evidence === "failure" &&
      (issue?.code === "refresh-rejected" || issue?.code === "credential-missing") &&
      issue.source === "credential-refresh" &&
      account.issue?.code !== "refresh-rejected" &&
      !(
        issue.code === "credential-missing" &&
        account.issue?.code === "credential-missing" &&
        account.issue.source === "credential-refresh"
      )
    ) {
      return withAccountAvailability(account, "reauth-required", issue);
    }
    return account;
  }
  if (
    !canTransitionAccountAvailability(account.status, target) &&
    !(
      canTransitionAccountAvailability(account.status, "refreshing") &&
      canTransitionAccountAvailability("refreshing", target)
    )
  ) {
    return account;
  }
  return withAccountAvailability(account, target, issue);
}
