import { describe, expect, it } from "vitest";

import { validateReleaseMetadata } from "./metadata.js";
import { parseReleaseWorkflowMode, planReleaseWorkflow } from "./workflow-plan.js";

function metadata(mode: "fixture" | "production", publicReleaseEnabled: boolean) {
  return validateReleaseMetadata({
    schemaVersion: 1,
    mode,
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
    distribution: { unsigned: true, automaticUpdater: false, publicReleaseEnabled },
  });
}

describe("release workflow planner", () => {
  it("builds a changed normal version but never publishes fixture metadata", () => {
    expect(
      planReleaseWorkflow({
        metadata: metadata("fixture", false),
        mode: "normal",
        version: "1.1.0",
        previousVersion: "1.0.0",
      }),
    ).toMatchObject({
      remoteActions: "disabled",
      version: { shouldBuild: true, shouldPublish: false, reason: "changed" },
    });
  });

  it("enables recovery and Cask sync only for production-enabled metadata", () => {
    const production = metadata("production", true);
    expect(
      planReleaseWorkflow({
        metadata: production,
        mode: "recover-release",
        version: "1.1.0",
      }),
    ).toMatchObject({
      remoteActions: "enabled",
      version: { shouldBuild: true, shouldPublish: true, reason: "recovery" },
    });
    expect(
      planReleaseWorkflow({
        metadata: production,
        mode: "sync-cask",
        version: "1.1.0",
      }),
    ).toMatchObject({
      version: { shouldBuild: false, shouldPublish: true, reason: "sync-cask" },
    });
  });

  it("keeps manual plan mode local and rejects unknown modes", () => {
    expect(
      planReleaseWorkflow({
        metadata: metadata("fixture", false),
        mode: "plan",
        version: "1.1.0",
      }),
    ).toMatchObject({
      version: { shouldBuild: false, shouldPublish: false, reason: "manual-plan" },
    });
    expect(() => parseReleaseWorkflowMode("publish-now")).toThrow("invalid");
  });
});
