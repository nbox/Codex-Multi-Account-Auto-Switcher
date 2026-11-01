import { describe, expect, it } from "vitest";
import { deriveSessionKey } from "./session-key.js";

describe("shared transport affinity", () => {
  const headers = {
    "X-Codex-Parent-Thread-Id": "parent",
    "thread-id": "thread",
    session_id: "legacy",
  };
  it("uses prompt, parent, thread, then legacy in that order", () => {
    expect(deriveSessionKey(" prompt ", headers)).toBe("prompt");
    expect(deriveSessionKey(undefined, headers)).toBe("parent");
    expect(deriveSessionKey(undefined, { "thread-id": "thread", session_id: "legacy" })).toBe(
      "thread",
    );
    expect(deriveSessionKey(undefined, { session_id: "legacy" })).toBe("legacy");
  });
  it("ignores unbounded, multi-valued and control-bearing values", () => {
    expect(deriveSessionKey("x".repeat(257), { "thread-id": ["a", "b"] })).toBeUndefined();
    expect(deriveSessionKey("a\nb", {})).toBeUndefined();
  });
});
