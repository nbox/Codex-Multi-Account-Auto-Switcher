import { describe, expect, it } from "vitest";

import { createOAuthAuthorizationRequest } from "@codex-switcher/auth";

import { createElectronOAuthBrowser } from "./electron-oauth-browser.js";

describe("Electron OAuth browser adapter", () => {
  it("delegates to Electron's external URL API", async () => {
    const request = createOAuthAuthorizationRequest();
    let openedUrl = "";
    const browser = createElectronOAuthBrowser({
      openExternal(url) {
        openedUrl = url;
        return Promise.resolve();
      },
    });
    await browser.open(request.authorizationUrl);
    expect(openedUrl).toBe(request.authorizationUrl);
  });
});
