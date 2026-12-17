// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { localeMetadata } from "@codex-switcher/localization";
import type { RendererApi, SystemPreferencesResponse } from "@codex-switcher/shared-ipc";
import { SettingsScreen } from "./settings-screen.js";

function preferences(enabled: boolean, restartRequired = false): SystemPreferencesResponse {
  return {
    apiVersion: 1,
    launchAtLogin: { supported: false, enabled: false },
    compatibility: {
      activeMode: "standard",
      selectedMode: "standard",
      restartRequired: false,
      activeFeatures: { quotaProbes: true, webSocketResponses: false },
    },
    detailedLogging: { enabled: false, expiresAt: null },
    quotaPoolOverlay: { enabled, restartRequired },
    locale: {
      preference: "system",
      resolved: "en",
      formatLocale: "en",
      supported: localeMetadata.map((item) => ({ ...item })),
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function apiFixture(initialEnabled: boolean) {
  const pending = deferred<SystemPreferencesResponse>();
  const api = {
    getAppStatus: vi.fn<RendererApi["getAppStatus"]>().mockResolvedValue({
      apiVersion: 1,
      appVersion: "0.1.0",
      platform: "darwin",
      closeToTray: true,
      router: { state: "running", host: "127.0.0.1", port: 1456, errorCode: null },
    }),
    getNotificationPreferences: vi
      .fn<RendererApi["getNotificationPreferences"]>()
      .mockResolvedValue({ apiVersion: 1, quietMode: false }),
    getSystemPreferences: vi
      .fn<RendererApi["getSystemPreferences"]>()
      .mockResolvedValue(preferences(initialEnabled)),
    getManualUpgradeStatus: vi.fn<RendererApi["getManualUpgradeStatus"]>().mockResolvedValue({
      apiVersion: 1,
      supported: false,
      currentVersion: "0.1.0",
      latestVersion: null,
      updateAvailable: false,
      downloadUrl: null,
      skippedVersion: null,
      updatesDisabled: false,
      checkedAt: null,
    }),
    checkManualUpgrade: vi.fn<RendererApi["checkManualUpgrade"]>(),
    openManualUpgradePage: vi.fn<RendererApi["openManualUpgradePage"]>(),
    setManualUpgradePreferences: vi.fn<RendererApi["setManualUpgradePreferences"]>(),
    openManualUpgradeDownload: vi.fn<RendererApi["openManualUpgradeDownload"]>(),
    getUsageHistoryStatus: vi.fn<RendererApi["getUsageHistoryStatus"]>().mockResolvedValue({
      apiVersion: 1,
      storage: {
        budgetBytes: 100 * 1024 * 1024,
        usedBytes: 0,
        eventCount: 0,
        requestCount: 0,
        tokenRecordCount: 0,
        oldestRetainedAt: null,
      },
    }),
    setQuotaPoolOverlay: vi
      .fn<RendererApi["setQuotaPoolOverlay"]>()
      .mockReturnValue(pending.promise),
  };
  vi.stubGlobal("codexSwitcher", api);
  return { api, pending };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SettingsScreen quota-pool overlay preference", () => {
  it("renders version and functional controls while usage statistics are still loading", async () => {
    const { api } = apiFixture(false);
    const statistics = deferred<Awaited<ReturnType<RendererApi["getUsageHistoryStatus"]>>>();
    api.getUsageHistoryStatus.mockReturnValue(statistics.promise);
    render(<SettingsScreen />);

    expect(screen.getByRole("heading", { name: "Local settings" })).toBeTruthy();
    await act(() => Promise.resolve());
    expect(screen.getByText("Switcher version 0.1.0")).toBeTruthy();
    const overlay = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Show pool limits inside ChatGPT",
    });
    const storage = screen.getByRole<HTMLSelectElement>("combobox", { name: "Storage limit" });
    expect(overlay.disabled).toBe(false);
    expect(storage.disabled).toBe(true);
    expect(storage.value).toBe("");
    await act(() => {
      statistics.resolve({
        apiVersion: 1,
        storage: {
          budgetBytes: 500 * 1024 * 1024,
          usedBytes: 459 * 1024 * 1024,
          oldestRetainedAt: null,
          requestCount: 1,
          eventCount: 1,
          tokenRecordCount: 0,
        },
      });
      return statistics.promise.then(() => undefined);
    });
    expect(storage.disabled).toBe(false);
    expect(storage.value).toBe(String(500 * 1024 * 1024));
  });

  it("keeps the release page available after a failed check and reports a successful retry", async () => {
    const { api } = apiFixture(true);
    const upgrade = {
      apiVersion: 1,
      supported: true,
      currentVersion: "0.1.0",
      latestVersion: null,
      updateAvailable: false,
      downloadUrl: null,
      skippedVersion: null,
      updatesDisabled: false,
      checkedAt: null,
    } as const;
    api.getManualUpgradeStatus.mockResolvedValue(upgrade);
    api.checkManualUpgrade.mockRejectedValueOnce(new Error("synthetic 403")).mockResolvedValueOnce({
      ...upgrade,
      latestVersion: "0.1.0",
      checkedAt: "2026-12-11T19:00:00.000Z",
    });
    api.openManualUpgradePage.mockResolvedValue({ apiVersion: 1, opened: true });
    render(<SettingsScreen />);
    await act(() => Promise.resolve());

    const user = userEvent.setup();
    const check = screen.getByRole("button", { name: "Check" });
    await user.click(check);
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("Open the release page"),
    );
    await user.click(screen.getByRole("button", { name: "Release page" }));
    expect(api.openManualUpgradePage).toHaveBeenCalledOnce();
    await user.click(check);
    expect(await screen.findByText("No newer version is available.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it.each([false, true])(
    "loads enabled=%s and persists the opposite choice without optimistic success",
    async (initialEnabled) => {
      const { api, pending } = apiFixture(initialEnabled);
      render(<SettingsScreen />);
      const checkbox = await screen.findByRole<HTMLInputElement>("checkbox", {
        name: "Show pool limits inside ChatGPT",
      });
      expect(checkbox.checked).toBe(initialEnabled);

      await userEvent.setup().click(checkbox);
      expect(api.setQuotaPoolOverlay).toHaveBeenCalledOnce();
      expect(api.setQuotaPoolOverlay).toHaveBeenCalledWith(!initialEnabled);
      expect(checkbox.disabled).toBe(true);
      expect(checkbox.checked).toBe(initialEnabled);
      expect(checkbox.closest("label")?.textContent).toContain("Saving change…");
      await act(async () => {
        pending.resolve(preferences(!initialEnabled, true));
        await pending.promise;
      });

      await waitFor(() => expect(checkbox.disabled).toBe(false));
      expect(checkbox.checked).toBe(!initialEnabled);
      expect(screen.getByRole("status").textContent).toContain("Restart ChatGPT through Switcher");
      expect(api.getSystemPreferences).toHaveBeenCalledOnce();
    },
  );

  it("keeps the saved preference and shows a localized error when saving fails", async () => {
    const { api, pending } = apiFixture(true);
    render(<SettingsScreen />);
    const checkbox = await screen.findByRole<HTMLInputElement>("checkbox", {
      name: "Show pool limits inside ChatGPT",
    });
    await userEvent.setup().click(checkbox);
    await act(async () => {
      pending.reject(new Error("synthetic persistence failure"));
      await pending.promise.catch(() => undefined);
    });

    await waitFor(() => expect(checkbox.disabled).toBe(false));
    expect(api.setQuotaPoolOverlay).toHaveBeenCalledWith(false);
    expect(checkbox.checked).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe(
      "The ChatGPT pool-limit display preference could not be updated.",
    );
    expect(screen.queryByText(/synthetic persistence failure/u)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
