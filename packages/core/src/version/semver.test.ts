import { describe, expect, it } from "vitest";

import { compareSemVer, parsePlainSemVer } from "./semver.js";

describe("plain SemVer", () => {
  it("orders stable and prerelease versions by SemVer precedence", () => {
    expect(compareSemVer(parsePlainSemVer("1.0.0"), parsePlainSemVer("1.0.0-rc.1"))).toBe(1);
    expect(compareSemVer(parsePlainSemVer("1.2.0"), parsePlainSemVer("1.1.9"))).toBe(1);
  });

  it("rejects tags, missing parts and leading zeroes", () => {
    for (const value of ["v1.0.0", "1.0", "01.0.0"]) {
      expect(() => parsePlainSemVer(value)).toThrow("plain SemVer");
    }
  });
});
