import type { AccountId } from "@codex-switcher/core";

import type { SessionResponseAnchor } from "./affinity.js";

const MAX_RESPONSE_ID_LENGTH = 512;

export type ResponseAnchorOwnerEvidence =
  | { readonly kind: "owner"; readonly accountId: AccountId }
  | { readonly kind: "missing" }
  | { readonly kind: "unknown" }
  | { readonly kind: "conflict" };

export type ResponseAnchorSource = "client-supplied" | "session-injected";

export type ResponseAnchorResolution =
  | {
      readonly kind: "unanchored";
      readonly payload: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: "anchored";
      readonly source: ResponseAnchorSource;
      readonly responseId: string;
      readonly requiredAccountId: AccountId;
      readonly payload: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: "rejected";
      readonly reason:
        "invalid-anchor" | "stale-anchor" | "owner-unknown" | "owner-conflict" | "account-mismatch";
    };

export interface ResolveResponseAnchorInput {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly clientOwner?: ResponseAnchorOwnerEvidence;
  readonly sessionAnchor?: SessionResponseAnchor | null;
  readonly selectedAccountId?: AccountId;
}

function responseId(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_RESPONSE_ID_LENGTH ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return null;
  }
  return value;
}

function accountMatches(selected: AccountId | undefined, required: AccountId): boolean {
  return selected === undefined || selected === required;
}

/**
 * Resolves Responses continuity without caller-precedence fallback. Explicit
 * client anchors are preserved, while a stored session anchor is injected only
 * with its owning account. Unknown, stale, conflicting or cross-account state
 * fails closed before an upstream request is created.
 */
export function resolveResponseAnchor(input: ResolveResponseAnchorInput): ResponseAnchorResolution {
  const hasClientAnchor = Object.hasOwn(input.payload, "previous_response_id");
  const clientValue = input.payload["previous_response_id"];
  if (hasClientAnchor && clientValue !== null) {
    const clientResponseId = responseId(clientValue);
    if (clientResponseId === null) return { kind: "rejected", reason: "invalid-anchor" };
    const owner = input.clientOwner ?? { kind: "unknown" as const };
    if (owner.kind === "missing") return { kind: "rejected", reason: "stale-anchor" };
    if (owner.kind === "unknown") return { kind: "rejected", reason: "owner-unknown" };
    if (owner.kind === "conflict") return { kind: "rejected", reason: "owner-conflict" };
    if (!accountMatches(input.selectedAccountId, owner.accountId)) {
      return { kind: "rejected", reason: "account-mismatch" };
    }
    return {
      kind: "anchored",
      source: "client-supplied",
      responseId: clientResponseId,
      requiredAccountId: owner.accountId,
      payload: input.payload,
    };
  }
  const sessionAnchor = input.sessionAnchor;
  if (sessionAnchor === undefined || sessionAnchor === null) {
    return { kind: "unanchored", payload: input.payload };
  }
  const sessionResponseId = responseId(sessionAnchor.responseId);
  if (sessionResponseId === null) return { kind: "rejected", reason: "invalid-anchor" };
  if (!accountMatches(input.selectedAccountId, sessionAnchor.accountId)) {
    return { kind: "rejected", reason: "account-mismatch" };
  }
  return {
    kind: "anchored",
    source: "session-injected",
    responseId: sessionResponseId,
    requiredAccountId: sessionAnchor.accountId,
    payload: { ...input.payload, previous_response_id: sessionResponseId },
  };
}
