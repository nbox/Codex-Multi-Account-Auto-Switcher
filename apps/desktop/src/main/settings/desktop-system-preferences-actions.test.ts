import { describe, expect, it, vi } from "vitest";

import { DesktopSystemPreferencesActions } from "./desktop-system-preferences-actions.js";

describe("DesktopSystemPreferencesActions", () => {
  it("updates and verifies packaged macOS login-item state", () => {
    let enabled = false;
    const set = vi.fn((settings: { readonly openAtLogin: boolean }) => {
      enabled = settings.openAtLogin;
    });
    const actions = new DesktopSystemPreferencesActions({
      isPackaged: true,
      platform: "darwin",
      get: () => ({ openAtLogin: enabled }),
      set,
    });

    expect(actions.get().launchAtLogin).toEqual({ supported: true, enabled: false });
    expect(actions.setLaunchAtLogin(true).launchAtLogin).toEqual({
      supported: true,
      enabled: true,
    });
    expect(set).toHaveBeenCalledWith({ openAtLogin: true });
  });

  it("does not register an unpackaged development executable", () => {
    const set = vi.fn();
    const actions = new DesktopSystemPreferencesActions({
      isPackaged: false,
      platform: "darwin",
      get: () => ({ openAtLogin: true }),
      set,
    });

    expect(actions.get().launchAtLogin).toEqual({ supported: false, enabled: false });
    expect(() => actions.setLaunchAtLogin(true)).toThrow("packaged macOS and Windows");
    expect(set).not.toHaveBeenCalled();
  });

  it("fails closed when the operating system does not persist the requested state", () => {
    const actions = new DesktopSystemPreferencesActions({
      isPackaged: true,
      platform: "win32",
      get: () => ({ openAtLogin: false }),
      set: vi.fn(),
    });

    expect(() => actions.setLaunchAtLogin(true)).toThrow("did not apply");
  });

  it("persists a selected compatibility mode without changing active features before restart", async () => {
    const writeMode = vi.fn().mockResolvedValue(undefined);
    const actions = new DesktopSystemPreferencesActions(
      {
        isPackaged: true,
        platform: "darwin",
        get: () => ({ openAtLogin: false }),
        set: vi.fn(),
      },
      {
        activeMode: "standard",
        store: { readMode: () => "standard", writeMode },
      },
    );

    expect(actions.get().compatibility).toEqual({
      activeMode: "standard",
      selectedMode: "standard",
      restartRequired: false,
      activeFeatures: { quotaProbes: true, webSocketResponses: true },
    });

    await expect(actions.setCompatibilityMode("compatibility")).resolves.toMatchObject({
      compatibility: {
        activeMode: "standard",
        selectedMode: "compatibility",
        restartRequired: true,
        activeFeatures: { quotaProbes: true, webSocketResponses: true },
      },
    });
    expect(writeMode).toHaveBeenCalledWith("compatibility");
  });

  it("does not report an unpersisted compatibility selection", async () => {
    const actions = new DesktopSystemPreferencesActions(
      {
        isPackaged: false,
        platform: "darwin",
        get: () => ({ openAtLogin: false }),
        set: vi.fn(),
      },
      {
        activeMode: "compatibility",
        store: {
          readMode: () => "compatibility",
          writeMode: vi.fn().mockRejectedValue(new Error("disk unavailable")),
        },
      },
    );

    await expect(actions.setCompatibilityMode("standard")).rejects.toThrow("disk unavailable");
    expect(actions.get().compatibility.selectedMode).toBe("compatibility");
    expect(actions.get().compatibility.restartRequired).toBe(false);
  });

  it("exposes and updates the bounded detailed-logging preference", async () => {
    let status = { enabled: false, expiresAt: null as string | null };
    const setEnabled = vi.fn((enabled: boolean) => {
      status = {
        enabled,
        expiresAt: enabled ? "2026-09-09T09:00:00.000Z" : null,
      };
      return Promise.resolve(status);
    });
    const actions = new DesktopSystemPreferencesActions(
      {
        isPackaged: false,
        platform: "darwin",
        get: () => ({ openAtLogin: false }),
        set: vi.fn(),
      },
      undefined,
      undefined,
      { status: () => status, setEnabled },
    );

    expect(actions.get().detailedLogging).toEqual({ enabled: false, expiresAt: null });
    await expect(actions.setDetailedLogging(true)).resolves.toMatchObject({
      detailedLogging: { enabled: true, expiresAt: "2026-09-09T09:00:00.000Z" },
    });
    expect(setEnabled).toHaveBeenCalledWith(true);
  });
});
