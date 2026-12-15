import http from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { OAuthProtocolError } from "./oauth-errors.js";
import {
  startOAuthCallbackServer,
  startOAuthCallbackRouterServer,
  type OAuthCallbackBinding,
  type OAuthCallbackServer,
} from "./node-callback-server.js";
import { OAuthFlowRegistry, type OAuthFlowId } from "./oauth-flow-registry.js";

const activeListeners: OAuthCallbackServer[] = [];

function testBinding(port = 0): OAuthCallbackBinding {
  return {
    listenHost: "127.0.0.1",
    path: "/auth/callback",
    port,
    redirectOrigin: `http://127.0.0.1:${port}`,
  };
}

async function listen(server: http.Server, port = 0): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Missing test address");
  return address.port;
}

afterEach(async () => {
  await Promise.all(activeListeners.splice(0).map(async (listener) => listener.close()));
});

describe("OAuth callback server", () => {
  it("binds only loopback, accepts one verified callback and is closed before completion", async () => {
    const expectedState = "fixture-state";
    const listener = await startOAuthCallbackServer(expectedState, testBinding());
    activeListeners.push(listener);

    const response = await fetch(
      `${listener.callbackUrl}?code=fixture-authorization-code&state=${expectedState}`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await response.text()).toContain(
      '<meta http-equiv="refresh" content="0;url=codex-switcher://open">',
    );
    expect(await listener.result).toEqual({
      type: "authorization-code",
      authorizationCode: "fixture-authorization-code",
    });
    await expect(fetch(listener.callbackUrl)).rejects.toThrow();
  });

  it("uses the development callback scheme when requested", async () => {
    const listener = await startOAuthCallbackServer("fixture-state", testBinding(), {
      protocolScheme: "codex-switcher-dev",
    });
    activeListeners.push(listener);
    const response = await fetch(
      `${listener.callbackUrl}?code=fixture-authorization-code&state=fixture-state`,
    );
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain("codex-switcher-dev://open");
    expect(body).not.toContain("codex-switcher://open");
    await expect(listener.result).resolves.toMatchObject({ type: "authorization-code" });
  });

  it("returns a typed failure, writes no secret to the response and closes on invalid state", async () => {
    const listener = await startOAuthCallbackServer("expected-state", testBinding());
    activeListeners.push(listener);
    const response = await fetch(
      `${listener.callbackUrl}?code=fixture-authorization-code&state=attacker-state`,
    );
    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("Authorization could not be completed");
    expect(body).toContain("codex-switcher://open");
    expect(body).not.toContain("fixture-authorization-code");
    expect(body).not.toContain("attacker-state");
    await expect(listener.result).resolves.toEqual({ type: "failure", code: "state-mismatch" });
    await expect(fetch(listener.callbackUrl)).rejects.toThrow();
  });

  it("reports port contention without killing or reusing the unrelated listener", async () => {
    let squatterRequestCount = 0;
    const squatter = http.createServer((_request, response) => {
      squatterRequestCount += 1;
      response.end("squatter-alive");
    });
    const occupiedPort = await listen(squatter);
    try {
      let error: unknown;
      try {
        await startOAuthCallbackServer("expected-state", testBinding(occupiedPort));
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(OAuthProtocolError);
      expect(error).toMatchObject({ code: "CALLBACK_PORT_IN_USE" });
      const response = await fetch(`http://127.0.0.1:${occupiedPort}/still-owned`);
      expect(await response.text()).toBe("squatter-alive");
      expect(squatterRequestCount).toBe(1);
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
    }
  });

  it("returns 404 for unrelated paths without terminating the pending listener", async () => {
    const expectedState = "fixture-state";
    const listener = await startOAuthCallbackServer(expectedState, testBinding());
    activeListeners.push(listener);
    const unrelated = await fetch(new URL("/favicon.ico", listener.callbackUrl));
    expect(unrelated.status).toBe(404);
    const callback = await fetch(
      `${listener.callbackUrl}?code=fixture-authorization-code&state=${expectedState}`,
    );
    expect(callback.status).toBe(200);
    await expect(listener.result).resolves.toMatchObject({ type: "authorization-code" });
  });

  it("resolves a pending result when explicitly closed", async () => {
    const listener = await startOAuthCallbackServer("fixture-state", testBinding());
    activeListeners.push(listener);
    await listener.close();
    await expect(listener.result).resolves.toEqual({ type: "failure", code: "listener-closed" });
    await listener.close();
  });

  it("closes and reports cancellation when its AbortSignal is aborted", async () => {
    const controller = new AbortController();
    const listener = await startOAuthCallbackServer("fixture-state", testBinding(), {
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    activeListeners.push(listener);
    controller.abort();
    await expect(listener.result).resolves.toEqual({
      type: "failure",
      code: "listener-cancelled",
    });
    await expect(fetch(listener.callbackUrl)).rejects.toThrow();
  });

  it("closes and reports a bounded timeout", async () => {
    const listener = await startOAuthCallbackServer("fixture-state", testBinding(), {
      timeoutMs: 10,
    });
    activeListeners.push(listener);
    await expect(listener.result).resolves.toEqual({ type: "failure", code: "timed-out" });
    await expect(fetch(listener.callbackUrl)).rejects.toThrow();
  });

  it("routes two concurrent flows through one owned listener without cross-completion", async () => {
    const firstFlowId = "00000000-0000-4000-8000-000000000011" as OAuthFlowId;
    const secondFlowId = "00000000-0000-4000-8000-000000000012" as OAuthFlowId;
    const ids = [firstFlowId, secondFlowId];
    const registry = new OAuthFlowRegistry({ createFlowId: () => ids.shift() ?? firstFlowId });
    const first = registry.create();
    const second = registry.create();
    registry.markListening(first.flowId);
    registry.markListening(second.flowId);
    const listener = await startOAuthCallbackRouterServer(
      (requestTarget) => {
        const routed = registry.routeCallback(requestTarget);
        return { callback: routed.callback, terminal: false };
      },
      testBinding(),
      { timeoutMs: 10_000 },
    );
    activeListeners.push(listener);

    const wrong = await fetch(`${listener.callbackUrl}?code=wrong&state=unowned-state`);
    expect(wrong.status).toBe(400);
    expect(registry.snapshot(first.flowId).state).toBe("listening");
    expect(registry.snapshot(second.flowId).state).toBe("listening");

    const secondResponse = await fetch(
      `${listener.callbackUrl}?code=second-code&state=${new URL(second.authorizationUrl).searchParams.get("state")}`,
    );
    const firstResponse = await fetch(
      `${listener.callbackUrl}?code=first-code&state=${new URL(first.authorizationUrl).searchParams.get("state")}`,
    );
    expect(secondResponse.status).toBe(200);
    expect(firstResponse.status).toBe(200);
    expect(registry.snapshot(first.flowId).state).toBe("callback-received");
    expect(registry.snapshot(second.flowId).state).toBe("callback-received");
    await listener.close();
    await expect(listener.result).resolves.toEqual({ type: "failure", code: "listener-closed" });
  });

  it("rejects a wildcard binding before a socket is created", async () => {
    await expect(
      startOAuthCallbackServer("fixture-state", {
        listenHost: "0.0.0.0",
        path: "/auth/callback",
        port: 0,
        redirectOrigin: "http://127.0.0.1:0",
      }),
    ).rejects.toThrowError(TypeError);
  });

  it("rejects an already-aborted signal before binding", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      startOAuthCallbackServer("fixture-state", testBinding(), { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "CALLBACK_CANCELLED" });
  });
});
