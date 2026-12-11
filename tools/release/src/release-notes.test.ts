import { describe, expect, it } from "vitest";

import { planAssets } from "./assets.js";
import { validateReleaseMetadata } from "./metadata.js";
import { renderReleaseNotes, validateReleaseNotes } from "./release-notes.js";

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
  releaseNotes: {
    templatePath: "docs/release-notes-template.md",
    documentationPath: "docs/getting-started.md",
  },
  distribution: { unsigned: true, automaticUpdater: false, publicReleaseEnabled: false },
});

describe("release note renderer", () => {
  it("links installer assets and general Homebrew instructions without claiming a Cask version", () => {
    const template = `# \${version}
\${releaseMarker}
\${summary}
\${macosArm64Url}
\${macosX64Url}
\${windowsX64Url}
\${checksumsUrl}
\${sourceUrl}
\${ffmpegSourceUrl}
\${documentationUrl}
\${homebrewInstructionsUrl}
Unsigned first use.
\${changes}
`;
    const assets = planAssets(metadata, "1.2.3");
    const notes = renderReleaseNotes(template, metadata, assets, {
      summary: "Summary.",
      changes: "- Change.",
    });
    validateReleaseNotes(notes, metadata, assets);
    expect(notes).toContain("/releases/download/v1.2.3/codex-switcher-1.2.3-macos-arm64.dmg");
    expect(notes).not.toContain("brew install");
    expect(notes).toContain("/tree/v1.2.3");
    expect(notes).toContain("/blob/v1.2.3/docs/ffmpeg-source.md");
    expect(notes).toContain("/blob/main/docs/getting-started.md");
    expect(notes).toContain(
      "/fixture-owner/homebrew-fixture-tap#codex-multi-account-auto-switcher",
    );
    expect(notes).toContain("release-owner:com.codexswitcher.desktop");
  });

  it("rejects unresolved or incomplete templates", () => {
    const assets = planAssets(metadata, "1.2.3");
    expect(() =>
      renderReleaseNotes("${unknown}", metadata, assets, {
        summary: "Summary.",
        changes: "- Change.",
      }),
    ).toThrow("unresolved");
    expect(() => validateReleaseNotes("unsigned first use", metadata, assets)).toThrow("missing");
  });
});
