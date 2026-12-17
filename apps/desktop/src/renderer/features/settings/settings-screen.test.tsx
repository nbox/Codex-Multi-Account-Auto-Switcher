import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { SettingsPanel } from "./settings-screen.js";

describe("SettingsPanel", () => {
  it("renders safe local policy defaults", () => {
    const markup = renderToStaticMarkup(
      <SettingsPanel
        status={{
          apiVersion: 1,
          appVersion: "0.1.0",
          platform: "darwin",
          router: { state: "running", host: "127.0.0.1", port: 1456, errorCode: null },
          closeToTray: true,
        }}
        launchAtLogin={{ supported: true, enabled: false }}
        compatibility={{
          activeMode: "standard",
          selectedMode: "compatibility",
          restartRequired: true,
          activeFeatures: { quotaProbes: true, webSocketResponses: false },
        }}
        manualUpgrade={{
          apiVersion: 1,
          supported: true,
          currentVersion: "0.1.0",
          latestVersion: "0.2.0",
          updateAvailable: true,
          downloadUrl: "https://example.test/installer.dmg",
          skippedVersion: null,
          updatesDisabled: false,
          checkedAt: "2026-07-23T10:00:00.000Z",
        }}
        diagnosticsVisibilityForced={false}
        diagnosticsVisible={false}
      />,
    );
    expect(markup).toContain("Port 1456");
    expect(markup).toContain("Enabled");
    expect(markup).toContain("Switcher version 0.1.0");
    expect(markup).toContain("Launch at login");
    expect(markup).toContain("Protocol compatibility");
    expect(markup).toContain("Diagnostics section");
    expect(markup).toContain("Restart required");
    expect(markup).toContain("HTTP + background quota checks");
    expect(markup).toContain("Version 0.2.0 is available");
    expect(markup).not.toContain("accessToken");
    expect(markup).not.toContain("Bearer");
  });
});
