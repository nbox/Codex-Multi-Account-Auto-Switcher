import { describe, expect, it } from "vitest";

import { isTrustedDeepLink } from "./deep-link.js";

describe("Codex Switcher deep links", () => {
  it("accepts only the app-open command", () => {
    expect(isTrustedDeepLink("codex-switcher://open")).toBe(true);
    expect(isTrustedDeepLink("codex-switcher://open/")).toBe(true);
    expect(isTrustedDeepLink("codex-switcher-dev://open", "codex-switcher-dev")).toBe(true);
    expect(isTrustedDeepLink("codex-switcher-dev://open")).toBe(false);
  });

  it("rejects links that could carry or redirect data", () => {
    expect(isTrustedDeepLink("codex-switcher://open?code=secret")).toBe(false);
    expect(isTrustedDeepLink("codex-switcher://open#token")).toBe(false);
    expect(isTrustedDeepLink("codex-switcher://other")).toBe(false);
    expect(isTrustedDeepLink("https://open")).toBe(false);
    expect(isTrustedDeepLink("codex-switcher://open@evil.example")).toBe(false);
    expect(isTrustedDeepLink("codex-switcher-dev://open?code=secret", "codex-switcher-dev")).toBe(
      false,
    );
  });
});
