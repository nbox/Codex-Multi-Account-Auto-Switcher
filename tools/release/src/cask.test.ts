import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { parseCaskVersion, planCaskUpdate, renderCask, validateCask } from "./cask.js";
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
const execFileAsync = promisify(execFile);

describe("Homebrew Cask renderer", () => {
  it("renders architecture-specific URLs/hashes and visible quarantine postflight", () => {
    const hashes = { arm64: "a".repeat(64), x64: "b".repeat(64) };
    const cask = renderCask(metadata, "0.1.0", hashes);
    validateCask(cask, metadata, hashes);
    expect(cask).toContain(
      "/releases/download/v#{version}/codex-switcher-#{version}-macos-#{arch}.dmg",
    );
    expect(cask).toContain("com.apple.quarantine");
    expect(cask).toContain("~/Library/Application Support/Codex Multi-Account Auto-Switcher");
    expect(cask).toContain("~/Library/Logs/Codex Multi-Account Auto-Switcher");
    expect(cask).toContain("# Keep cleanup compatible with releases");
    expect(cask).not.toContain("// Keep cleanup compatible with releases");
    expect(cask).toContain("depends_on macos: :tahoe");
    expect(cask).toContain(
      'binary "#{appdir}/Codex Switcher.app/Contents/Resources/codex-routerctl/codex-routerctl"',
    );
    expect(cask).not.toContain("codesign");
  });

  it("rejects forbidden signing behavior", () => {
    expect(() => validateCask("codesign --sign -", metadata, { arm64: "a", x64: "b" })).toThrow(
      /signing/i,
    );
  });

  it("rejects downgrade and makes same-version synchronization idempotent", () => {
    expect(
      planCaskUpdate({
        releaseVersion: "1.1.0",
        currentVersion: "1.0.0",
        currentContent: "old",
        nextContent: "next",
      }),
    ).toBe("update");
    expect(
      planCaskUpdate({
        releaseVersion: "1.0.0",
        currentVersion: "1.0.0",
        currentContent: "same",
        nextContent: "same",
      }),
    ).toBe("unchanged");
    expect(
      planCaskUpdate({
        releaseVersion: "1.0.0",
        currentVersion: "1.0.0",
        currentContent: "old",
        nextContent: "repaired",
      }),
    ).toBe("repair");
    expect(() =>
      planCaskUpdate({
        releaseVersion: "0.9.0",
        currentVersion: "1.0.0",
        nextContent: "old",
      }),
    ).toThrow("downgrade");
  });

  it("reads exactly one plain SemVer from a rendered Cask", () => {
    expect(parseCaskVersion('cask "test" do\n  version "1.2.3"\nend\n')).toBe("1.2.3");
    expect(() => parseCaskVersion('version "1.0.0"\nversion "2.0.0"\n')).toThrow("exactly one");
    expect(() => parseCaskVersion('version "latest"\n')).toThrow();
  });

  it.skipIf(process.platform !== "darwin")(
    "removes quarantine recursively from only the selected application bundle",
    async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-cask-postflight-"));
      const bundle = path.join(root, "Codex Switcher.app");
      const nested = path.join(bundle, "Contents", "Resources", "fixture");
      try {
        await mkdir(path.dirname(nested), { recursive: true });
        await writeFile(nested, "fixture", "utf8");
        await execFileAsync("/usr/bin/xattr", [
          "-w",
          "com.apple.quarantine",
          "0081;fixture;Codex Switcher;",
          nested,
        ]);

        await execFileAsync("/usr/bin/xattr", ["-dr", "com.apple.quarantine", bundle]);

        await expect(
          execFileAsync("/usr/bin/xattr", ["-p", "com.apple.quarantine", nested]),
        ).rejects.toMatchObject({ code: 1 });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
