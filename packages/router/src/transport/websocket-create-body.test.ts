import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import { collectReplayableJsonBody } from "../body/replayable-json-body.js";
import { prepareWebSocketCreateBody } from "./websocket-create-body.js";

function chunked(value: string): AsyncIterable<string> {
  const chunks: string[] = [];
  for (let offset = 0; offset < value.length; offset += 97) {
    chunks.push(value.slice(offset, offset + 97));
  }
  return Readable.from(chunks);
}

describe("large WebSocket response.create conversion", () => {
  it.each([null, "resp-anchor"])("omits only an empty response anchor (%s)", async (anchor) => {
    const source = await collectReplayableJsonBody(
      chunked(
        JSON.stringify({
          type: "response.create",
          model: "gpt-test",
          previous_response_id: anchor,
          input: [],
        }),
      ),
      { maxBytes: 4_096, memoryBytes: 64 },
    );
    const prepared = await prepareWebSocketCreateBody(source);
    try {
      const parsed = JSON.parse(await prepared.body.readText(4_096)) as Record<string, unknown>;
      expect(Object.hasOwn(parsed, "previous_response_id")).toBe(anchor !== null);
      if (anchor !== null) expect(parsed["previous_response_id"]).toBe(anchor);
    } finally {
      await prepared.body.dispose();
      await source.dispose();
    }
  });

  it("rejects conflicting duplicate anchors rather than dropping a nonempty one", async () => {
    const source = await collectReplayableJsonBody(
      chunked(
        '{"type":"response.create","model":"gpt-test","previous_response_id":"resp-a","previous_response_id":null}',
      ),
      { maxBytes: 4_096, memoryBytes: 64 },
    );
    try {
      await expect(prepareWebSocketCreateBody(source)).rejects.toThrow(
        "invalid-websocket-create-body",
      );
    } finally {
      await source.dispose();
    }
  });

  it("removes only transport members and keeps the Responses body replayable", async () => {
    const input = [{ role: "user", content: [{ type: "input_text", text: "x".repeat(8_192) }] }];
    const source = await collectReplayableJsonBody(
      chunked(
        JSON.stringify({
          type: "response.create",
          model: "gpt-test",
          prompt_cache_key: "thread-a",
          client_metadata: {
            "x-codex-window-id": "window-a",
            ignored: "secret",
          },
          background: false,
          stream: false,
          input,
        }),
      ),
      { maxBytes: 32 * 1_024, memoryBytes: 64 },
    );
    const prepared = await prepareWebSocketCreateBody(source);
    try {
      expect(prepared.clientMetadata).toEqual({
        "x-codex-window-id": "window-a",
        ignored: "secret",
      });
      expect(prepared.requestKind).toBe("ordinary-generation");
      expect(prepared.body.metadata).toMatchObject({
        model: "gpt-test",
        promptCacheKey: "thread-a",
      });
      const parsed = JSON.parse(await prepared.body.readText(32 * 1_024)) as Record<
        string,
        unknown
      >;
      expect(parsed).toMatchObject({
        model: "gpt-test",
        prompt_cache_key: "thread-a",
        stream: true,
        input,
      });
      expect(parsed).not.toHaveProperty("type");
      expect(parsed).not.toHaveProperty("client_metadata");
      expect(parsed).not.toHaveProperty("background");
    } finally {
      await prepared.body.dispose();
      await source.dispose();
    }
  });

  it("classifies an anchored background request before removing its transport flag", async () => {
    const source = await collectReplayableJsonBody(
      chunked(
        JSON.stringify({
          type: "response.create",
          model: "gpt-test",
          background: true,
          previous_response_id: "resp-anchor",
          input: [{ role: "user", content: "continue" }],
        }),
      ),
      { maxBytes: 4_096, memoryBytes: 64 },
    );
    const prepared = await prepareWebSocketCreateBody(source);
    try {
      expect(prepared.requestKind).toBe("anchored-background-continuation");
      expect(await prepared.body.readText(4_096)).not.toContain("background");
    } finally {
      await prepared.body.dispose();
      await source.dispose();
    }
  });

  it("rejects a non-create WebSocket envelope", async () => {
    const source = await collectReplayableJsonBody(
      chunked(JSON.stringify({ type: "response.cancel", input: [] })),
      { maxBytes: 4_096 },
    );
    try {
      await expect(prepareWebSocketCreateBody(source)).rejects.toThrow(
        "invalid-websocket-create-body",
      );
    } finally {
      await source.dispose();
    }
  });
});
