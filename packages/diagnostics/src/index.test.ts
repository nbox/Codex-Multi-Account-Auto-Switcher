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
          details: {
            error: Object.assign(new Error(`access_token=${SECRET}`), {
              stack: `failure at /Users/private/source.ts with Bearer ${SECRET}`,
              cause: new Error("nested failure at /Users/private/child.ts"),
              responseDiagnostic: {
                responseBody: { error: "invalid_grant", access_token: SECRET },
              },
            }),
          },
        },
      ],
    });
    expect(preview.json).toContain("<home>/state.json");
    expect(preview.json).toContain("<home>/source.ts");
    expect(preview.json).toContain("nested failure at <home>/child.ts");
    expect(preview.json).toContain("invalid_grant");
    expect(preview.json).not.toContain(SECRET);
    expect(preview.byteLength).toBe(new TextEncoder().encode(preview.json).byteLength);
  });

  it("keeps hostile aggregate labels within the IPC preview limit", () => {
    const long = "x".repeat(4_096);
    const preview = createDiagnosticPreview({
      generatedAt: "2026-07-22T00:00:00.000Z",
      applicationVersion: long,
      system: { platform: long, architecture: long, release: long },
      router: { state: long },
      storage: { databaseState: long, vaultState: long },
      recentErrors: Array.from({ length: 100 }, () => ({
        occurredAt: long,
        code: long,
        message: long,
      })),
      requests: {
        completedCount: 0,
        failedCount: 100,
        incompleteCount: 0,
        aggregates: Array.from({ length: 100 }, () => ({
          outcome: long,
          count: 1,
          transport: long,
          requestKind: long,
          failurePhase: long,
          failureCode: long,
          upstream: Array.from({ length: 100 }, () => ({ errorCode: long, count: 1 })),
          protocolEvents: Array.from({ length: 100 }, () => ({ type: long, count: 1 })),
        })),
      },
    });

    expect(preview.byteLength).toBeLessThanOrEqual(256 * 1024);
  });
});
