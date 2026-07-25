import { describe, expect, it } from "vitest";

import { planVersionChange } from "./version-change.js";

describe("release version-change planner", () => {
  it("skips unchanged versions before build", () => {
    expect(
      planVersionChange({
        currentVersion: "0.1.0",
        previousVersion: "0.1.0",
        beforeAvailable: true,
      }),
    ).toMatchObject({ shouldBuild: false, shouldPublish: false, reason: "unchanged" });
  });

  it("plans a changed version without enabling publication", () => {
    expect(
      planVersionChange({
        currentVersion: "0.1.1",
        previousVersion: "0.1.0",
        beforeAvailable: true,
      }),
    ).toMatchObject({ shouldBuild: true, shouldPublish: false, tag: "v0.1.1" });
  });

  it("fails closed when the push before value is unavailable", () => {
    expect(planVersionChange({ currentVersion: "0.1.1", beforeAvailable: false })).toMatchObject({
      shouldBuild: false,
      reason: "before-unavailable",
    });
  });

  it("rejects downgrades and build-only changes", () => {
    expect(() =>
      planVersionChange({
        currentVersion: "0.9.9",
        previousVersion: "1.0.0",
        beforeAvailable: true,
      }),
    ).toThrow("increase SemVer precedence");
    expect(() =>
      planVersionChange({
        currentVersion: "1.0.0+second",
        previousVersion: "1.0.0+first",
        beforeAvailable: true,
      }),
    ).toThrow("increase SemVer precedence");
  });
});
