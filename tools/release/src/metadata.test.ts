import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { validateReleaseMetadata } from "./metadata.js";

const root = path.resolve(import.meta.dirname, "../../..");

describe("release metadata", () => {
  it("validates the explicit local fixture without enabling publication", async () => {
    const metadata = validateReleaseMetadata(
      JSON.parse(await readFile(path.join(root, "release-metadata.json"), "utf8")) as unknown,
    );
    expect(metadata.mode).toBe("fixture");
    expect(metadata.distribution.publicReleaseEnabled).toBe(false);
    expect(metadata.product.applicationId).toBe("com.codexswitcher.desktop");
  });

  it("rejects a fixture that enables public publication", () => {
    expect(() =>
      validateReleaseMetadata({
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
          macosArm64Dmg: "codex-${version}-arm64.dmg",
          macosX64Dmg: "codex-${version}-x64.dmg",
          windowsX64Installer: "codex-${version}-x64.exe",
          checksums: "SHA256SUMS.txt",
        },
        releaseNotes: { templatePath: "docs/release.md", documentationPath: "docs/use.md" },
        distribution: { unsigned: true, automaticUpdater: false, publicReleaseEnabled: true },
      }),
    ).toThrow(/fixture metadata/i);
  });
});
