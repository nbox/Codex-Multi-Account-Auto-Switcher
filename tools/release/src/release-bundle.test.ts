import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createChecksums, planAssets } from "./assets.js";
import { validateReleaseMetadata } from "./metadata.js";
import { parseChecksumManifest, prepareReleaseBundle } from "./release-bundle.js";

const temporaryDirectories: string[] = [];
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
    templatePath: "notes.md",
    documentationPath: "docs/getting-started.md",
  },
  distribution: { unsigned: true, automaticUpdater: false, publicReleaseEnabled: false },
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("prepared release bundle", () => {
  it("verifies staged bytes and only renders a Cask when explicitly requested", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-release-bundle-"));
    temporaryDirectories.push(root);
    const staged = path.join(root, "staged");
    await mkdir(staged);
    const assets = planAssets(metadata, "1.2.3");
    await Promise.all(
      assets.assets.map(({ name, kind }) => writeFile(path.join(staged, name), kind, "utf8")),
    );
    await writeFile(
      path.join(staged, assets.checksumsName),
      await createChecksums(staged, assets),
      "utf8",
    );
    const templatePath = path.join(root, "notes.md");
    await writeFile(
      templatePath,
      `# \${version}
\${releaseMarker}
\${summary}
\${macosArm64Url}
\${macosX64Url}
\${windowsX64Url}
\${checksumsUrl}
\${documentationUrl}
Unsigned first use.
\${changes}
`,
      "utf8",
    );

    const input = {
      metadata,
      version: "1.2.3",
      stagedDirectory: staged,
      outputDirectory: path.join(root, "prepared"),
      templatePath,
    };
    const result = await prepareReleaseBundle(input);

    const notes = await readFile(result.releaseNotesPath, "utf8");
    expect(notes).toContain("Unsigned");
    expect(notes).toContain("/blob/v1.2.3/CHANGELOG.md");
    expect(notes).not.toContain("brew install");
    expect(result.caskPath).toBeUndefined();
    expect(
      await readFile(path.join(result.outputDirectory, "release-plan.json"), "utf8"),
    ).not.toContain('"cask"');
    expect(Object.keys(result.hashes)).toHaveLength(3);

    const sync = await prepareReleaseBundle({
      ...input,
      outputDirectory: path.join(root, "sync"),
      includeCask: true,
    });
    if (sync.caskPath === undefined) throw new Error("Requested Cask was not prepared");
    expect(await readFile(sync.caskPath, "utf8")).toContain('version "1.2.3"');
  });

  it("rejects duplicate, missing, and malformed checksum rows", () => {
    const names = ["one.dmg", "two.dmg"];
    expect(() =>
      parseChecksumManifest(`${"a".repeat(64)}  one.dmg\n${"b".repeat(64)}  one.dmg\n`, names),
    ).toThrow("duplicate");
    expect(() => parseChecksumManifest(`${"a".repeat(64)}  one.dmg\n`, names)).toThrow(
      "does not match",
    );
    expect(() => parseChecksumManifest("not-a-checksum\n", names)).toThrow("invalid row");
  });
});
