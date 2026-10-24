import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("application-owned quota focus wiring without launching Electron", () => {
  it("binds native window focus to the runtime independently of renderer routes", async () => {
    const source = await readFile(
      new URL("../apps/desktop/src/main/index.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain('window.on("focus", onFocus)');
    expect(source).toContain("const runtime = accountRuntimeForLaunch.current");
    expect(source).toContain("if (quitRequested || runtime === undefined) return");
    expect(source).toContain("runtime.refreshQuotasOnFocus().catch");
  });

  it("uses guarded focus work rather than renderer-owned forced probes", async () => {
    const source = await readFile(
      new URL("../apps/desktop/src/main/accounts/account-runtime.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain("refreshQuotasOnFocus: async () => {");
    expect(source).toContain("await quotaRefresh.refreshOnFocus()");
    expect(source).toContain("enabled: features.quotaProbes");
    const renderer = await readFile(
      new URL(
        "../apps/desktop/src/renderer/features/overview/overview-screen.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    expect(renderer).not.toContain('"window-focus"');
  });
});
