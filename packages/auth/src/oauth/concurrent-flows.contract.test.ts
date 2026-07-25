import { describe, expect, it } from "vitest";

import {
  OAuthFlowRegistry,
  type OAuthFlowId,
  type OAuthFlowRegistryError,
} from "./oauth-flow-registry.js";
import type { OAuthAuthorizationRequest } from "./pkce.js";

const firstFlowId = "00000000-0000-4000-8000-000000000001" as OAuthFlowId;
const secondFlowId = "00000000-0000-4000-8000-000000000002" as OAuthFlowId;

function flowRequest(label: string): OAuthAuthorizationRequest {
  return {
    authorizationUrl: `https://auth.example.test/authorize?state=state-${label}`,
    codeChallenge: `challenge-${label}`,
    codeVerifier: `verifier-${label}`,
    redirectUri: "http://localhost:1455/auth/callback",
    state: `state-${label}`,
  };
}

function deterministicRegistry(): OAuthFlowRegistry {
  const flowIds = [firstFlowId, secondFlowId];
  const labels = ["first", "second"];
  return new OAuthFlowRegistry({
    createAuthorizationRequest: () => {
      const label = labels.shift();
      if (label === undefined) throw new Error("Test request factory exhausted");
      return flowRequest(label);
    },
    createFlowId: () => {
      const flowId = flowIds.shift();
      if (flowId === undefined) throw new Error("Test flow ID factory exhausted");
      return flowId;
    },
  });
}

describe("concurrent OAuth flow isolation", () => {
  it("keeps IDs, state, verifier and callback completion independent", () => {
    const registry = deterministicRegistry();
    const first = registry.create();
    const second = registry.create();
    expect(first.flowId).not.toBe(second.flowId);
    expect(new URL(first.authorizationUrl).searchParams.get("state")).toBe("state-first");
    expect(new URL(second.authorizationUrl).searchParams.get("state")).toBe("state-second");
    registry.markListening(first.flowId);
    registry.markListening(second.flowId);

    const secondCallback = registry.routeCallback(
      "http://localhost:1455/auth/callback?code=code-second&state=state-second",
    );
    expect(secondCallback).toEqual({
      type: "matched",
      flowId: second.flowId,
      callback: { type: "authorization-code", authorizationCode: "code-second" },
    });
    expect(registry.snapshot(first.flowId).state).toBe("listening");
    expect(registry.snapshot(second.flowId).state).toBe("callback-received");

    const firstCallback = registry.routeCallback(
      "http://localhost:1455/auth/callback?code=code-first&state=state-first",
    );
    expect(firstCallback).toMatchObject({ type: "matched", flowId: first.flowId });
    expect(registry.takeExchangeInput(first.flowId)).toEqual({
      authorizationCode: "code-first",
      codeVerifier: "verifier-first",
      redirectUri: "http://localhost:1455/auth/callback",
    });
    expect(registry.takeExchangeInput(second.flowId)).toEqual({
      authorizationCode: "code-second",
      codeVerifier: "verifier-second",
      redirectUri: "http://localhost:1455/auth/callback",
    });
    expect(registry.complete(second.flowId).state).toBe("completed");
    expect(registry.snapshot(first.flowId).state).toBe("exchanging");
    expect(registry.complete(first.flowId).state).toBe("completed");
  });

  it("cannot complete one flow with another flow's callback", () => {
    const registry = deterministicRegistry();
    const first = registry.create();
    const second = registry.create();
    registry.markListening(first.flowId);
    registry.markListening(second.flowId);

    expect(
      registry.acceptCallback(
        first.flowId,
        "http://localhost:1455/auth/callback?code=code-second&state=state-second",
      ),
    ).toEqual({ type: "failure", code: "state-mismatch" });
    expect(registry.snapshot(first.flowId).state).toBe("listening");
    expect(registry.snapshot(second.flowId).state).toBe("listening");
    expect(() => registry.takeExchangeInput(first.flowId)).toThrowError(
      expect.objectContaining<Partial<OAuthFlowRegistryError>>({
        code: "FLOW_NOT_READY_FOR_EXCHANGE",
      }),
    );
  });

  it("cancels one flow without changing another and rejects terminal reuse", () => {
    const registry = deterministicRegistry();
    const first = registry.create();
    const second = registry.create();
    registry.markListening(first.flowId);
    registry.markListening(second.flowId);
    expect(registry.cancel(first.flowId).state).toBe("cancelled");
    expect(registry.snapshot(second.flowId).state).toBe("listening");

    expect(
      registry.acceptCallback(
        first.flowId,
        "http://localhost:1455/auth/callback?code=late&state=state-first",
      ),
    ).toEqual({ type: "failure", code: "state-mismatch" });
    expect(
      registry.acceptCallback(
        second.flowId,
        "http://localhost:1455/auth/callback?code=second&state=state-second",
      ),
    ).toMatchObject({ type: "authorization-code", authorizationCode: "second" });
  });

  it("fails only the matched provider-error flow", () => {
    const registry = deterministicRegistry();
    const first = registry.create();
    const second = registry.create();
    registry.markListening(first.flowId);
    registry.markListening(second.flowId);
    const routed = registry.routeCallback(
      "http://localhost:1455/auth/callback?error=access_denied&state=state-first",
    );
    expect(routed).toEqual({
      type: "matched",
      flowId: first.flowId,
      callback: { type: "failure", code: "provider-error", providerError: "access_denied" },
    });
    expect(registry.snapshot(first.flowId).state).toBe("failed");
    expect(registry.snapshot(second.flowId).state).toBe("listening");
  });

  it("bounds active flows and leaves existing flows unchanged on overflow", () => {
    const registry = new OAuthFlowRegistry({ maxActiveFlows: 1, maxRetainedFlows: 1 });
    const first = registry.create();
    expect(() => registry.create()).toThrowError(
      expect.objectContaining<Partial<OAuthFlowRegistryError>>({ code: "FLOW_CAPACITY_REACHED" }),
    );
    expect(registry.snapshot(first.flowId).state).toBe("created");
  });

  it("disposal cancels and wipes all owned flows deterministically", () => {
    const registry = deterministicRegistry();
    registry.create();
    registry.create();
    registry.dispose();
    registry.dispose();
    expect(() => registry.list()).toThrowError(
      expect.objectContaining<Partial<OAuthFlowRegistryError>>({ code: "FLOW_DISPOSED" }),
    );
  });
});
