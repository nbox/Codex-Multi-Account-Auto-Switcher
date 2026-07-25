import { describe, expect, it } from "vitest";

import {
  launchOAuthFlowInBrowser,
  OAuthBrowserLaunchError,
  openOAuthAuthorizationUrl,
  validateOAuthAuthorizationUrl,
} from "./browser-launch.js";
import { OAuthFlowRegistry, type OAuthFlowId } from "./oauth-flow-registry.js";
import { createOAuthAuthorizationRequest } from "./pkce.js";

const flowId = "00000000-0000-4000-8000-000000000003" as OAuthFlowId;

function registryWithFlow(): {
  flow: ReturnType<OAuthFlowRegistry["create"]>;
  registry: OAuthFlowRegistry;
} {
  const registry = new OAuthFlowRegistry({ createFlowId: () => flowId });
  const flow = registry.create();
  registry.markListening(flow.flowId);
  return { flow, registry };
}

describe("OAuth system-browser launch contract", () => {
  it("accepts only the exact generated authorization URL", () => {
    const request = createOAuthAuthorizationRequest();
    expect(validateOAuthAuthorizationUrl(request.authorizationUrl)).toBe(true);
    expect(
      validateOAuthAuthorizationUrl(
        request.authorizationUrl.replace("auth.openai.com", "evil.test"),
      ),
    ).toBe(false);
    expect(validateOAuthAuthorizationUrl(`${request.authorizationUrl}&prompt=consent`)).toBe(false);
    expect(validateOAuthAuthorizationUrl(`${request.authorizationUrl}&state=another-state`)).toBe(
      false,
    );
    expect(
      validateOAuthAuthorizationUrl(request.authorizationUrl.replace("https://", "http://")),
    ).toBe(false);
  });

  it("opens through the injected system-browser port and never a shell command", async () => {
    const { flow, registry } = registryWithFlow();
    let openedUrl = "";
    const browser = {
      open(url: string): Promise<void> {
        openedUrl = url;
        return Promise.resolve();
      },
    };
    await expect(
      openOAuthAuthorizationUrl(browser, flow.authorizationUrl),
    ).resolves.toBeUndefined();
    expect(openedUrl).toBe(flow.authorizationUrl);
    await expect(launchOAuthFlowInBrowser(registry, flow, browser)).resolves.toEqual({
      type: "browser-opened",
      flowId: flow.flowId,
    });
    expect(registry.snapshot(flow.flowId).state).toBe("browser-opened");
  });

  it("returns manual continuation on launch failure without changing callback validation", async () => {
    const { flow, registry } = registryWithFlow();
    const browser = {
      open(): Promise<void> {
        return Promise.reject(new Error("no default browser"));
      },
    };
    await expect(launchOAuthFlowInBrowser(registry, flow, browser)).resolves.toEqual({
      type: "manual-required",
      flowId: flow.flowId,
    });
    expect(registry.snapshot(flow.flowId).state).toBe("listening");
    expect(
      registry.acceptCallback(
        flow.flowId,
        "http://localhost:1455/auth/callback?code=manual-code&state=wrong-state",
      ),
    ).toEqual({ type: "failure", code: "state-mismatch" });
    expect(
      registry.acceptCallback(
        flow.flowId,
        new URL(flow.authorizationUrl).searchParams.get("redirect_uri") +
          `?code=manual-code&state=${new URL(flow.authorizationUrl).searchParams.get("state")}`,
      ),
    ).toEqual({ type: "authorization-code", authorizationCode: "manual-code" });
  });

  it("maps injected browser errors to a safe typed error and does not expose the URL", async () => {
    const request = createOAuthAuthorizationRequest();
    const sensitiveUrl = request.authorizationUrl;
    const browser = {
      open(): Promise<void> {
        return Promise.reject(new Error(`failure for ${sensitiveUrl}`));
      },
    };
    let error: unknown;
    try {
      await openOAuthAuthorizationUrl(browser, sensitiveUrl);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(OAuthBrowserLaunchError);
    expect(String(error)).not.toContain(sensitiveUrl);
  });
});
