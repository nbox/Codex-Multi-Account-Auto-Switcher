import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { UpdateAvailableDialog } from "./update-available-dialog.js";

describe("UpdateAvailableDialog", () => {
  it("renders both opt-in choices unchecked and a direct download action", () => {
    const markup = renderToStaticMarkup(
      <UpdateAvailableDialog
        onClose={vi.fn()}
        onDownload={vi.fn().mockResolvedValue(undefined)}
        onPreferences={vi.fn().mockResolvedValue(undefined)}
        status={{
          apiVersion: 1,
          supported: true,
          currentVersion: "0.1.15",
          latestVersion: "0.1.16",
          updateAvailable: true,
          downloadUrl:
            "https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/download/v0.1.16/codex-switcher.dmg",
          homebrewUpgradeCommand: "brew upgrade --cask nbox/tap/codex-multi-account-auto-switcher",
          skippedVersion: null,
          updatesDisabled: false,
          checkedAt: "2026-12-17T00:00:00.000Z",
        }}
      />,
    );

    expect(markup).toContain("Skip this version");
    expect(markup).toContain("Do not show future updates");
    expect(markup).toContain("Download");
    expect(markup).toContain("brew upgrade --cask nbox/tap/codex-multi-account-auto-switcher");
    expect(markup).toContain("Copy command");
    expect(markup).toMatch(/type="checkbox"/gu);
    expect(markup).not.toContain('checked=""');
  });
});
