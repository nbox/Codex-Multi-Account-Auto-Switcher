import { createLocalizationInstance, type Locale } from "@codex-switcher/localization";
import { describe, expect, it } from "vitest";

import { formatSubscriptionRemaining } from "./subscription-format.js";

const NOW = new Date("2026-09-04T00:00:00.000Z");

function format(activeUntil: string | undefined, locale: Locale = "en", now = NOW) {
  const instance = createLocalizationInstance(locale);
  return formatSubscriptionRemaining(
    activeUntil,
    now,
    (key, options) => (options === undefined ? instance.t(key) : instance.t(key, options)),
    locale,
  );
}

describe("subscription remaining time", () => {
  it.each([
    ["2026-09-05T20:00:00.000Z", "1d 20h left"],
    ["2026-09-05T20:59:59.999Z", "1d 20h left"],
    ["2026-09-05T00:00:00.000Z", "1d 0h left"],
    ["2026-09-04T23:59:59.999Z", "23h left"],
    ["2026-09-04T01:00:00.000Z", "1h left"],
    ["2026-09-04T00:59:59.999Z", "<1h left"],
    ["2026-09-04T00:00:00.001Z", "<1h left"],
    ["2026-09-04T00:00:00.000Z", "0h left"],
    ["2026-09-03T23:59:59.999Z", "0h left"],
    ["2026-09-05T23:00:00.000+03:00", "1d 20h left"],
  ])("formats %s without rounding up days or showing negative hours", (activeUntil, expected) => {
    expect(format(activeUntil)).toBe(expected);
  });

  it("does not invent a countdown for missing or invalid dates", () => {
    for (const value of [undefined, "", "invalid"]) {
      expect(format(value)).toBeUndefined();
    }
    expect(format(NOW.toISOString(), "en", new Date("invalid"))).toBeUndefined();
  });

  it.each<[Locale, string, string]>([
    ["en", "1d 20h left", "20h left"],
    ["ru", "Осталось 1д 20ч", "Осталось 20ч"],
    ["de", "Noch 1T 20h", "Noch 20h"],
    ["es", "Restante: 1d 20h", "Restante: 20h"],
    ["fr", "Reste : 1j 20h", "Reste : 20h"],
    ["pt-BR", "Restante: 1d 20h", "Restante: 20h"],
    ["hi", "1दि 20घं बाकी", "20घं बाकी"],
    ["ja", "残り1日 20時間", "残り20時間"],
    ["ko", "1일 20시간 남음", "20시간 남음"],
    ["zh-Hans", "剩余1天 20小时", "剩余20小时"],
  ])("uses compact translated units in %s", (locale, daysAndHours, hours) => {
    expect(format("2026-09-05T20:00:00.000Z", locale)).toBe(daysAndHours);
    expect(format("2026-09-04T20:00:00.000Z", locale)).toBe(hours);
  });
});
