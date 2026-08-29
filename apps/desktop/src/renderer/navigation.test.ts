import { describe, expect, it } from "vitest";

import { readRouteFromHash, routeToHash } from "./navigation.js";

describe("renderer navigation", () => {
  it("resolves every supported hash route", () => {
    expect(readRouteFromHash("#/accounts")).toBe("dashboard");
    expect(readRouteFromHash("#/storage")).toBe("storage");
    expect(readRouteFromHash("#/versions")).toBe("versions");
    expect(readRouteFromHash("#routing")).toBe("integration");
    expect(readRouteFromHash("#/settings?section=updates")).toBe("settings");
  });

  it("falls back to the dashboard for unknown or empty routes", () => {
    expect(readRouteFromHash("#/unknown")).toBe("dashboard");
    expect(readRouteFromHash("")).toBe("dashboard");
  });

  it("creates canonical hash links", () => {
    expect(routeToHash("integration")).toBe("#/integration");
  });
});
