import { describe, expect, it } from "vitest";

import { compareSemVer, parsePlainSemVer } from "./semver.js";

describe("release SemVer", () => {
  it("accepts plain SemVer and rejects tag-shaped values", () => {
    expect(parsePlainSemVer("0.1.0").value).toBe("0.1.0");
    expect(parsePlainSemVer("1.2.3-rc.1+build.4").prerelease).toEqual(["rc", "1"]);
    expect(() => parsePlainSemVer("v1.2.3")).toThrow();
    expect(() => parsePlainSemVer("01.2.3")).toThrow();
  });

  it("compares release and prerelease versions deterministically", () => {
    expect(
      compareSemVer(parsePlainSemVer("1.0.0"), parsePlainSemVer("1.0.0-rc.1")),
    ).toBeGreaterThan(0);
    expect(
      compareSemVer(parsePlainSemVer("1.0.0-rc.2"), parsePlainSemVer("1.0.0-rc.10")),
    ).toBeLessThan(0);
  });
});
