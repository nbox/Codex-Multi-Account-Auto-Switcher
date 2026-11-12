import { IPC_API_VERSION, ipcChannels } from "@codex-switcher/shared-ipc";
import { localeMetadata } from "@codex-switcher/localization";
import { describe, expect, it, vi } from "vitest";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import {
  IpcSystemPreferencesService,
  type SystemPreferencesActions,
} from "./ipc-system-preferences-service.js";

class Endpoint implements IpcEndpoint {
  readonly handlers = new Map<string, (request: unknown) => unknown>();

  register(channel: string, handler: (request: unknown) => unknown): void {
    this.handlers.set(channel, handler);
  }

  unregister(channel: string): void {
    this.handlers.delete(channel);
  }
}

describe("IpcSystemPreferencesService", () => {
  it("validates get/set requests and unregisters all handlers", async () => {
    const endpoint = new Endpoint();
    const standardCompatibility = {
      activeMode: "standard" as const,
      selectedMode: "standard" as const,
      restartRequired: false,
      activeFeatures: { quotaProbes: true, webSocketResponses: false },
    };
    const englishLocale = {
      preference: "system" as const,
      resolved: "en" as const,
      formatLocale: "en-US",
      supported: [...localeMetadata],
    };
    const detailedLogging = { enabled: false, expiresAt: null };
    const defaultQuotaPoolOverlay = { enabled: true, restartRequired: false };
    const setLaunchAtLogin = vi.fn().mockReturnValue({
      apiVersion: IPC_API_VERSION,
      launchAtLogin: { supported: true, enabled: true },
      compatibility: standardCompatibility,
      detailedLogging,
      locale: englishLocale,
    });
    const setCompatibilityMode = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      launchAtLogin: { supported: true, enabled: false },
      compatibility: {
        ...standardCompatibility,
        selectedMode: "compatibility",
        restartRequired: true,
      },
      detailedLogging,
      locale: englishLocale,
    });
    const setLanguagePreference = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      launchAtLogin: { supported: true, enabled: false },
      compatibility: standardCompatibility,
      detailedLogging,
      locale: {
        ...englishLocale,
        preference: "fr",
        resolved: "fr",
        formatLocale: "fr",
      },
    });
    const setDetailedLogging = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      launchAtLogin: { supported: true, enabled: false },
      compatibility: standardCompatibility,
      detailedLogging: { enabled: true, expiresAt: "2026-09-09T09:00:00.000Z" },
      locale: englishLocale,
    });
    const setQuotaPoolOverlay = vi.fn().mockResolvedValue({
      apiVersion: IPC_API_VERSION,
      launchAtLogin: { supported: true, enabled: false },
      compatibility: standardCompatibility,
      detailedLogging,
      locale: englishLocale,
      quotaPoolOverlay: { enabled: false, restartRequired: true },
    });
    const actions: SystemPreferencesActions = {
      get: vi.fn().mockReturnValue({
        apiVersion: IPC_API_VERSION,
        launchAtLogin: { supported: true, enabled: false },
        compatibility: standardCompatibility,
        detailedLogging,
        locale: englishLocale,
      }),
      setLaunchAtLogin,
      setCompatibilityMode,
      setDetailedLogging,
      setQuotaPoolOverlay,
      setLanguagePreference,
    };
    const service = new IpcSystemPreferencesService(endpoint, actions);
    service.start();

    expect(endpoint.handlers.get(ipcChannels.getSystemPreferences)?.({ apiVersion: 1 })).toEqual({
      apiVersion: 1,
      launchAtLogin: { supported: true, enabled: false },
      compatibility: standardCompatibility,
      detailedLogging,
      quotaPoolOverlay: defaultQuotaPoolOverlay,
      locale: englishLocale,
    });
    expect(
      endpoint.handlers.get(ipcChannels.setLaunchAtLogin)?.({
        apiVersion: 1,
        enabled: true,
      }),
    ).toEqual({
      apiVersion: 1,
      launchAtLogin: { supported: true, enabled: true },
      compatibility: standardCompatibility,
      detailedLogging,
      quotaPoolOverlay: defaultQuotaPoolOverlay,
      locale: englishLocale,
    });
    expect(setLaunchAtLogin).toHaveBeenCalledWith(true);
    await expect(
      endpoint.handlers.get(ipcChannels.setDetailedLogging)?.({
        apiVersion: 1,
        enabled: true,
      }),
    ).resolves.toMatchObject({
      detailedLogging: { enabled: true, expiresAt: "2026-09-09T09:00:00.000Z" },
    });
    expect(setDetailedLogging).toHaveBeenCalledWith(true);
    await expect(
      endpoint.handlers.get(ipcChannels.setQuotaPoolOverlay)?.({
        apiVersion: IPC_API_VERSION,
        enabled: false,
      }),
    ).resolves.toMatchObject({ quotaPoolOverlay: { enabled: false, restartRequired: true } });
    expect(setQuotaPoolOverlay).toHaveBeenCalledExactlyOnceWith(false);
    for (const invalid of [
      { apiVersion: 0, enabled: false },
      { apiVersion: IPC_API_VERSION },
      { apiVersion: IPC_API_VERSION, enabled: "false" },
      { apiVersion: IPC_API_VERSION, enabled: 0 },
      { apiVersion: IPC_API_VERSION, enabled: null },
      { apiVersion: IPC_API_VERSION, enabled: false, path: "/private" },
    ]) {
      await expect(
        endpoint.handlers.get(ipcChannels.setQuotaPoolOverlay)?.(invalid),
      ).rejects.toThrow();
    }
    expect(setQuotaPoolOverlay).toHaveBeenCalledOnce();
    expect(() =>
      endpoint.handlers.get(ipcChannels.setLaunchAtLogin)?.({ apiVersion: 1 }),
    ).toThrow();
    await expect(
      endpoint.handlers.get(ipcChannels.setCompatibilityMode)?.({
        apiVersion: 1,
        mode: "compatibility",
      }),
    ).resolves.toMatchObject({
      compatibility: { selectedMode: "compatibility", restartRequired: true },
    });
    expect(setCompatibilityMode).toHaveBeenCalledWith("compatibility");
    await expect(
      endpoint.handlers.get(ipcChannels.setLanguagePreference)?.({
        apiVersion: 1,
        preference: "fr",
      }),
    ).resolves.toMatchObject({
      locale: { preference: "fr", resolved: "fr", formatLocale: "fr" },
    });
    expect(setLanguagePreference).toHaveBeenCalledWith("fr");
    await expect(
      endpoint.handlers.get(ipcChannels.setLanguagePreference)?.({
        apiVersion: 1,
        preference: "ar",
      }),
    ).rejects.toThrow();
    await expect(
      endpoint.handlers.get(ipcChannels.setCompatibilityMode)?.({
        apiVersion: 1,
        mode: "future",
      }),
    ).rejects.toThrow();

    service.stop();
    expect(endpoint.handlers.size).toBe(0);
  });
});
