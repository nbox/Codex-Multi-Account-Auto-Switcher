import { describe, expect, it } from "vitest";

import { isSafeUpstreamResponseHeader } from "./response-headers.js";

describe("safe upstream response headers", () => {
  it("allows only bounded transport and Codex quota header names", () => {
    for (const name of [
      "content-type",
      "retry-after",
      "x-codex-imagegen-request-id",
      "x-request-id",
      "x-codex-turn-state",
      "X-Codex-Primary-Used-Percent",
      "x-codex-secondary-reset-at",
      "x-codex-additional-comparability-key",
      "x-codex-plan-type",
      "x-codex-active-limit",
      "x-codex-credits-has-credits",
      "x-codex-credits-unlimited",
      "x-codex-credits-balance",
    ]) {
      expect(isSafeUpstreamResponseHeader(name)).toBe(true);
    }
    for (const name of [
      "authorization",
      "set-cookie",
      "x-codex-secret",
      "x-codex-primary-unknown",
      "x-unrelated",
    ]) {
      expect(isSafeUpstreamResponseHeader(name)).toBe(false);
    }
  });
});
