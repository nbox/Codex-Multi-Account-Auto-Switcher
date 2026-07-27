import { describe, expect, it } from "vitest";

import { resolveDiagnosticsVisibility } from "./diagnostics-visibility.js";

describe("resolveDiagnosticsVisibility", () => {
  it("keeps diagnostics visible in development regardless of preference", () => {
    expect(resolveDiagnosticsVisibility(true, "false")).toBe(true);
  });

  it("defaults to hidden in production and accepts only an explicit opt-in", () => {
    expect(resolveDiagnosticsVisibility(false, null)).toBe(false);
    expect(resolveDiagnosticsVisibility(false, "false")).toBe(false);
    expect(resolveDiagnosticsVisibility(false, "true")).toBe(true);
  });
});
