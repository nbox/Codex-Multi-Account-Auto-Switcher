import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { readManualUpgradeSource } from "./release-source.js";

describe("manual-upgrade release source", () => {
  it("keeps fixture metadata disabled", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-release-source-"));
    const filePath = path.join(directory, "metadata.json");
    await writeFile(
      filePath,
      JSON.stringify({
        mode: "fixture",
        github: { owner: "fixture-owner", repository: "fixture-repository" },
        distribution: { publicReleaseEnabled: false },
      }),
    );
    await expect(readManualUpgradeSource(filePath)).resolves.toEqual({
      enabled: false,
      owner: "fixture-owner",
      repository: "fixture-repository",
    });
  });

  it("enables only validated production metadata", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-release-source-"));
    const filePath = path.join(directory, "metadata.json");
    await writeFile(
      filePath,
      JSON.stringify({
        mode: "production",
        github: { owner: "nbox", repository: "Codex-Multi-Account-Auto-Switcher" },
        homebrew: {
          tapOwner: "nbox",
          tapRepository: "homebrew-tap",
          caskSlug: "codex-multi-account-auto-switcher",
        },
        artifacts: {
          macosArm64Dmg: "app-\${version}-macos-arm64.dmg",
          macosX64Dmg: "app-\${version}-macos-x64.dmg",
          windowsX64Installer: "app-\${version}-windows-x64.exe",
        },
        distribution: { publicReleaseEnabled: true },
      }),
    );
    await expect(readManualUpgradeSource(filePath)).resolves.toEqual({
      enabled: true,
      owner: "nbox",
      repository: "Codex-Multi-Account-Auto-Switcher",
      artifacts: {
        macosArm64Dmg: "app-\${version}-macos-arm64.dmg",
        macosX64Dmg: "app-\${version}-macos-x64.dmg",
        windowsX64Installer: "app-\${version}-windows-x64.exe",
      },
      homebrew: {
        tapOwner: "nbox",
        tapRepository: "homebrew-tap",
        caskSlug: "codex-multi-account-auto-switcher",
      },
    });
  });
});
