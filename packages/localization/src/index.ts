import i18next, { type i18n, type TOptions } from "i18next";

import enCommon from "./locales/en/common.json" with { type: "json" };
import enMain from "./locales/en/main.json" with { type: "json" };
import enRenderer from "./locales/en/renderer.json" with { type: "json" };
import deCommon from "./locales/de/common.json" with { type: "json" };
import deMain from "./locales/de/main.json" with { type: "json" };
import deRenderer from "./locales/de/renderer.json" with { type: "json" };
import esCommon from "./locales/es/common.json" with { type: "json" };
import esMain from "./locales/es/main.json" with { type: "json" };
import esRenderer from "./locales/es/renderer.json" with { type: "json" };
import frCommon from "./locales/fr/common.json" with { type: "json" };
import frMain from "./locales/fr/main.json" with { type: "json" };
import frRenderer from "./locales/fr/renderer.json" with { type: "json" };
import hiCommon from "./locales/hi/common.json" with { type: "json" };
import hiMain from "./locales/hi/main.json" with { type: "json" };
import hiRenderer from "./locales/hi/renderer.json" with { type: "json" };
import jaCommon from "./locales/ja/common.json" with { type: "json" };
import jaMain from "./locales/ja/main.json" with { type: "json" };
import jaRenderer from "./locales/ja/renderer.json" with { type: "json" };
import koCommon from "./locales/ko/common.json" with { type: "json" };
import koMain from "./locales/ko/main.json" with { type: "json" };
import koRenderer from "./locales/ko/renderer.json" with { type: "json" };
import ptBRCommon from "./locales/pt-BR/common.json" with { type: "json" };
import ptBRMain from "./locales/pt-BR/main.json" with { type: "json" };
import ptBRRenderer from "./locales/pt-BR/renderer.json" with { type: "json" };
import ruCommon from "./locales/ru/common.json" with { type: "json" };
import ruMain from "./locales/ru/main.json" with { type: "json" };
import ruRenderer from "./locales/ru/renderer.json" with { type: "json" };
import zhHansCommon from "./locales/zh-Hans/common.json" with { type: "json" };
import zhHansMain from "./locales/zh-Hans/main.json" with { type: "json" };
import zhHansRenderer from "./locales/zh-Hans/renderer.json" with { type: "json" };

export type {
  CommonTranslationKey,
  MainTranslationKey,
  RendererTranslationKey,
  TranslationKey,
} from "./generated-translation-keys.js";
import type { TranslationKey } from "./generated-translation-keys.js";

export const supportedLocales = [
  "en",
  "ru",
  "zh-Hans",
  "es",
  "de",
  "fr",
  "pt-BR",
  "hi",
  "ja",
  "ko",
] as const;

export type Locale = (typeof supportedLocales)[number];
export type LocalePreference = "system" | Locale;
export type LocaleDirection = "ltr" | "rtl";

export interface LocaleMetadata {
  readonly locale: Locale;
  readonly label: string;
  readonly direction: LocaleDirection;
}

export const localeMetadata: readonly LocaleMetadata[] = [
  { locale: "en", label: "English", direction: "ltr" },
  { locale: "ru", label: "Русский", direction: "ltr" },
  { locale: "zh-Hans", label: "简体中文", direction: "ltr" },
  { locale: "es", label: "Español", direction: "ltr" },
  { locale: "de", label: "Deutsch", direction: "ltr" },
  { locale: "fr", label: "Français", direction: "ltr" },
  { locale: "pt-BR", label: "Português (Brasil)", direction: "ltr" },
  { locale: "hi", label: "हिन्दी", direction: "ltr" },
  { locale: "ja", label: "日本語", direction: "ltr" },
  { locale: "ko", label: "한국어", direction: "ltr" },
];

