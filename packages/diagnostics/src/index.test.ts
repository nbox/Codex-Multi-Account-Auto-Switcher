import { describe, expect, it } from "vitest";

import { createDiagnosticPreview, redactText, sanitizeLogValue } from "./index.js";

const SECRET = "router-secret-diagnostics-test";

describe("shared diagnostics boundary", () => {
  it("redacts local router and provider bearer values in text and nested objects", () => {
    const output = JSON.stringify(
      sanitizeLogValue({
        CODEX_SWITCHER_ROUTER_TOKEN: SECRET,
        provider: {
          experimental_bearer_token: SECRET,
          "x-codex-switcher-client-token": SECRET,
          tokenVersion: 2,
        },
      }),
    );
    expect(output).not.toContain(SECRET);
    expect(output).toContain('"tokenVersion":2');
    expect(redactText(`router_token=${SECRET}`)).not.toContain(SECRET);
    expect(redactText(`x-codex-switcher-client-token: ${SECRET}`)).not.toContain(SECRET);
  });

  it("creates a bounded allowlisted preview and masks the home directory", () => {
    const preview = createDiagnosticPreview({
      generatedAt: "2026-07-22T00:00:00.000Z",
      applicationVersion: "0.1.0",
      homeDirectory: "/Users/private",
      system: { platform: "darwin", architecture: "arm64" },
      router: { state: "not-checked" },
      storage: { databaseState: "not-inspected", vaultState: "not-inspected" },
      recentErrors: [
        {
          occurredAt: "2026-07-22T00:00:00.000Z",
          code: "TEST",
          message: `Bearer ${SECRET} at /Users/private/state.json`,
        },
      ],
    });
    expect(preview.json).toContain("<home>/state.json");
    expect(preview.json).not.toContain(SECRET);
    expect(preview.byteLength).toBe(new TextEncoder().encode(preview.json).byteLength);
  });
});
