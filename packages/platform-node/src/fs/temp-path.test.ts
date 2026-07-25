import path from "node:path";

import { describe, expect, it } from "vitest";

import { tempFileNonce, tempPathFor, type TempPathRuntime } from "./temp-path.js";

function runtime(bytes: readonly number[] = [0xde, 0xad, 0xbe, 0xef]): TempPathRuntime {
  return {
    processId: 42,
    now: () => 1_721_526_400_000,
    randomBytes: () => Uint8Array.from(bytes),
  };
}

describe("temporary file paths", () => {
  it("uses process, time, and a cryptographic four-byte suffix", () => {
    expect(tempFileNonce(runtime())).toBe("42.1721526400000.deadbeef");
  });

  it.each([
    "/data/credentials.vault",
    String.raw`C:\Users\alice\AppData\Roaming\credentials.vault`,
  ])("keeps the staging file next to %s with a trailing .tmp suffix", (target) => {
    const temporary = tempPathFor(target, runtime());

    expect(temporary).toBe(`${target}.42.1721526400000.deadbeef.tmp`);
    expect(path.dirname(temporary)).toBe(path.dirname(target));
    expect(temporary.endsWith(".tmp")).toBe(true);
  });

  it("rejects a random source that violates the four-byte contract", () => {
    expect(() => tempFileNonce(runtime([1, 2, 3]))).toThrow("exactly 4 bytes");
  });

  it("does not collide across rapid calls to the system CSPRNG", () => {
    const paths = new Set<string>();
    for (let index = 0; index < 200; index += 1) {
      paths.add(tempPathFor("/data/credentials.vault"));
    }
    expect(paths.size).toBe(200);
  });
});
