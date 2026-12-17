import { describe, expect, it } from "vitest";

import {
  boundedPoolRetryInterval,
  DEFAULT_POOL_RETRY_INTERVAL_MS,
  MAX_POOL_RETRY_INTERVAL_MS,
  MIN_POOL_RETRY_INTERVAL_MS,
} from "./retry-policy.js";

describe("pool retry interval bounds", () => {
  it("uses the default when no preference is stored", () => {
    expect(boundedPoolRetryInterval(undefined)).toBe(DEFAULT_POOL_RETRY_INTERVAL_MS);
  });

  it("keeps configured values inside the user-facing range", () => {
    expect(boundedPoolRetryInterval(MIN_POOL_RETRY_INTERVAL_MS)).toBe(MIN_POOL_RETRY_INTERVAL_MS);
    expect(boundedPoolRetryInterval(MAX_POOL_RETRY_INTERVAL_MS)).toBe(MAX_POOL_RETRY_INTERVAL_MS);
    expect(boundedPoolRetryInterval(1_000)).toBe(MIN_POOL_RETRY_INTERVAL_MS);
    expect(boundedPoolRetryInterval(999_000)).toBe(MAX_POOL_RETRY_INTERVAL_MS);
  });

  it("falls back for non-integer values", () => {
    expect(boundedPoolRetryInterval(Number.NaN)).toBe(DEFAULT_POOL_RETRY_INTERVAL_MS);
    expect(boundedPoolRetryInterval(60_000.5)).toBe(DEFAULT_POOL_RETRY_INTERVAL_MS);
  });
});
