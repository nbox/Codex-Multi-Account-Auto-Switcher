import {
  createLocalizationInstance,
  directionForLocale,
  localeMetadata,
  resolveFormatLocale,
  resolveLocale,
  type Locale,
  type LocalePreference,
  type TranslationKey,
} from "@codex-switcher/localization";
import type { SystemPreferencesResponse } from "@codex-switcher/shared-ipc";
import type { TOptions } from "i18next";

import type { LocalePreferenceStore } from "./locale-preference-store.js";

export interface DesktopLocaleSnapshot {
  readonly preference: LocalePreference;
  readonly resolved: Locale;
  readonly formatLocale: string;
  readonly supported: SystemPreferencesResponse["locale"]["supported"];
}

type LocaleChangeListener = (snapshot: DesktopLocaleSnapshot) => void;

export class DesktopLocalizationService {
  readonly #instance;
  readonly #listeners = new Set<LocaleChangeListener>();
  #preference: LocalePreference;
  #resolved: Locale;

  public constructor(
    private readonly store: LocalePreferenceStore,
    private readonly preferredSystemLanguages: readonly string[],
    private readonly systemLocale: string,
  ) {
    this.#preference = store.read();
    this.#resolved = resolveLocale(this.#preference, preferredSystemLanguages);
    this.#instance = createLocalizationInstance(this.#resolved);
  }

  public get snapshot(): DesktopLocaleSnapshot {
    return {
      preference: this.#preference,
      resolved: this.#resolved,
      formatLocale: resolveFormatLocale(
        this.#preference,
        this.#resolved,
        this.preferredSystemLanguages,
        this.systemLocale,
      ),
      supported: [...localeMetadata],
    };
  }

  public t(key: TranslationKey, options?: TOptions): string {
    return options === undefined ? this.#instance.t(key) : this.#instance.t(key, options);
  }

  public direction(): "ltr" | "rtl" {
    return directionForLocale(this.#resolved);
  }

  public subscribe(listener: LocaleChangeListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  public async setPreference(preference: LocalePreference): Promise<DesktopLocaleSnapshot> {
    await this.store.write(preference);
    this.#preference = preference;
    this.#resolved = resolveLocale(preference, this.preferredSystemLanguages);
    await this.#instance.changeLanguage(this.#resolved);
    const snapshot = this.snapshot;
    for (const listener of this.#listeners) listener(snapshot);
    return snapshot;
  }
}
