import { describe, expect, it } from "vitest";

import {
  CODEX_SWITCHER_ONE_RUN_HEADER,
  OneRunAccountPinRegistry,
  createOneRunAccountPinConfigArguments,
  parseOneRunAccountPinDeepLink,
} from "./account-pin-launcher.js";

const ACCOUNT_A = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_B = "22222222-2222-4222-8222-222222222222";
const LAUNCH_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LAUNCH_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RUN_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RUN_B = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function ids(...values: string[]): () => string {
  let index = 0;
  return () => values[index++] ?? "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
}

describe("OneRunAccountPinRegistry", () => {
  it("issues one deep link, claims one run and releases its in-memory pin", () => {
    const registry = new OneRunAccountPinRegistry({
      now: () => 1_000,
      randomId: ids(LAUNCH_A, RUN_A),
    });

    const grant = registry.issue(ACCOUNT_A);
    expect(grant).toEqual({
      launchId: LAUNCH_A,
      accountId: ACCOUNT_A,
      deepLink: `codex-switcher://launch/codex?account_id=${ACCOUNT_A}&launch_id=${LAUNCH_A}`,
      expiresAt: 301_000,
    });
    expect(parseOneRunAccountPinDeepLink(grant.deepLink)).toEqual({
      launchId: LAUNCH_A,
      accountId: ACCOUNT_A,
    });

    const lease = registry.claim(grant.deepLink);
    expect(lease).toMatchObject({ runToken: RUN_A, accountId: ACCOUNT_A, expiresAt: 86_401_000 });
    expect(registry.resolve(RUN_A)).toBe(ACCOUNT_A);
    lease.release();
    lease.release();
    expect(registry.resolve(RUN_A)).toBeNull();
  });

  it("consumes a pending deep link exactly once", () => {
    const registry = new OneRunAccountPinRegistry({
      randomId: ids(LAUNCH_A, RUN_A),
    });
    const grant = registry.issue(ACCOUNT_A);
    const lease = registry.claim(grant.deepLink);

    expect(() => registry.claim(grant.deepLink)).toThrow("unknown or has already been consumed");
    lease.release();
  });

  it("expires both unclaimed links and active runs", () => {
    let now = 1_000;
    const registry = new OneRunAccountPinRegistry({
      pendingTtlMs: 1_000,
      runTtlMs: 2_000,
      now: () => now,
      randomId: ids(LAUNCH_A, LAUNCH_B, RUN_A),
    });
    const expired = registry.issue(ACCOUNT_A);
    now = 2_000;
    expect(() => registry.claim(expired.deepLink)).toThrow("expired");

    const current = registry.issue(ACCOUNT_A);
    const lease = registry.claim(current.deepLink);
    expect(registry.resolve(lease.runToken)).toBe(ACCOUNT_A);
    now = 4_000;
    expect(registry.resolve(lease.runToken)).toBeNull();
  });

  it("does not consume a valid grant when a tampered account ID is presented", () => {
    const registry = new OneRunAccountPinRegistry({ randomId: ids(LAUNCH_A, RUN_A) });
    const grant = registry.issue(ACCOUNT_A);
    const tampered = grant.deepLink.replace(ACCOUNT_A, ACCOUNT_B);

    expect(() => registry.claim(tampered)).toThrow("does not match");
    const lease = registry.claim(grant.deepLink);
    expect(lease.accountId).toBe(ACCOUNT_A);
    lease.release();
  });

  it("bounds pending and active capacity, then reuses space after release", () => {
    const registry = new OneRunAccountPinRegistry({
      capacity: 1,
      randomId: ids(LAUNCH_A, RUN_A, LAUNCH_B, RUN_B),
    });
    const first = registry.issue(ACCOUNT_A);
    expect(() => registry.issue(ACCOUNT_B)).toThrow("Too many");
    const lease = registry.claim(first.deepLink);
    expect(() => registry.issue(ACCOUNT_B)).toThrow("Too many");
    lease.release();
    expect(registry.issue(ACCOUNT_B).accountId).toBe(ACCOUNT_B);
  });

  it("rejects non-canonical account IDs and malformed or ambiguous deep links", () => {
    const registry = new OneRunAccountPinRegistry();
    expect(() => registry.issue("account-1")).toThrow("canonical");

    for (const deepLink of [
      "https://launch/codex?account_id=11111111-1111-4111-8111-111111111111&launch_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "codex-switcher://other/codex?account_id=11111111-1111-4111-8111-111111111111&launch_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "codex-switcher://launch/other?account_id=11111111-1111-4111-8111-111111111111&launch_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "codex-switcher://launch/codex?account_id=11111111-1111-4111-8111-111111111111&account_id=22222222-2222-4222-8222-222222222222&launch_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "codex-switcher://launch/codex?account_id=11111111-1111-4111-8111-111111111111&launch_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa&extra=true",
      "codex-switcher://launch/codex?account_id=11111111-1111-4111-8111-111111111111&launch_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa#fragment",
    ]) {
      expect(() => parseOneRunAccountPinDeepLink(deepLink)).toThrow();
    }
  });

  it("creates an argument-safe one-run provider override without an account ID", () => {
    const argumentsList = createOneRunAccountPinConfigArguments(RUN_A);
    expect(argumentsList).toEqual([
      "-c",
      `model_providers.codex-switcher.http_headers.${CODEX_SWITCHER_ONE_RUN_HEADER}="${RUN_A}"`,
    ]);
    expect(argumentsList).not.toContain(ACCOUNT_A);
    expect(() => createOneRunAccountPinConfigArguments("not-a-token")).toThrow("canonical");
  });

  it("rejects unsafe registry bounds", () => {
    expect(() => new OneRunAccountPinRegistry({ capacity: 0 })).toThrow("capacity");
    expect(() => new OneRunAccountPinRegistry({ pendingTtlMs: 999 })).toThrow("pendingTtlMs");
    expect(() => new OneRunAccountPinRegistry({ runTtlMs: 48 * 60 * 60_000 + 1 })).toThrow(
      "runTtlMs",
    );
  });
});
