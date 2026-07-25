import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createChecksums, planAssets, validateAssetDirectory } from "./assets.js";
import { validateReleaseMetadata } from "./metadata.js";

const metadata = validateReleaseMetadata({
  schemaVersion: 1,
  mode: "fixture",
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
    macosArm64Dmg: "codex-switcher-${version}-macos-arm64.dmg",
    macosX64Dmg: "codex-switcher-${version}-macos-x64.dmg",
    windowsX64Installer: "codex-switcher-${version}-windows-x64-setup.exe",
    checksums: "SHA256SUMS.txt",
  },
  releaseNotes: { templatePath: "docs/release.md", documentationPath: "docs/use.md" },
  distribution: { unsigned: true, automaticUpdater: false, publicReleaseEnabled: false },
});

describe("release asset planner", () => {
  it("plans exactly three V1 assets and rejects missing or extra files", () => {
    const planned = planAssets(metadata, "0.1.0");
    expect(planned.assets.map(({ name }) => name)).toEqual([
      "codex-switcher-0.1.0-macos-arm64.dmg",
      "codex-switcher-0.1.0-macos-x64.dmg",
      "codex-switcher-0.1.0-windows-x64-setup.exe",
    ]);
    expect(() =>
      validateAssetDirectory(
        planned,
        planned.assets.map(({ name }) => name),
      ),
    ).not.toThrow();
    expect(() =>
      validateAssetDirectory(planned, [...planned.assets.map(({ name }) => name), "extra.zip"]),
    ).toThrow(/mismatch/i);
  });

  it("creates sorted SHA256SUMS content for every asset", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-release-"));
    const planned = planAssets(metadata, "0.1.0");
    for (const asset of planned.assets) {
      await writeFile(path.join(directory, asset.name), asset.name);
    }
    const checksums = await createChecksums(directory, planned);
    expect(checksums.split("\n").filter(Boolean)).toHaveLength(3);
    expect(checksums).toContain("  codex-switcher-0.1.0-macos-arm64.dmg\n");
  });
});
