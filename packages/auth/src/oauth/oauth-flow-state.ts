export const oauthFlowStates = [
  "created",
  "listening",
  "browser-opened",
  "callback-received",
  "exchanging",
  "completed",
  "cancelled",
  "timed-out",
  "failed",
] as const;

export type OAuthFlowState = (typeof oauthFlowStates)[number];

const transitions: Readonly<Record<OAuthFlowState, ReadonlySet<OAuthFlowState>>> = {
  created: new Set(["listening", "cancelled", "failed"]),
  listening: new Set(["browser-opened", "callback-received", "cancelled", "timed-out", "failed"]),
  "browser-opened": new Set(["callback-received", "cancelled", "timed-out", "failed"]),
  "callback-received": new Set(["exchanging", "cancelled", "failed"]),
  exchanging: new Set(["completed", "cancelled", "failed"]),
  completed: new Set(),
  cancelled: new Set(),
  "timed-out": new Set(),
  failed: new Set(),
};

export class OAuthFlowTransitionError extends Error {
  public constructor(
    public readonly from: OAuthFlowState,
    public readonly to: OAuthFlowState,
  ) {
    super(`Invalid OAuth flow transition: ${from} -> ${to}`);
    this.name = "OAuthFlowTransitionError";
  }
}

export function canTransitionOAuthFlow(from: OAuthFlowState, to: OAuthFlowState): boolean {
  return transitions[from].has(to);
}

export function transitionOAuthFlow(from: OAuthFlowState, to: OAuthFlowState): OAuthFlowState {
  if (!canTransitionOAuthFlow(from, to)) throw new OAuthFlowTransitionError(from, to);
  return to;
}
