import { describe, expect, it, vi } from "vitest";

import {
  DesktopSystemPreferencesActions,
  type QuotaPoolOverlayPreferenceAccess,
} from "./desktop-system-preferences-actions.js";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function overlayActions(preference?: QuotaPoolOverlayPreferenceAccess) {
  return new DesktopSystemPreferencesActions(
    {
      isPackaged: false,
      platform: "darwin",
      get: () => ({ openAtLogin: false }),
      set: vi.fn(),
    },
    undefined,
    undefined,
    undefined,
    preference,
  );
}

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
      activeFeatures: { quotaProbes: true, webSocketResponses: false },
    });

    await expect(actions.setCompatibilityMode("compatibility")).resolves.toMatchObject({
      compatibility: {
        activeMode: "standard",
        selectedMode: "compatibility",
        restartRequired: true,
        activeFeatures: { quotaProbes: true, webSocketResponses: false },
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

  it("defaults the overlay status to enabled but refuses changes without persistence", async () => {
    const actions = overlayActions();

    expect(actions.get().quotaPoolOverlay).toEqual({ enabled: true, restartRequired: false });
    await expect(actions.setQuotaPoolOverlay(false)).rejects.toThrow(
      "Quota-pool overlay persistence is unavailable",
    );
  });

  it("serializes overlay writes and waits for successful persistence before publishing state", async () => {
    let enabled = true;
    const firstWrite = deferred();
    const secondWrite = deferred();
    const setEnabled = vi.fn((value: boolean) =>
      (value ? secondWrite : firstWrite).promise.then(() => {
        enabled = value;
      }),
    );
    const actions = overlayActions({
      status: () => ({ enabled, restartRequired: !enabled }),
      setEnabled,
    });

    const disable = actions.setQuotaPoolOverlay(false);
    const enable = actions.setQuotaPoolOverlay(true);
    await Promise.resolve();
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(actions.get().quotaPoolOverlay.enabled).toBe(true);

    firstWrite.resolve();
    await expect(disable).resolves.toMatchObject({
      quotaPoolOverlay: { enabled: false, restartRequired: true },
    });
    expect(setEnabled.mock.calls).toEqual([[false], [true]]);
    expect(actions.get().quotaPoolOverlay.enabled).toBe(false);

    secondWrite.resolve();
    await expect(enable).resolves.toMatchObject({
      quotaPoolOverlay: { enabled: true, restartRequired: false },
    });
  });

  it("keeps the previous overlay state after a failed write and admits a later queued change", async () => {
    let enabled = true;
    const firstWrite = deferred();
    const secondWrite = deferred();
    const setEnabled = vi
      .fn<QuotaPoolOverlayPreferenceAccess["setEnabled"]>()
      .mockImplementationOnce(() => firstWrite.promise)
      .mockImplementationOnce((value) =>
        secondWrite.promise.then(() => {
          enabled = value;
        }),
      );
    const actions = overlayActions({
      status: () => ({ enabled, restartRequired: !enabled }),
      setEnabled,
    });
    const failed = actions.setQuotaPoolOverlay(false);
    const rejected = expect(failed).rejects.toThrow("disk unavailable");
    const retried = actions.setQuotaPoolOverlay(false);

    firstWrite.reject(new Error("disk unavailable"));
    await rejected;
    expect(setEnabled.mock.calls).toEqual([[false], [false]]);
    expect(actions.get().quotaPoolOverlay).toEqual({ enabled: true, restartRequired: false });

    secondWrite.resolve();
    await expect(retried).resolves.toMatchObject({ quotaPoolOverlay: { enabled: false } });
  });
});
