import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { validateReleaseMetadata } from "./metadata.js";

const root = path.resolve(import.meta.dirname, "../../..");

function metadata(mode: "fixture" | "production", publicReleaseEnabled: boolean) {
  return {
    schemaVersion: 1,
    mode,
    github: { owner: "fixture-owner", repository: "fixture-repository", defaultBranch: "main" },
    homebrew: {
      tapOwner: "fixture-owner",
      tapRepository: "fixture-homebrew-tap",
      tapBranch: "main",
      caskSlug: "codex-switcher",
    },
    product: {
      productName: "Codex Switcher",
      applicationId: "com.codexswitcher.desktop",
      bundleName: "Codex Switcher",
      executableName: "codex-switcher",
    },
    version: { manifestPath: "apps/desktop/package.json", tagPrefix: "v" },
    artifacts: {
      macosArm64Dmg: "codex-${version}-arm64.dmg",
      macosX64Dmg: "codex-${version}-x64.dmg",
      windowsX64Installer: "codex-${version}-x64.exe",
      checksums: "SHA256SUMS.txt",
    },
    releaseNotes: { templatePath: "docs/release.md", documentationPath: "docs/use.md" },
    distribution: { unsigned: true, automaticUpdater: false, publicReleaseEnabled },
  };
}

describe("release metadata", () => {
  it("validates the public repository and its canonical casing", async () => {
    const canonical = validateReleaseMetadata(
      JSON.parse(await readFile(path.join(root, "release-metadata.json"), "utf8")) as unknown,
    );
    expect(canonical.mode).toBe("production");
    expect(canonical.github).toEqual({
      owner: "nbox",
      repository: "Codex-Multi-Account-Auto-Switcher",
      defaultBranch: "main",
    });
    expect(canonical.distribution).toMatchObject({ unsigned: true, automaticUpdater: false });
    expect(typeof canonical.distribution.publicReleaseEnabled).toBe("boolean");
    expect(canonical.product.applicationId).toBe("com.codexswitcher.desktop");
  });

  it.each([
    { mode: "fixture" as const, publicReleaseEnabled: false },
    { mode: "production" as const, publicReleaseEnabled: false },
    { mode: "production" as const, publicReleaseEnabled: true },
  ])("accepts $mode metadata with publication=$publicReleaseEnabled", (input) => {
    const validated = validateReleaseMetadata(metadata(input.mode, input.publicReleaseEnabled));
    expect(validated.mode).toBe(input.mode);
    expect(validated.distribution).toEqual({
      unsigned: true,
      automaticUpdater: false,
      publicReleaseEnabled: input.publicReleaseEnabled,
    });
  });

  it("rejects a fixture that enables public publication", () => {
    expect(() => validateReleaseMetadata(metadata("fixture", true))).toThrow(/fixture metadata/i);
  });

  it.each(["fixture", "production"] as const)(
    "retains unsigned and no-automatic-updater policy for %s mode",
    (mode) => {
      const input = metadata(mode, false);
      expect(() =>
        validateReleaseMetadata({
          ...input,
          distribution: { ...input.distribution, unsigned: false },
        }),
      ).toThrow("distribution.unsigned must be true");
      expect(() =>
        validateReleaseMetadata({
          ...input,
          distribution: { ...input.distribution, automaticUpdater: true },
        }),
      ).toThrow("distribution.automaticUpdater must be false");
    },
  );

  it.each(["fixture", "production"] as const)(
    "requires an explicit boolean publication setting for %s mode",
    (mode) => {
      const input = metadata(mode, false);
      expect(() =>
        validateReleaseMetadata({
          ...input,
          distribution: { ...input.distribution, publicReleaseEnabled: "true" },
        }),
      ).toThrow("distribution.publicReleaseEnabled must be boolean");
    },
  );

  it("rejects an unrecognized release mode", () => {
    expect(() =>
      validateReleaseMetadata({ ...metadata("fixture", false), mode: "preview" }),
    ).toThrow("metadata mode is invalid");
  });
});
