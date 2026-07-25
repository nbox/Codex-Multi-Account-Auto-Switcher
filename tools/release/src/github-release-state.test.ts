import { describe, expect, it } from "vitest";

import { releaseRecordsFromGitHub } from "./github-release-state.js";
import { validateReleaseMetadata } from "./metadata.js";
import { releaseOwnershipMarker } from "./release-notes.js";

const metadata = validateReleaseMetadata({
  schemaVersion: 1,
  mode: "fixture",
  github: { owner: "fixture-owner", repository: "fixture-repository", defaultBranch: "main" },
  homebrew: {
    tapOwner: "fixture-owner",
    tapRepository: "homebrew-fixture-tap",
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
  releaseNotes: { templatePath: "notes.md", documentationPath: "docs/use.md" },
  distribution: { unsigned: true, automaticUpdater: false, publicReleaseEnabled: false },
});

const expectedAssets = [
  "codex-switcher-1.0.0-macos-arm64.dmg",
  "codex-switcher-1.0.0-macos-x64.dmg",
  "codex-switcher-1.0.0-windows-x64-setup.exe",
  "SHA256SUMS.txt",
].map((name) => ({ name }));

describe("GitHub Release state adapter", () => {
  it("recognizes one exact product-owned release", () => {
    const release = {
      tag_name: "v1.0.0",
      draft: true,
      prerelease: false,
      name: "Codex Switcher 1.0.0",
      body: releaseOwnershipMarker(metadata),
      assets: expectedAssets,
    };
    expect(
      releaseRecordsFromGitHub({
        metadata,
        version: "1.0.0",
        tagCommitMatches: true,
        releases: [[release]],
      }),
    ).toEqual([
      {
        tag: "v1.0.0",
        state: "draft",
        productOwned: true,
        tagCommitMatches: true,
        assets: "matching",
      },
    ]);
  });

  it("marks foreign identities, extras, and partial sets conservatively", () => {
    const [foreign, conflicting, repairable] = releaseRecordsFromGitHub({
      metadata,
      version: "1.0.0",
      tagCommitMatches: false,
      releases: [
        {
          tag_name: "v1.0.0",
          draft: true,
          prerelease: false,
          name: "Foreign release",
          body: "",
          assets: [],
        },
        {
          tag_name: "v1.0.0",
          draft: false,
          prerelease: false,
          name: "Codex Switcher 1.0.0",
          body: releaseOwnershipMarker(metadata),
          assets: [...expectedAssets, { name: "unexpected.zip" }],
        },
        {
          tag_name: "v1.0.0",
          draft: true,
          prerelease: false,
          name: "Codex Switcher 1.0.0",
          body: releaseOwnershipMarker(metadata),
          assets: expectedAssets.slice(0, 2),
        },
      ],
    });
    expect(foreign).toMatchObject({ productOwned: false, assets: "repairable" });
    expect(conflicting).toMatchObject({ assets: "conflicting" });
    expect(repairable).toMatchObject({ assets: "repairable", tagCommitMatches: false });
  });

  it("rejects malformed GitHub payloads", () => {
    expect(() =>
      releaseRecordsFromGitHub({
        metadata,
        version: "1.0.0",
        tagCommitMatches: true,
        releases: [{ tag_name: "v1.0.0" }],
      }),
    ).toThrow();
  });
});
