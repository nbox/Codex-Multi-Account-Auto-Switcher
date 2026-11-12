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
      checkedAt: null,
    }),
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
