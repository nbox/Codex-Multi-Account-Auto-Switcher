import { describe, expect, it } from "vitest";

import { parseRetryAfterBodyMs, parseRetryAfterHeaderMs } from "./retry-after.js";

const NOW = Date.parse("2026-07-22T00:00:00.000Z");

describe("quota retry-after parsing", () => {
  it("parses milliseconds, seconds, and future HTTP dates", () => {
    expect(parseRetryAfterHeaderMs(new Headers({ "retry-after-ms": "1500" }), NOW)).toBe(1_500);
    expect(parseRetryAfterHeaderMs(new Headers({ "retry-after": "2" }), NOW)).toBe(2_000);
    expect(
      parseRetryAfterHeaderMs(new Headers({ "retry-after": "Wed, 22 Jul 2026 00:00:03 GMT" }), NOW),
    ).toBe(3_000);
  });

  it("prefers the explicit milliseconds header and falls back safely", () => {
    expect(
      parseRetryAfterHeaderMs(new Headers({ "retry-after-ms": "1500", "retry-after": "3" }), NOW),
    ).toBe(1_500);
    expect(parseRetryAfterHeaderMs(new Headers({ "retry-after-ms": "bad" }), NOW)).toBeNull();
  });

  it("rejects stale, negative, partial, fractional, and unbounded forms", () => {
    expect(parseRetryAfterHeaderMs(new Headers({ "retry-after": "-1" }), NOW)).toBeNull();
    expect(parseRetryAfterHeaderMs(new Headers({ "retry-after": "2seconds" }), NOW)).toBeNull();
    expect(parseRetryAfterHeaderMs(new Headers({ "retry-after": "1.5" }), NOW)).toBeNull();
    expect(
      parseRetryAfterHeaderMs(new Headers({ "retry-after": "Tue, 21 Jul 2026 23:59:59 GMT" }), NOW),
    ).toBeNull();
    expect(parseRetryAfterHeaderMs(new Headers({ "retry-after": "999999999" }), NOW)).toBeNull();
  });

  it("parses JSON milliseconds, seconds, and epoch reset fields", () => {
    expect(parseRetryAfterBodyMs('{"error":{"retry_after_ms":1500}}', NOW)).toBe(1_500);
    expect(parseRetryAfterBodyMs('{"error":{"retry_after":2}}', NOW)).toBe(2_000);
    expect(
      parseRetryAfterBodyMs(`{"error":{"resets_at":${Math.floor((NOW + 3_000) / 1_000)}}}`, NOW),
    ).toBe(3_000);
    expect(parseRetryAfterBodyMs(`{"error":{"reset_at":${NOW + 4_000}}}`, NOW)).toBe(4_000);
  });

  it("keeps malformed or unknown JSON shapes unknown", () => {
    expect(parseRetryAfterBodyMs("not-json", NOW)).toBeNull();
    expect(parseRetryAfterBodyMs("{}", NOW)).toBeNull();
    expect(parseRetryAfterBodyMs('{"error":{"retry_after":"1second"}}', NOW)).toBeNull();
    expect(parseRetryAfterBodyMs('{"error":{"resets_at":0}}', NOW)).toBeNull();
    expect(parseRetryAfterBodyMs('{"error":{"retry_after":999999999}}', NOW)).toBeNull();
  });
});
