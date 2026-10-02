import { IPC_API_VERSION, type SystemPreferencesResponse } from "@codex-switcher/shared-ipc";
import { localeMetadata, type LocalePreference } from "@codex-switcher/localization";
import {
  protocolFeaturesForMode,
  type ProtocolCompatibilityMode,
} from "@codex-switcher/codex-integration";

import type { CompatibilityModeStore } from "./compatibility-mode-store.js";

export interface LoginItemSettings {
  readonly openAtLogin: boolean;
}

export interface LoginItemSettingsAccess {
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
  get(): LoginItemSettings;
  set(settings: { readonly openAtLogin: boolean }): void;
}

export interface CompatibilityModeOptions {
  readonly activeMode: ProtocolCompatibilityMode;
  readonly selectedMode?: ProtocolCompatibilityMode;
  readonly store: CompatibilityModeStore;
}

export interface LocalizationPreferenceAccess {
  readonly snapshot: SystemPreferencesResponse["locale"];
  setPreference(preference: LocalePreference): Promise<SystemPreferencesResponse["locale"]>;
}

export interface DetailedLoggingPreferenceAccess {
  status(): SystemPreferencesResponse["detailedLogging"];
  setEnabled(enabled: boolean): Promise<SystemPreferencesResponse["detailedLogging"]>;
}

export interface QuotaPoolOverlayPreferenceAccess {
  status(): SystemPreferencesResponse["quotaPoolOverlay"];
  setEnabled(enabled: boolean): Promise<void>;
}

export class DesktopSystemPreferencesActions {
  readonly #activeMode: ProtocolCompatibilityMode;
  readonly #compatibilityStore: CompatibilityModeStore | undefined;
  #selectedMode: ProtocolCompatibilityMode;
  #quotaPoolOverlayChange: Promise<void> = Promise.resolve();

  public constructor(
    private readonly access: LoginItemSettingsAccess,
    compatibility?: CompatibilityModeOptions,
    private readonly localization?: LocalizationPreferenceAccess,
    private readonly detailedLogging?: DetailedLoggingPreferenceAccess,
    private readonly quotaPoolOverlay?: QuotaPoolOverlayPreferenceAccess,
  ) {
    this.#activeMode = compatibility?.activeMode ?? "standard";
    this.#selectedMode = compatibility?.selectedMode ?? this.#activeMode;
    this.#compatibilityStore = compatibility?.store;
  }

  public get(): SystemPreferencesResponse {
    const supported =
      this.access.isPackaged &&
      (this.access.platform === "darwin" || this.access.platform === "win32");
    return {
      apiVersion: IPC_API_VERSION,
      launchAtLogin: {
        supported,
        enabled: supported ? this.access.get().openAtLogin : false,
      },
      compatibility: {
        activeMode: this.#activeMode,
        selectedMode: this.#selectedMode,
        restartRequired: this.#selectedMode !== this.#activeMode,
        activeFeatures: protocolFeaturesForMode(this.#activeMode),
      },
      detailedLogging: this.detailedLogging?.status() ?? {
        enabled: false,
        expiresAt: null,
      },
      quotaPoolOverlay: this.quotaPoolOverlay?.status() ?? {
        enabled: true,
        restartRequired: false,
      },
      locale: this.localization?.snapshot ?? {
        preference: "system",
        resolved: "en",
        formatLocale: "en",
        supported: [...localeMetadata],
      },
    };
  }

  public setLaunchAtLogin(enabled: boolean): SystemPreferencesResponse {
    const current = this.get();
    if (!current.launchAtLogin.supported) {
      throw new Error("Launch at login is available only in packaged macOS and Windows builds");
    }
    this.access.set({ openAtLogin: enabled });
    const updated = this.get();
    if (updated.launchAtLogin.enabled !== enabled) {
      throw new Error("The operating system did not apply the launch-at-login preference");
    }
    return updated;
  }

  public async setCompatibilityMode(
    mode: ProtocolCompatibilityMode,
  ): Promise<SystemPreferencesResponse> {
    if (this.#compatibilityStore === undefined) {
      throw new Error("Compatibility-mode persistence is unavailable");
    }
    await this.#compatibilityStore.writeMode(mode);
    this.#selectedMode = mode;
    return this.get();
  }

  public async setDetailedLogging(enabled: boolean): Promise<SystemPreferencesResponse> {
    if (this.detailedLogging === undefined) {
      throw new Error("Detailed-logging persistence is unavailable");
    }
    await this.detailedLogging.setEnabled(enabled);
    return this.get();
  }

  public async setLanguagePreference(
    preference: LocalePreference,
  ): Promise<SystemPreferencesResponse> {
    if (this.localization === undefined) {
      throw new Error("Language preference persistence is unavailable");
    }
    await this.localization.setPreference(preference);
    return this.get();
  }

  public async setQuotaPoolOverlay(enabled: boolean): Promise<SystemPreferencesResponse> {
    const preference = this.quotaPoolOverlay;
    if (preference === undefined) {
      throw new Error("Quota-pool overlay persistence is unavailable");
    }
    const operation = this.#quotaPoolOverlayChange.then(() => preference.setEnabled(enabled));
    // A failed write must not prevent subsequent explicit changes.
    this.#quotaPoolOverlayChange = operation.catch(() => undefined);
    await operation;
    return this.get();
  }
}
