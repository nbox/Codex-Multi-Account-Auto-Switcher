import { describe, expect, it, vi } from "vitest";

import type { LocalePreference } from "@codex-switcher/localization";

import { DesktopLocalizationService } from "./desktop-localization-service.js";
import type { LocalePreferenceStore } from "./locale-preference-store.js";

class MemoryLocalePreferenceStore implements LocalePreferenceStore {
  public readonly write = vi.fn((preference: LocalePreference) => {
    this.preference = preference;
    return Promise.resolve();
  });

  public constructor(private preference: LocalePreference = "system") {}

  public read(): LocalePreference {
    return this.preference;
  }
}

describe("DesktopLocalizationService", () => {
  it("resolves the first supported system language and preserves its region for formatting", () => {
    const service = new DesktopLocalizationService(
      new MemoryLocalePreferenceStore(),
      ["it-IT", "fr-CA", "en-US"],
      "en-US",
    );

    expect(service.snapshot).toMatchObject({
      preference: "system",
      resolved: "fr",
      formatLocale: "fr-CA",
    });
    expect(service.snapshot.supported).toHaveLength(10);
    expect(service.t("common:language.label")).toBe("Langue");
  });

  it("persists manual changes, updates translations, and notifies every live surface", async () => {
    const store = new MemoryLocalePreferenceStore();
    const service = new DesktopLocalizationService(store, ["en-GB"], "en-GB");
    const listener = vi.fn();
    const unsubscribe = service.subscribe(listener);

    const snapshot = await service.setPreference("ja");

    expect(store.write).toHaveBeenCalledWith("ja");
    expect(snapshot).toMatchObject({
      preference: "ja",
      resolved: "ja",
      formatLocale: "ja",
    });
    expect(service.t("main:tray.quit")).toBe("終了");
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(snapshot);

    unsubscribe();
    await service.setPreference("de");
    expect(listener).toHaveBeenCalledOnce();
  });

  it("keeps independent service instances isolated", async () => {
    const first = new DesktopLocalizationService(
      new MemoryLocalePreferenceStore("ru"),
      ["en-US"],
      "en-US",
    );
    const second = new DesktopLocalizationService(
      new MemoryLocalePreferenceStore("ko"),
      ["en-US"],
      "en-US",
    );

    await first.setPreference("es");

    expect(first.t("common:language.label")).toBe("Idioma");
    expect(second.t("common:language.label")).toBe("언어");
  });
});
