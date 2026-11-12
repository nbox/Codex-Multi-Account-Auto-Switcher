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
          activeFeatures: { quotaProbes: true, webSocketResponses: false },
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

  it("enables the pool-limit display by default and forwards an explicit disable choice", async () => {
    const onQuotaPoolOverlayChange = vi.fn();
    render(<SettingsPanel status={null} onQuotaPoolOverlayChange={onQuotaPoolOverlayChange} />);
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Show pool limits inside ChatGPT",
    });

    expect(checkbox.checked).toBe(true);
    expect(screen.getByText(/without separate authentication/u)).toBeTruthy();
    expect(screen.getByText(/Other local processes may access/u)).toBeTruthy();
    expect(screen.getByText(/Routing and dictation are independent/u)).toBeTruthy();
    expect(screen.getByText(/removes the badge immediately/u)).toBeTruthy();
    await userEvent.setup().click(checkbox);

    expect(onQuotaPoolOverlayChange).toHaveBeenCalledOnce();
    expect(onQuotaPoolOverlayChange).toHaveBeenCalledWith(false);
  });

  it("disables the pool-limit checkbox when its persistence callback is unavailable", () => {
    render(<SettingsPanel status={null} />);

    expect(
      screen.getByRole<HTMLInputElement>("checkbox", { name: "Show pool limits inside ChatGPT" })
        .disabled,
    ).toBe(true);
  });

  it.each(["quota-pool-overlay", "quiet-mode"] as const)(
    "prevents further changes during %s persistence",
    (pendingAction) => {
      render(
        <SettingsPanel
          status={null}
          quotaPoolOverlay={{ enabled: false, restartRequired: false }}
          pendingAction={pendingAction}
          onQuotaPoolOverlayChange={vi.fn()}
        />,
      );
      const checkbox = screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Show pool limits inside ChatGPT",
      });

      expect(checkbox.disabled).toBe(true);
      if (pendingAction === "quota-pool-overlay") {
        expect(checkbox.closest("label")?.getAttribute("aria-busy")).toBe("true");
        expect(checkbox.closest("label")?.querySelector(".activity-indicator")).not.toBeNull();
        expect(checkbox.closest("label")?.textContent).toContain("Saving change…");
      }
    },
  );

  it("explains that pending listener changes require ChatGPT rather than Switcher restart", () => {
    render(
      <SettingsPanel
        status={null}
        quotaPoolOverlay={{ enabled: false, restartRequired: true }}
        onQuotaPoolOverlayChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("status").textContent).toBe(
      "Restart ChatGPT through Switcher to apply the DevTools listener change. Restarting Switcher alone is not enough.",
    );
  });
});
