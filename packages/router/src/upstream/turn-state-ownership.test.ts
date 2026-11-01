import { accountId } from "@codex-switcher/core";
import { describe, expect, it } from "vitest";
import { TurnStateOwnership } from "./turn-state-ownership.js";
const A = accountId("11111111-1111-4111-8111-111111111111");
const B = accountId("22222222-2222-4222-8222-222222222222");
describe("bounded turn-state ownership evidence", () => {
  it("preserves known same-owner state but drops unknown or another owner's token", () => {
    const owners = new TurnStateOwnership();
    const headers = { "X-Codex-Turn-State": "opaque", accept: "text/event-stream" };
    expect(owners.filter(headers, A)).toEqual({ accept: "text/event-stream" });
    owners.rememberHeaders(headers, A);
    expect(owners.filter(headers, A)).toBe(headers);
    expect(owners.filter(headers, B)).toEqual({ accept: "text/event-stream" });
  });
  it("evicts old evidence conservatively without retaining raw state", () => {
    const owners = new TurnStateOwnership();
    for (let i = 0; i <= 512; i++) owners.remember(`state-${i}`, A);
    expect(owners.allows({ "x-codex-turn-state": "state-0" }, A)).toBe(false);
    expect(owners.allows({ "x-codex-turn-state": "state-512" }, A)).toBe(true);
    expect(JSON.stringify(owners)).not.toContain("state-");
  });
});
