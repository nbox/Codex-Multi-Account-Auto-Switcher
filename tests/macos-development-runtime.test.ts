import path from "node:path";

import { describe, expect, it } from "vitest";

import { resolveMacosDevelopmentCacheDirectory } from "../scripts/prepare-macos-development-runtime.mjs";

describe("macOS development runtime cache", () => {
  it("uses a stable cache location outside the source checkout", () => {
    expect(
      resolveMacosDevelopmentCacheDirectory({
        environment: {},
        homeDirectory: "/Users/example",
      }),
    ).toBe(path.join("/Users/example", "Library", "Caches", "Codex Switcher", "Development"));
  });

  it("accepts only an explicit absolute cache override", () => {
    expect(
      resolveMacosDevelopmentCacheDirectory({
        environment: { CODEX_SWITCHER_DEVELOPMENT_CACHE_DIRECTORY: "/private/tmp/switcher" },
        homeDirectory: "/Users/example",
      }),
    ).toBe("/private/tmp/switcher");
    expect(() =>
      resolveMacosDevelopmentCacheDirectory({
        environment: { CODEX_SWITCHER_DEVELOPMENT_CACHE_DIRECTORY: "relative" },
        homeDirectory: "/Users/example",
      }),
    ).toThrow("must be an absolute path");
  });
});