const resources = {
  en: { common: enCommon, renderer: enRenderer, main: enMain },
  ru: { common: ruCommon, renderer: ruRenderer, main: ruMain },
  "zh-Hans": { common: zhHansCommon, renderer: zhHansRenderer, main: zhHansMain },
  es: { common: esCommon, renderer: esRenderer, main: esMain },
  de: { common: deCommon, renderer: deRenderer, main: deMain },
  fr: { common: frCommon, renderer: frRenderer, main: frMain },
  "pt-BR": { common: ptBRCommon, renderer: ptBRRenderer, main: ptBRMain },
  hi: { common: hiCommon, renderer: hiRenderer, main: hiMain },
  ja: { common: jaCommon, renderer: jaRenderer, main: jaMain },
  ko: { common: koCommon, renderer: koRenderer, main: koMain },
} as const;

const localeSet = new Set<string>(supportedLocales);

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && localeSet.has(value);
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === "system" || isLocale(value);
}

function canonicalize(value: string): string | null {
  try {
    return Intl.getCanonicalLocales(value.replaceAll("_", "-"))[0] ?? null;
  } catch {
    return null;
  }
}

function resolveSupportedLocale(value: string): Locale | null {
  const canonical = canonicalize(value);
  if (canonical === null) return null;
  const locale = new Intl.Locale(canonical);
  if (locale.language === "zh") {
    const script = locale.script ?? locale.maximize().script;
    return script === "Hans" ? "zh-Hans" : null;
  }
  if (locale.language === "pt") {
    const region = locale.region ?? locale.maximize().region;
    return region === "BR" ? "pt-BR" : null;
  }
  const base = canonical.split("-", 1)[0];
  if (base !== undefined && isLocale(base)) return base;
  return null;
}

export function resolveLocale(
  preference: LocalePreference,
  preferredSystemLanguages: readonly string[],
): Locale {
  if (preference !== "system") return preference;
  for (const language of preferredSystemLanguages) {
    const resolved = resolveSupportedLocale(language);
    if (resolved !== null) return resolved;
  }
  return "en";
}

export function directionForLocale(locale: Locale): LocaleDirection {
  return localeMetadata.find((item) => item.locale === locale)?.direction ?? "ltr";
}

export function resolveFormatLocale(
  preference: LocalePreference,
  resolved: Locale,
  preferredSystemLanguages: readonly string[],
  systemLocale: string,
): string {
  if (preference !== "system") return resolved;
  for (const candidate of [...preferredSystemLanguages, systemLocale]) {
    if (resolveSupportedLocale(candidate) === resolved) {
      return canonicalize(candidate) ?? resolved;
    }
  }
  return resolved;
}

export function formatNumber(
  locale: string,
  value: number | bigint,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

export function formatDateTime(
  locale: string,
  value: Date | number,
  options?: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(locale, options).format(value);
}

export function formatRelativeTime(
  locale: string,
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
  options?: Intl.RelativeTimeFormatOptions,
): string {
  return new Intl.RelativeTimeFormat(locale, options).format(value, unit);
}

export function pseudoLocalize(value: string): string {
  const tokens: string[] = [];
  const protectedValue = value.replace(/\{\{[^}]+\}\}/gu, (token) => {
    const index = tokens.push(token) - 1;
    return `\u0000${index}\u0000`;
  });
  const expanded = protectedValue.replace(/\p{L}/gu, (letter) => `${letter}${letter}`);
  return expanded.replace(/\u0000(\d+)\u0000/gu, (_, index: string) => tokens[Number(index)] ?? "");
}

export function createLocalizationInstance(locale: Locale = "en"): i18n {
  const instance = i18next.createInstance();
  void instance.init({
    debug: false,
    defaultNS: "renderer",
    fallbackLng: "en",
    interpolation: { escapeValue: false },
    initAsync: false,
    lng: locale,
    ns: ["common", "renderer", "main"],
    resources,
    returnNull: false,
    supportedLngs: [...supportedLocales],
  });
  return instance;
}

export type LocalizationTranslator = (key: TranslationKey, options?: TOptions) => string;

export function localeLabel(locale: Locale): string {
  return localeMetadata.find((item) => item.locale === locale)?.label ?? locale;
}
