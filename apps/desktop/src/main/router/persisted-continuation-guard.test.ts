import { describe, expect, it, vi } from "vitest";
import { PersistedContinuationGuard } from "./persisted-continuation-guard.js";

const THREAD = "019f0000-0000-7000-8000-000000000001";
const TURN = "019f0000-0000-7000-8000-000000000002";
// Cross-language SHA256 vector for the existing persisted writer's canonical scope.
const OLD_SCOPE = "79bfb409722e8e0f1dee1fb9e4e38c8087f2c08a370cd4a4e05c7ceb2a7b4e59";
const metadata = (turn = TURN, thread = THREAD) =>
  JSON.stringify({ thread_id: thread, turn_id: turn });
const startup = JSON.stringify({ thread_id: THREAD, turn_id: "", request_kind: "prewarm" });

describe("legacy runtime persisted negative admission", () => {
  it("recognizes the existing writer's scope without claiming or altering it", async () => {
    const hasScope = vi.fn((scope: string) => Promise.resolve(scope === OLD_SCOPE));
    const guard = new PersistedContinuationGuard({ hasScope });
    expect(await guard.allows(metadata())).toBe(false);
    expect(hasScope).toHaveBeenCalledExactlyOnceWith(OLD_SCOPE);
    expect(await guard.allows(metadata(TURN.toUpperCase(), THREAD.toUpperCase()))).toBe(false);
    expect(await guard.allows(metadata("019f0000-0000-7000-8000-000000000004"))).toBe(true);
  });
  it.each([
    undefined,
    "null",
    "[]",
    "{}",
    "broken",
    metadata(""),
    metadata(TURN + "\n"),
    " ".repeat(8193),
  ])("fails closed for missing or malformed generation scope %s", async (value) => {
    const reader = { hasScope: vi.fn(() => Promise.resolve(false)) };
    expect(await new PersistedContinuationGuard(reader).allows(value)).toBe(false);
    expect(reader.hasScope).not.toHaveBeenCalled();
  });
  it("fails closed when the existing fence cannot be read", async () => {
    expect(
      await new PersistedContinuationGuard({
        hasScope: () => Promise.reject(new Error("unreadable")),
      }).allows(metadata()),
    ).toBe(false);
  });
  it("allows only non-generating unanchored startup with its empty-turn exception", async () => {
    const guard = new PersistedContinuationGuard({ hasScope: () => Promise.resolve(true) });
    const frame = {
      type: "response.create",
      generate: false,
      client_metadata: { "x-codex-turn-metadata": startup },
    };
    expect(await guard.allowsPrewarm(JSON.stringify(frame), {})).toBe(true);
    expect(await guard.allows(startup)).toBe(false);
    expect(await guard.allowsPrewarm(JSON.stringify({ ...frame, generate: true }), {})).toBe(false);
    expect(
      await guard.allowsPrewarm(JSON.stringify({ ...frame, previous_response_id: "resp_old" }), {}),
    ).toBe(false);
  });
  it("uses per-frame scope over upgrade scope and rejects ambiguous frame metadata", async () => {
    const guard = new PersistedContinuationGuard({
      hasScope: (scope) => Promise.resolve(scope === OLD_SCOPE),
    });
    const headers = { "x-codex-turn-metadata": metadata("019f0000-0000-7000-8000-000000000004") };
    const frame = {
      type: "response.create",
      generate: false,
      client_metadata: { "x-codex-turn-metadata": metadata() },
    };
    expect(await guard.allowsPrewarm(JSON.stringify(frame), headers)).toBe(false);
    expect(
      await guard.allowsPrewarm(
        JSON.stringify({
          ...frame,
          client_metadata: { ...frame.client_metadata, "X-Codex-Turn-Metadata": startup },
        }),
        headers,
      ),
    ).toBe(false);
  });
});
