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

  it("forwards explicit language, compatibility, and notification choices", async () => {
    const onCompatibilityModeChange = vi.fn();
    const onLanguagePreferenceChange = vi.fn();
    const onQuietModeChange = vi.fn();
    const onDiagnosticsVisibilityChange = vi.fn();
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
        onLanguagePreferenceChange={onLanguagePreferenceChange}
        onQuietModeChange={onQuietModeChange}
        quietMode={false}
        status={null}
      />,
    );

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "de");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Protocol compatibility mode" }),
      "compatibility",
    );
    await user.click(screen.getByRole("checkbox", { name: "Enabled" }));
    await user.click(screen.getByRole("checkbox", { name: "Disabled" }));

    expect(onLanguagePreferenceChange).toHaveBeenCalledWith("de");
    expect(onCompatibilityModeChange).toHaveBeenCalledWith("compatibility");
    expect(onQuietModeChange).toHaveBeenCalledWith(true);
    expect(onDiagnosticsVisibilityChange).toHaveBeenCalledWith(true);
  });
});
