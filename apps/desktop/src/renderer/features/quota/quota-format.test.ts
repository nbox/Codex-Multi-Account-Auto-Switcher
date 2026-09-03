import { describe, expect, it } from "vitest";

import {
  createLocalizationInstance,
  type Locale,
  type LocalizationTranslator,
} from "@codex-switcher/localization";
import type { QuotaWindowDto } from "@codex-switcher/shared-ipc";

import { formatCompactResetCountdown, formatQuotaWindowCode } from "./quota-format.js";

const NOW = new Date("2026-09-03T00:00:00.000Z");
function localization(locale: Locale): { t: LocalizationTranslator } {
  const instance = createLocalizationInstance(locale);
  return {
    t: (key, options) => (options === undefined ? instance.t(key) : instance.t(key, options)),
  };
}
const english = localization("en");
const window: QuotaWindowDto = {
  absolute: null,
  confidence: "exact",
  durationSeconds: null,
  kind: "short",
  observedAt: NOW.toISOString(),
  remainingPercent: 0,
  resetsAt: null,
  source: "upstream",
  state: "exhausted",
  usedPercent: 100,
};

describe("compact quota reset formatting", () => {
  it.each([
    [1, "1m"],
    [60_000, "1m"],
    [3_600_000, "1h"],
    [3_600_001, "1h 1m"],
    [13_860_000, "3h 51m"],
    [86_400_000, "1d"],
    [273_060_000, "3d 3h 51m"],
    [604_800_000, "7d"],
    [2_592_000_000, "30d"],
  ])("formats %d milliseconds remaining as %s", (delta, expected) => {
    const resetAt = new Date(NOW.getTime() + delta).toISOString();
    expect(formatCompactResetCountdown(resetAt, NOW, english.t, "en")).toBe(expected);
  });

  it("distinguishes unknown timestamps from a reset awaiting upstream confirmation", () => {
    for (const resetAt of [null, "invalid"]) {
      expect(formatCompactResetCountdown(resetAt, NOW, english.t, "en")).toBe("—");
    }
    expect(
      formatCompactResetCountdown(NOW.toISOString(), new Date("invalid"), english.t, "en"),
    ).toBe("—");
    for (const resetAt of [NOW.toISOString(), "2026-09-02T23:59:59.999Z"]) {
      expect(formatCompactResetCountdown(resetAt, NOW, english.t, "en")).toBe("Due");
    }
  });

  it("uses canonical codes only for known periods", () => {
    expect(formatQuotaWindowCode({ ...window, durationSeconds: 18_000 }, english.t)).toBe("5H");
    expect(formatQuotaWindowCode({ ...window, kind: "weekly" }, english.t)).toBe("1W");
    expect(formatQuotaWindowCode({ ...window, durationSeconds: 604_800 }, english.t)).toBe("1W");
    expect(formatQuotaWindowCode({ ...window, kind: "monthly" }, english.t)).toBe("1M");
    expect(formatQuotaWindowCode(window, english.t)).toBe("Short");
    expect(
      formatQuotaWindowCode({ ...window, kind: "other", limitName: "Custom" }, english.t),
    ).toBe("Custom");
  });

  it.each<[Locale, string]>([
    ["en", "3d 3h 51m"],
    ["ru", "3д 3ч 51м"],
    ["de", "3T 3h 51m"],
    ["es", "3d 3h 51m"],
    ["fr", "3j 3h 51m"],
    ["pt-BR", "3d 3h 51m"],
    ["hi", "3दि 3घं 51मि"],
    ["ja", "3日 3時 51分"],
    ["ko", "3일 3시 51분"],
    ["zh-Hans", "3天 3时 51分"],
  ])("localizes narrow units in %s", (locale, expected) => {
    const instance = localization(locale);
    expect(formatCompactResetCountdown("2026-09-06T03:51:00.000Z", NOW, instance.t, locale)).toBe(
      expected,
    );
  });
});
