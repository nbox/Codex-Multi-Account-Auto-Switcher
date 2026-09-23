import { describe, expect, it } from "vitest";

import { isSafeUpstreamRequestHeader } from "./request-headers.js";

describe("isSafeUpstreamRequestHeader", () => {
  it("keeps only the exact native Codex request fingerprint allowlist", () => {
    for (const name of [
      "originator",
      "session_id",
      "user-agent",
      "version",
      "x-client-request-id",
      "x-codex-image-turn-id",
      "x-codex-routing-hint",
      "x-codex-turn-metadata",
      "x-oai-attestation",
      "x-openai-client-os",
      "x-openai-internal-codex-residency",
      "x-openai-internal-codex-responses-lite",
      "x-openai-memgen-request",
      "x-openai-product-sku",
      "x-responsesapi-include-timing-metrics",
    ]) {
      expect(isSafeUpstreamRequestHeader(name)).toBe(true);
    }
    for (const name of [
      "authorization",
      "chatgpt-account-id",
      "cookie",
      "experimental_bearer_token",
      "x-codex-switcher-client-token",
      "x-forwarded-for",
    ]) {
      expect(isSafeUpstreamRequestHeader(name)).toBe(false);
    }
  });
});
