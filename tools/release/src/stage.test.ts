import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { planAssets } from "./assets.js";
import { stageReleaseAssets } from "./stage.js";
import type { ReleaseMetadata } from "./types.js";

const metadata: ReleaseMetadata = {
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
    applicationId: "com.example.switcher",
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
};

function unsignedPe(machine: number): Buffer {
  const buffer = Buffer.alloc(512);
  buffer.writeUInt16LE(0x5a4d, 0);
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.writeUInt32LE(0x0000_4550, 0x80);
  buffer.writeUInt16LE(machine, 0x84);
  buffer.writeUInt16LE(240, 0x94);
  buffer.writeUInt16LE(0x020b, 0x98);
  return buffer;
}

describe("release asset staging", () => {
  it("copies only the exact public set and generates deterministic checksums", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-stage-"));
    const inputDirectory = path.join(root, "input");
    const outputDirectory = path.join(root, "output", "0.1.0");
    const windowsApplicationPath = path.join(root, "codex-switcher.exe");
    await mkdir(inputDirectory);
    const planned = planAssets(metadata, "0.1.0");
    for (const asset of planned.assets) {
      await writeFile(
        path.join(inputDirectory, asset.name),
        asset.kind === "windows-x64" ? unsignedPe(0x014c) : Buffer.from(asset.kind),
      );
    }
    await writeFile(windowsApplicationPath, unsignedPe(0x8664));

    const staged = await stageReleaseAssets({
      metadata,
      version: "0.1.0",
      inputDirectory,
      outputDirectory,
      windowsApplicationPath,
    });

    expect(staged.assetNames).toHaveLength(3);
    expect(Object.keys(staged.checksums)).toHaveLength(3);
    const checksums = await readFile(path.join(outputDirectory, "SHA256SUMS.txt"), "utf8");
    expect(checksums).toContain("codex-switcher-0.1.0-macos-arm64.dmg");
    expect(checksums).toContain("codex-switcher-0.1.0-windows-x64-setup.exe");
  });

  it("rejects a non-AMD64 packaged application", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-stage-"));
    const inputDirectory = path.join(root, "input");
    const outputDirectory = path.join(root, "output");
    const windowsApplicationPath = path.join(root, "codex-switcher.exe");
    await mkdir(inputDirectory);
    for (const asset of planAssets(metadata, "0.1.0").assets) {
      await writeFile(
        path.join(inputDirectory, asset.name),
        asset.kind === "windows-x64" ? unsignedPe(0x014c) : Buffer.from(asset.kind),
      );
    }
    await writeFile(windowsApplicationPath, unsignedPe(0x014c));

    await expect(
      stageReleaseAssets({
        metadata,
        version: "0.1.0",
        inputDirectory,
        outputDirectory,
        windowsApplicationPath,
      }),
    ).rejects.toThrow("not AMD64");
  });
});
