import {
  ipcChannels,
  setCompatibilityModeRequestSchema,
  setDetailedLoggingRequestSchema,
  setQuotaPoolOverlayRequestSchema,
  setLanguagePreferenceRequestSchema,
  setLaunchAtLoginRequestSchema,
  systemPreferencesRequestSchema,
  systemPreferencesResponseSchema,
  type SystemPreferencesResponse,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";

export interface SystemPreferencesActions {
  get(): SystemPreferencesResponse;
  setLaunchAtLogin(enabled: boolean): SystemPreferencesResponse;
  setCompatibilityMode(mode: "standard" | "compatibility"): Promise<SystemPreferencesResponse>;
  setDetailedLogging(enabled: boolean): Promise<SystemPreferencesResponse>;
  setQuotaPoolOverlay(enabled: boolean): Promise<SystemPreferencesResponse>;
  setLanguagePreference(
    preference:
      "system" | "en" | "ru" | "zh-Hans" | "es" | "de" | "fr" | "pt-BR" | "hi" | "ja" | "ko",
  ): Promise<SystemPreferencesResponse>;
}

export class IpcSystemPreferencesService implements LifecycleService {
  readonly name = "ipc-system-preferences";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly actions: SystemPreferencesActions,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.getSystemPreferences, (request) => {
      systemPreferencesRequestSchema.parse(request);
      return systemPreferencesResponseSchema.parse(this.actions.get());
    });
    this.endpoint.register(ipcChannels.setLaunchAtLogin, (request) => {
      const parsed = setLaunchAtLoginRequestSchema.parse(request);
      return systemPreferencesResponseSchema.parse(this.actions.setLaunchAtLogin(parsed.enabled));
    });
    this.endpoint.register(ipcChannels.setCompatibilityMode, async (request) => {
      const parsed = setCompatibilityModeRequestSchema.parse(request);
      return systemPreferencesResponseSchema.parse(
        await this.actions.setCompatibilityMode(parsed.mode),
      );
    });
    this.endpoint.register(ipcChannels.setDetailedLogging, async (request) => {
      const parsed = setDetailedLoggingRequestSchema.parse(request);
      return systemPreferencesResponseSchema.parse(
        await this.actions.setDetailedLogging(parsed.enabled),
      );
    });
    this.endpoint.register(ipcChannels.setLanguagePreference, async (request) => {
      const parsed = setLanguagePreferenceRequestSchema.parse(request);
      return systemPreferencesResponseSchema.parse(
        await this.actions.setLanguagePreference(parsed.preference),
      );
    });
    this.endpoint.register(ipcChannels.setQuotaPoolOverlay, async (request) => {
      const parsed = setQuotaPoolOverlayRequestSchema.parse(request);
      return systemPreferencesResponseSchema.parse(
        await this.actions.setQuotaPoolOverlay(parsed.enabled),
      );
    });
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.getSystemPreferences);
    this.endpoint.unregister(ipcChannels.setLaunchAtLogin);
    this.endpoint.unregister(ipcChannels.setCompatibilityMode);
    this.endpoint.unregister(ipcChannels.setDetailedLogging);
    this.endpoint.unregister(ipcChannels.setQuotaPoolOverlay);
    this.endpoint.unregister(ipcChannels.setLanguagePreference);
  }
}
