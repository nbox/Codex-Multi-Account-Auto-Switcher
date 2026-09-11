// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsPanel } from "./settings-screen.js";

describe("SettingsPanel interactions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("forwards explicit language, compatibility, usage-history, and notification choices", async () => {
    const onCompatibilityModeChange = vi.fn();
    const onLanguagePreferenceChange = vi.fn();
    const onQuietModeChange = vi.fn();
    const onDiagnosticsVisibilityChange = vi.fn();
    const onUsageHistoryBudgetChange = vi.fn();
    const onDetailedLoggingChange = vi.fn();
    render(
      <SettingsPanel
        compatibility={{
          activeFeatures: { quotaProbes: true, webSocketResponses: true },
          activeMode: "standard",
          restartRequired: false,
          selectedMode: "standard",
        }}
        onCompatibilityModeChange={onCompatibilityModeChange}
        onDiagnosticsVisibilityChange={onDiagnosticsVisibilityChange}
        onDetailedLoggingChange={onDetailedLoggingChange}
        onLanguagePreferenceChange={onLanguagePreferenceChange}
        onQuietModeChange={onQuietModeChange}
        onUsageHistoryBudgetChange={onUsageHistoryBudgetChange}
        quietMode={false}
        status={null}
        usageHistory={{
          budgetBytes: 100 * 1024 * 1024,
          eventCount: 10,
          oldestRetainedAt: "2026-07-20T00:00:00.000Z",
          requestCount: 3,
          tokenRecordCount: 2,
          usedBytes: 1024 * 1024,
        }}
      />,
    );

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "de");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Protocol compatibility mode" }),
      "compatibility",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Storage limit" }),
      String(250 * 1024 * 1024),
    );
    await user.click(screen.getByRole("checkbox", { name: "Enabled" }));
    await user.click(screen.getByRole("checkbox", { name: "Disabled" }));
    await user.click(screen.getByRole("checkbox", { name: "Detailed logging" }));

    expect(onLanguagePreferenceChange).toHaveBeenCalledWith("de");
    expect(onCompatibilityModeChange).toHaveBeenCalledWith("compatibility");
    expect(onUsageHistoryBudgetChange).toHaveBeenCalledWith(250 * 1024 * 1024);
    expect(onQuietModeChange).toHaveBeenCalledWith(true);
    expect(onDiagnosticsVisibilityChange).toHaveBeenCalledWith(true);
    expect(onDetailedLoggingChange).toHaveBeenCalledWith(true);
  });
});
