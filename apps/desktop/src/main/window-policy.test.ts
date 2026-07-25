import { describe, expect, it } from "vitest";

import { isTrustedExternalUrl, shouldHideWindowOnClose } from "./window-policy.js";

describe("isTrustedExternalUrl", () => {
  const rules = [{ origin: "https://example.com", path: "/help" }] as const;

  it("accepts only an explicitly allowlisted HTTPS origin and exact path", () => {
    expect(isTrustedExternalUrl("https://example.com/help?topic=install#macos", rules)).toBe(true);
    expect(isTrustedExternalUrl("https://example.com/helpful", rules)).toBe(false);
    expect(isTrustedExternalUrl("https://docs.example.com/help", rules)).toBe(false);
    expect(isTrustedExternalUrl("http://example.com/help", rules)).toBe(false);
    expect(isTrustedExternalUrl("https://example.com@evil.test/help", rules)).toBe(false);
    expect(isTrustedExternalUrl("javascript:alert(1)", rules)).toBe(false);
    expect(isTrustedExternalUrl("not a url", rules)).toBe(false);
  });

  it("defaults to denying every external URL", () => {
    expect(isTrustedExternalUrl("https://example.com/help", [])).toBe(false);
  });
});

describe("shouldHideWindowOnClose", () => {
  it("hides only when close-to-tray is enabled and quit was not requested", () => {
    expect(shouldHideWindowOnClose({ closeToTray: true, quitRequested: false })).toBe(true);
    expect(shouldHideWindowOnClose({ closeToTray: false, quitRequested: false })).toBe(false);
    expect(shouldHideWindowOnClose({ closeToTray: true, quitRequested: true })).toBe(false);
  });
});
