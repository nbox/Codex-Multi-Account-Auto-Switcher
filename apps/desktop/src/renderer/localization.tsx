import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { I18nextProvider } from "react-i18next";

import {
  createLocalizationInstance,
  directionForLocale,
  localeMetadata,
  type Locale,
  type LocalePreference,
  type TranslationKey,
} from "@codex-switcher/localization";
import type { TOptions } from "i18next";

interface RendererLocaleState {
  readonly preference: LocalePreference;
  readonly resolved: Locale;
  readonly formatLocale: string;
  readonly supported: typeof localeMetadata;
}

export interface RendererLocalization {
  readonly locale: RendererLocaleState;
  readonly t: (key: TranslationKey, options?: TOptions) => string;
  setPreference(preference: LocalePreference): Promise<void>;
}

const fallbackInstance = createLocalizationInstance("en");
const fallbackLocale: RendererLocaleState = {
  preference: "system",
  resolved: "en",
  formatLocale: "en",
  supported: localeMetadata,
};

const LocalizationContext = createContext<RendererLocalization>({
  locale: fallbackLocale,
  t: (key, options) =>
    options === undefined ? fallbackInstance.t(key) : fallbackInstance.t(key, options),
  setPreference: () => Promise.reject(new Error("Language preference API is unavailable")),
});

function applyDocumentLocale(locale: RendererLocaleState): void {
  document.documentElement.lang = locale.resolved;
  document.documentElement.dir = directionForLocale(locale.resolved);
}

export function RendererLocalizationProvider({ children }: { readonly children: ReactNode }) {
  const instance = useMemo(() => createLocalizationInstance("en"), []);
  const [locale, setLocale] = useState<RendererLocaleState>(fallbackLocale);

  const apply = useCallback(
    async (next: RendererLocaleState) => {
      await instance.changeLanguage(next.resolved);
      setLocale(next);
      applyDocumentLocale(next);
    },
    [instance],
  );

  useEffect(() => {
    let active = true;
    void window.codexSwitcher
      .getSystemPreferences()
      .then(async (response) => {
        if (active) await apply(response.locale);
      })
      .catch(() => {
        if (active) applyDocumentLocale(fallbackLocale);
      });
    return () => {
      active = false;
    };
  }, [apply]);

  const setPreference = useCallback(
    async (preference: LocalePreference) => {
      const response = await window.codexSwitcher.setLanguagePreference(preference);
      await apply(response.locale);
    },
    [apply],
  );

  const value = useMemo<RendererLocalization>(
    () => ({
      locale,
      t: (key, options) => (options === undefined ? instance.t(key) : instance.t(key, options)),
      setPreference,
    }),
    [instance, locale, setPreference],
  );

  return (
    <I18nextProvider i18n={instance}>
      <LocalizationContext.Provider value={value}>{children}</LocalizationContext.Provider>
    </I18nextProvider>
  );
}

export function useAppLocalization(): RendererLocalization {
  return useContext(LocalizationContext);
}
