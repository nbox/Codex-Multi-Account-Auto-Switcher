import { compareSemVer, parsePlainSemVer } from "./semver.js";
import type { ReleaseMetadata } from "./types.js";

export interface CaskHashes {
  readonly arm64: string;
  readonly x64: string;
}

export type CaskUpdateAction = "create" | "update" | "repair" | "unchanged";

export function parseCaskVersion(content: string): string {
  const matches = [...content.matchAll(/^\s*version "([^"]+)"\s*$/gmu)];
  if (matches.length !== 1 || matches[0]?.[1] === undefined) {
    throw new Error("Cask must contain exactly one literal version");
  }
  return parsePlainSemVer(matches[0][1]).value;
}

export function planCaskUpdate(input: {
  readonly currentVersion?: string;
  readonly releaseVersion: string;
  readonly currentContent?: string;
  readonly nextContent: string;
}): CaskUpdateAction {
  const release = parsePlainSemVer(input.releaseVersion);
  if (input.currentVersion === undefined) return "create";
  const current = parsePlainSemVer(input.currentVersion);
  const comparison = compareSemVer(current, release);
  if (comparison > 0) throw new Error("Cask downgrade is forbidden");
  if (comparison < 0) return "update";
  return input.currentContent === input.nextContent ? "unchanged" : "repair";
}

export function renderCask(metadata: ReleaseMetadata, version: string, hashes: CaskHashes): string {
  if (!/^[a-f0-9]{64}$/u.test(hashes.arm64) || !/^[a-f0-9]{64}$/u.test(hashes.x64)) {
    throw new Error("Cask hashes must be lowercase SHA-256 values");
  }
  const caskAssetTemplate = metadata.artifacts.macosArm64Dmg
    .replace("arm64", "#{arch}")
    .replaceAll("${version}", "#{version}")
    .replaceAll("${ext}", "dmg");
  return `cask "${metadata.homebrew.caskSlug}" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${hashes.arm64}",
         intel: "${hashes.x64}"

  url "https://github.com/${metadata.github.owner}/${metadata.github.repository}/releases/download/v#{version}/${caskAssetTemplate}"

  name "${metadata.product.productName}"
  desc "Local account routing for Codex"
  homepage "https://github.com/${metadata.github.owner}/${metadata.github.repository}"

  depends_on macos: :tahoe

  app "${metadata.product.bundleName}.app"
  binary "#{appdir}/${metadata.product.bundleName}.app/Contents/Resources/codex-routerctl/codex-routerctl"

  postflight do
    target = Pathname(appdir) / "${metadata.product.bundleName}.app"

    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", target],
                   sudo: !target.writable?
  end

  zap trash: [
    "~/Library/Application Support/${metadata.product.productName}",
    // Keep cleanup compatible with releases that used the legacy display name.
    "~/Library/Application Support/Codex Multi-Account Auto-Switcher",
    "~/Library/Preferences/${metadata.product.applicationId}.plist",
    "~/Library/Saved Application State/${metadata.product.applicationId}.savedState",
    "~/Library/Logs/${metadata.product.productName}",
    "~/Library/Logs/Codex Multi-Account Auto-Switcher",
  ]
end
`;
}

export function validateCask(cask: string, metadata: ReleaseMetadata, hashes: CaskHashes): void {
  if (cask.includes("codesign") || cask.includes("notariz") || cask.includes("afterPack")) {
    throw new Error("Cask contains forbidden signing behavior");
  }
  for (const expected of [
    `cask "${metadata.homebrew.caskSlug}"`,
    `version "`,
    `sha256 arm:   "${hashes.arm64}"`,
    `intel: "${hashes.x64}"`,
    `app "${metadata.product.bundleName}.app"`,
    `binary "#{appdir}/${metadata.product.bundleName}.app/Contents/Resources/codex-routerctl/codex-routerctl"`,
    "com.apple.quarantine",
  ]) {
    if (!cask.includes(expected)) throw new Error(`Cask is missing ${expected}`);
  }
}
