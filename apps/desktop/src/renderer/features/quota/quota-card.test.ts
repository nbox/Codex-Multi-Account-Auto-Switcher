import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

import { quotaSummaryDtoSchema } from "@codex-switcher/shared-ipc";
import {
  createLocalizationInstance,
  type LocalizationTranslator,
} from "@codex-switcher/localization";

import { QuotaCard } from "./quota-card.js";
import { formatQuotaValue, formatResetTime } from "./quota-format.js";

const NOW = new Date("2026-07-22T00:00:00.000Z");
const english = createLocalizationInstance("en");
const translate: LocalizationTranslator = (key, options) =>
  options === undefined ? english.t(key) : english.t(key, options);

describe("quota card formatting", () => {
  it("formats percentages and absolute capacity without inventing values", () => {
    expect(
      formatQuotaValue(
        {
          kind: "short",
          state: "available",
          usedPercent: 20,
          remainingPercent: 80,
          absolute: null,
          resetsAt: null,
          durationSeconds: null,
          observedAt: "2026-07-22T00:00:00.000Z",
          source: "response-headers",
          confidence: "exact",
        },
        translate,
        "en",
      ),
    ).toBe("80% remaining");
    expect(
      formatQuotaValue(
        {
          kind: "weekly",
          state: "available",
          usedPercent: null,
          remainingPercent: null,
          absolute: { remaining: 200, capacity: 1000, unit: "tokens" },
          resetsAt: null,
          durationSeconds: null,
          observedAt: "2026-07-22T00:00:00.000Z",
          source: "upstream",
          confidence: "estimated",
        },
        translate,
        "en",
      ),
    ).toBe("200 / 1,000 tokens");
  });

  it("formats bounded relative reset durations and invalid values safely", () => {
    expect(formatResetTime("2026-07-22T00:30:00.000Z", NOW, translate, "en")).toBe(
      "Resets in 30 min",
    );
    expect(formatResetTime("2026-07-22T03:00:00.000Z", NOW, translate, "en")).toBe(
      "Resets in 3 hr",
    );
    expect(formatResetTime("2026-07-22T00:00:00.000Z", NOW, translate, "en")).toBe("Reset due");
    expect(formatResetTime(null, NOW, translate, "en")).toBe("Reset time unknown");
    expect(formatResetTime("invalid", NOW, translate, "en")).toBe("Reset time unknown");
  });

  it("renders missing and stale snapshots explicitly without crashing", () => {
    expect(renderToStaticMarkup(createElement(QuotaCard, { quota: undefined }))).toContain(
      "No data",
    );
    const quota = quotaSummaryDtoSchema.parse({
      capturedAt: "2026-07-22T00:00:00.000Z",
      staleAfter: "2026-07-22T00:05:00.000Z",
      assessment: "stale",
      availability: "available",
      windows: [
        {
          kind: "short",
          state: "available",
          usedPercent: 20,
          remainingPercent: 80,
          absolute: null,
          resetsAt: "2026-07-22T05:00:00.000Z",
          durationSeconds: 18_000,
          observedAt: "2026-07-22T00:00:00.000Z",
          source: "response-headers",
          confidence: "exact",
        },
      ],
    });
    const stale = renderToStaticMarkup(createElement(QuotaCard, { quota }));
    expect(stale).toContain("Stale");
    expect(stale).toContain("5-hour window");
  });
});
