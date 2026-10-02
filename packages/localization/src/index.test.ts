import { describe, expect, it } from "vitest";

import {
  createLocalizationInstance,
  directionForLocale,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  isLocale,
  isLocalePreference,
  pseudoLocalize,
  resolveFormatLocale,
  resolveLocale,
  supportedLocales,
} from "./index.js";

describe("locale negotiation", () => {
  it("resolves supported regional languages in preferred order", () => {
    expect(resolveLocale("system", ["it-IT", "ru-RU", "de-DE"])).toBe("ru");
    expect(resolveLocale("system", ["en-GB"])).toBe("en");
    expect(resolveLocale("system", ["pt-BR"])).toBe("pt-BR");
    expect(resolveLocale("system", ["pt", "de-DE"])).toBe("pt-BR");
    expect(resolveLocale("system", ["pt-PT", "de-DE"])).toBe("de");
  });

  it("handles Chinese scripts explicitly and never maps Traditional Chinese to Simplified", () => {
    expect(resolveLocale("system", ["zh-Hans-CN"])).toBe("zh-Hans");
    expect(resolveLocale("system", ["zh-CN"])).toBe("zh-Hans");
    expect(resolveLocale("system", ["zh-SG"])).toBe("zh-Hans");
    expect(resolveLocale("system", ["zh-Hant-TW", "es-ES"])).toBe("es");
    expect(resolveLocale("system", ["zh-TW"])).toBe("en");
  });

  it("uses manual preferences and deterministic English fallback", () => {
    expect(resolveLocale("ja", ["ru-RU"])).toBe("ja");
    expect(resolveLocale("system", ["invalid_locale", "it-IT"])).toBe("en");
    expect(isLocale("ko")).toBe(true);
    expect(isLocale("ar")).toBe(false);
    expect(isLocalePreference("system")).toBe(true);
    expect(isLocalePreference("fr")).toBe(true);
    expect(isLocalePreference(null)).toBe(false);
  });

  it("retains a compatible system region and uses the selected tag for manual formats", () => {
    expect(resolveFormatLocale("system", "en", ["en-GB"], "en-US")).toBe("en-GB");
    expect(resolveFormatLocale("system", "zh-Hans", ["zh-CN"], "en-US")).toBe("zh-CN");
    expect(resolveFormatLocale("system", "de", ["it-IT"], "de-DE")).toBe("de-DE");
    expect(resolveFormatLocale("system", "en", ["it-IT"], "it-IT")).toBe("en");
    expect(resolveFormatLocale("pt-BR", "pt-BR", ["en-US"], "en-US")).toBe("pt-BR");
  });
});

describe("localization instances", () => {
  it("keeps instances isolated and falls back to English resources", async () => {
    const russian = createLocalizationInstance("ru");
    const japanese = createLocalizationInstance("ja");

    expect(russian.t("common:language.label")).toBe("Язык");
    expect(japanese.t("common:language.label")).toBe("言語");
    await russian.changeLanguage("de");
    expect(russian.t("common:language.label")).toBe("Sprache");
    expect(japanese.t("common:language.label")).toBe("言語");
  });

  it("loads every advertised locale without blank values or raw requested keys", () => {
    for (const locale of supportedLocales) {
      const instance = createLocalizationInstance(locale);
      for (const key of [
        "common:language.label",
        "renderer:onboarding.title",
        "renderer:settings.quotaPoolOverlayTitle",
        "renderer:settings.quotaPoolOverlayDescription",
        "renderer:settings.quotaPoolOverlayDisableDescription",
        "renderer:settings.quotaPoolOverlayRestartRequired",
        "renderer:settings.updateQuotaPoolOverlayError",
        "main:dialogs.startupTitle",
      ]) {
        const translated = instance.t(key);
        expect(translated, `${locale}:${key}`).not.toBe(key);
        expect(translated.trim(), `${locale}:${key}`).not.toBe("");
      }
    }
  });

  it("selects locale-specific plural variants", () => {
    expect(
      createLocalizationInstance("ru").t("renderer:dashboard.enabledCount", { count: 2 }),
    ).toBe("Включено 2 аккаунта");
    expect(
      createLocalizationInstance("fr").t("renderer:dashboard.enabledCount", {
        count: 1_000_000,
      }),
    ).toBe("1000000 comptes activés");
    expect(
      createLocalizationInstance("ja").t("renderer:dashboard.enabledCount", { count: 4 }),
    ).toBe("4 件が有効");
    expect(createLocalizationInstance("en").t("renderer:app.accountsCount", { count: 1 })).toBe(
      "1 account",
    );
    expect(createLocalizationInstance("en").t("renderer:app.accountsCount", { count: 2 })).toBe(
      "2 accounts",
    );
    expect(createLocalizationInstance("ru").t("renderer:storage.chatCount", { count: 5 })).toBe(
      "5 чатов",
    );
    expect(
      createLocalizationInstance("es").t("renderer:usage.responsesCount", {
        count: 1,
        formattedCount: "1",
      }),
    ).toBe("1 respuesta");
    expect(
      createLocalizationInstance("ja").t("renderer:storage.descendants", {
        count: 3,
        size: "1 MiB",
      }),
    ).toBe("子チャット 3 件 · 1 MiB");
  });

  it("uses compact subscription days and hours in Russian", () => {
    const instance = createLocalizationInstance("ru");
    for (const value of [0, 1, 2, 5, 21]) {
      expect(
        instance.t("renderer:accounts.metadata.daysHoursLeft", { days: value, hours: 20 }),
      ).toBe(`Осталось ${value}д 20ч`);
      expect(instance.t("renderer:accounts.metadata.hoursLeft", { hours: value })).toBe(
        `Осталось ${value}ч`,
      );
    }
    expect(instance.t("renderer:accounts.metadata.lessThanHourLeft")).toBe("Осталось <1ч");
  });
});

describe("locale-aware formatting", () => {
  it("formats numbers, dates, and relative time through shared helpers", () => {
    expect(formatNumber("de-DE", 1234.5)).toBe("1.234,5");
    expect(
      formatDateTime("en-GB", Date.UTC(2026, 6, 23, 12, 30), {
        dateStyle: "medium",
        timeZone: "UTC",
      }),
    ).toBe("23 Jul 2026");
    expect(formatRelativeTime("fr", -2, "day")).toContain("2");
    expect(directionForLocale("ar" as never)).toBe("ltr");
    expect(directionForLocale("en")).toBe("ltr");
  });

  it("creates a safe long-string pseudo-locale without changing interpolation tokens", () => {
    const source = "Reset {{count}} minutes later";
    const pseudo = pseudoLocalize(source);
    expect(pseudo.length).toBeGreaterThan(source.length);
    expect(pseudo).toContain("{{count}}");
    expect(pseudo).not.toContain("{{ccount}}");
  });
});
