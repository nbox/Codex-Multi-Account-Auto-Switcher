import { accountId } from "@codex-switcher/core";
import { describe, expect, it } from "vitest";

import { buildAccountUpstreamHeaders } from "./account-upstream-headers.js";

const REQUEST = {
  accountId: accountId("00000000-0000-4000-8000-000000000701"),
  providerAccountId: "provider-account",
  accessToken: "selected-account-token",
} as const;

describe("buildAccountUpstreamHeaders", () => {
  it("normalizes a WebSocket beta header for HTTP egress", () => {
    const headers = buildAccountUpstreamHeaders(
      {
        ...REQUEST,
        headers: {
          "openai-beta": "responses_websockets=2026-02-06, custom=v1",
        },
      },
      "http",
    );

    expect(headers.get("openai-beta")).toBe("custom=v1, responses=experimental");
  });

  it("preserves the native WebSocket beta only on WebSocket egress", () => {
    const headers = buildAccountUpstreamHeaders(
      {
        ...REQUEST,
        headers: { "openai-beta": "responses=experimental" },
      },
      "websocket",
    );

    expect(headers.get("openai-beta")).toBe("responses_websockets=2026-02-06");
  });
});
