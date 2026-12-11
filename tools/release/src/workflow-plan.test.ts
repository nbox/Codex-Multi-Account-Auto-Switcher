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
  const publicationPolicies = [
    { mode: "fixture" as const, publicReleaseEnabled: false, shouldPublish: false },
    { mode: "production" as const, publicReleaseEnabled: false, shouldPublish: false },
    { mode: "production" as const, publicReleaseEnabled: true, shouldPublish: true },
  ];

  it.each(publicationPolicies)(
    "builds a changed version for $mode/publication=$publicReleaseEnabled with explicit publication gates",
    (input) => {
      expect(
        planReleaseWorkflow({
          metadata: metadata(input.mode, input.publicReleaseEnabled),
          mode: "normal",
          version: "1.1.0",
          previousVersion: "1.0.0",
        }),
      ).toMatchObject({
        remoteActions: input.shouldPublish ? "enabled" : "disabled",
        version: { shouldBuild: true, shouldPublish: input.shouldPublish, reason: "changed" },
      });
    },
  );

  it.each(publicationPolicies)(
    "never builds or publishes without a previous version for $mode/publication=$publicReleaseEnabled",
    (input) => {
      expect(
        planReleaseWorkflow({
          metadata: metadata(input.mode, input.publicReleaseEnabled),
          mode: "normal",
          version: "1.1.0",
        }),
      ).toMatchObject({
        version: { shouldBuild: false, shouldPublish: false, reason: "before-unavailable" },
      });
    },
  );

  it.each(publicationPolicies)(
    "never publishes unchanged versions for $mode/publication=$publicReleaseEnabled",
    (input) => {
      expect(
        planReleaseWorkflow({
          metadata: metadata(input.mode, input.publicReleaseEnabled),
          mode: "normal",
          version: "1.1.0",
          previousVersion: "1.1.0",
        }),
      ).toMatchObject({
        version: { shouldBuild: false, shouldPublish: false, reason: "unchanged" },
      });
    },
  );

  it.each(publicationPolicies)(
    "plans an explicit pre-tag retry for $mode/publication=$publicReleaseEnabled",
    (input) => {
      expect(parseReleaseWorkflowMode("retry-unpublished")).toBe("retry-unpublished");
      expect(
        planReleaseWorkflow({
          metadata: metadata(input.mode, input.publicReleaseEnabled),
          mode: "retry-unpublished",
          version: "1.1.0",
          previousVersion: "1.1.0",
        }),
      ).toMatchObject({
        version: {
          shouldBuild: true,
          shouldPublish: input.shouldPublish,
          reason: "retry-unpublished",
        },
      });
    },
  );

  it.each(publicationPolicies)(
    "rejects version downgrades for $mode/publication=$publicReleaseEnabled",
    (input) => {
      expect(() =>
        planReleaseWorkflow({
          metadata: metadata(input.mode, input.publicReleaseEnabled),
          mode: "normal",
          version: "1.0.0",
          previousVersion: "1.1.0",
        }),
      ).toThrow("increase SemVer precedence");
    },
  );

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

  it.each(publicationPolicies.filter((policy) => !policy.shouldPublish))(
    "keeps recovery and Cask sync local for $mode/publication=$publicReleaseEnabled",
    (input) => {
      const disabled = metadata(input.mode, input.publicReleaseEnabled);
      expect(
        planReleaseWorkflow({ metadata: disabled, mode: "recover-release", version: "1.1.0" }),
      ).toMatchObject({
        remoteActions: "disabled",
        version: { shouldBuild: true, shouldPublish: false, reason: "recovery" },
      });
      expect(
        planReleaseWorkflow({ metadata: disabled, mode: "sync-cask", version: "1.1.0" }),
      ).toMatchObject({
        remoteActions: "disabled",
        version: { shouldBuild: false, shouldPublish: false, reason: "sync-cask" },
      });
    },
  );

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
