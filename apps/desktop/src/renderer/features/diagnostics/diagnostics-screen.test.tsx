import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { DiagnosticsPanel } from "./diagnostics-screen.js";

describe("DiagnosticsPanel", () => {
  it("renders local health and remediation links without secrets", () => {
    const markup = renderToStaticMarkup(
      <DiagnosticsPanel
        appStatus={{
          apiVersion: 1,
          appVersion: "0.1.0",
          platform: "darwin",
          router: { state: "running", host: "127.0.0.1", port: 1456, errorCode: null },
          closeToTray: false,
        }}
        error={null}
        compatibility={{
          activeMode: "compatibility",
          selectedMode: "standard",
          restartRequired: true,
          activeFeatures: { quotaProbes: false, webSocketResponses: false },
        }}
        integrationStatus={{
          apiVersion: 1,
          code: "connected-and-healthy",
          managed: true,
          configExists: true,
          bound: true,
          router: "healthy",
          cli: "found",
          restartRequired: false,
        }}
      />,
    );
    expect(markup).toContain("Healthy");
    expect(markup).toContain("Secret-redacted");
    expect(markup).toContain("Open integration");
    expect(markup).toContain("Protocol mode");
    expect(markup).toContain("Compatibility");
    expect(markup).toContain("Restart required for Standard mode.");
    expect(markup).not.toContain("bearer");
    expect(markup).not.toContain("accessToken");
  });

  it("exposes an explicit local export action and saved confirmation", () => {
    const markup = renderToStaticMarkup(
      <DiagnosticsPanel
        appStatus={null}
        error={null}
        exportResult="saved"
        integrationStatus={null}
        onExport={() => undefined}
      />,
    );
    expect(markup).toContain("Save diagnostic bundle");
    expect(markup).toContain("saved locally");
  });
});
