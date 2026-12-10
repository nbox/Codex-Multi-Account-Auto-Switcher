import { readFile } from "node:fs/promises";

import { parsePlainSemVer } from "./semver.js";
import type { ReleaseMetadata } from "./types.js";

const SAFE_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/u;
const GITHUB_REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/u;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u;
const APPLICATION_ID = /^[A-Za-z0-9]+(?:\.[A-Za-z0-9-]+)+$/u;
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u;

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    throw new TypeError(`${name} must be a bounded non-empty string`);
  }
  if (/[\u0000-\u001f\u007f]/u.test(value))
    throw new TypeError(`${name} contains control characters`);
  return value;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exact(value: unknown, expected: unknown, name: string): void {
  if (value !== expected) throw new TypeError(`${name} must be ${String(expected)}`);
}

export function validateReleaseMetadata(input: unknown): ReleaseMetadata {
  const root = record(input, "metadata");
  exact(root["schemaVersion"], 1, "schemaVersion");
  const mode = root["mode"];
  if (mode !== "fixture" && mode !== "production") throw new TypeError("metadata mode is invalid");
  const github = record(root["github"], "github");
  const owner = requiredString(github["owner"], "github.owner");
  const repository = requiredString(github["repository"], "github.repository");
  if (!GITHUB_LOGIN.test(owner)) throw new TypeError("github.owner is invalid");
  if (!GITHUB_REPOSITORY.test(repository)) throw new TypeError("github.repository is invalid");
  exact(github["defaultBranch"], "main", "github.defaultBranch");
  const homebrew = record(root["homebrew"], "homebrew");
  const tapOwner = requiredString(homebrew["tapOwner"], "homebrew.tapOwner");
  const tapRepository = requiredString(homebrew["tapRepository"], "homebrew.tapRepository");
  const tapBranch = requiredString(homebrew["tapBranch"], "homebrew.tapBranch");
  const caskSlug = requiredString(homebrew["caskSlug"], "homebrew.caskSlug");
  if (!GITHUB_LOGIN.test(tapOwner)) throw new TypeError("homebrew.tapOwner is invalid");
  if (!SAFE_SLUG.test(tapRepository) || !SAFE_SLUG.test(caskSlug)) {
    throw new TypeError("homebrew repository or cask slug is invalid");
  }
  if (!SAFE_SLUG.test(tapBranch)) throw new TypeError("homebrew.tapBranch is invalid");
  const product = record(root["product"], "product");
  const productName = requiredString(product["productName"], "product.productName");
  const applicationId = requiredString(product["applicationId"], "product.applicationId");
  const bundleName = requiredString(product["bundleName"], "product.bundleName");
  const executableName = requiredString(product["executableName"], "product.executableName");
  if (!APPLICATION_ID.test(applicationId)) throw new TypeError("product.applicationId is invalid");
  if (!SAFE_NAME.test(executableName)) throw new TypeError("product.executableName is invalid");
  if (bundleName.endsWith(".app")) throw new TypeError("product.bundleName must not include .app");
  const version = record(root["version"], "version");
  exact(version["manifestPath"], "apps/desktop/package.json", "version.manifestPath");
  exact(version["tagPrefix"], "v", "version.tagPrefix");
  const artifacts = record(root["artifacts"], "artifacts");
  const macosArm64Dmg = requiredString(artifacts["macosArm64Dmg"], "artifacts.macosArm64Dmg");
  const macosX64Dmg = requiredString(artifacts["macosX64Dmg"], "artifacts.macosX64Dmg");
  const windowsX64Installer = requiredString(
    artifacts["windowsX64Installer"],
    "artifacts.windowsX64Installer",
  );
  exact(artifacts["checksums"], "SHA256SUMS.txt", "artifacts.checksums");
  for (const [name, template] of Object.entries({
    macosArm64Dmg,
    macosX64Dmg,
    windowsX64Installer,
  })) {
    const renderedTemplate = template
      .replaceAll("${version}", "0.0.0")
      .replaceAll("${arch}", "x64")
      .replaceAll("${ext}", "exe");
    if (!SAFE_NAME.test(renderedTemplate) || !template.includes("${version}")) {
      throw new TypeError(`${name} must be a safe versioned basename`);
    }
  }
  if (!macosArm64Dmg.includes("arm64") || !macosX64Dmg.includes("x64")) {
    throw new TypeError("macOS artifact templates must identify their architecture");
  }
  const releaseNotes = record(root["releaseNotes"], "releaseNotes");
  const templatePath = requiredString(releaseNotes["templatePath"], "releaseNotes.templatePath");
  const documentationPath = requiredString(
    releaseNotes["documentationPath"],
    "releaseNotes.documentationPath",
  );
  if (templatePath.startsWith("/") || documentationPath.startsWith("/")) {
    throw new TypeError("release-note paths must be relative");
  }
  const distribution = record(root["distribution"], "distribution");
  exact(distribution["unsigned"], true, "distribution.unsigned");
  exact(distribution["automaticUpdater"], false, "distribution.automaticUpdater");
  if (typeof distribution["publicReleaseEnabled"] !== "boolean") {
    throw new TypeError("distribution.publicReleaseEnabled must be boolean");
  }
  if (mode === "fixture" && distribution["publicReleaseEnabled"] === true) {
    throw new TypeError("fixture metadata cannot enable public release");
  }
  return {
    schemaVersion: 1,
    mode,
    github: { owner, repository, defaultBranch: "main" },
    homebrew: { tapOwner, tapRepository, tapBranch, caskSlug },
    product: { productName, applicationId, bundleName, executableName },
    version: { manifestPath: "apps/desktop/package.json", tagPrefix: "v" },
    artifacts: {
      macosArm64Dmg,
      macosX64Dmg,
      windowsX64Installer,
      checksums: "SHA256SUMS.txt",
    },
    releaseNotes: { templatePath, documentationPath },
    distribution: {
      unsigned: true,
      automaticUpdater: false,
      publicReleaseEnabled: distribution["publicReleaseEnabled"],
    },
  };
}

export async function readReleaseMetadata(filePath: string): Promise<ReleaseMetadata> {
  return validateReleaseMetadata(JSON.parse(await readFile(filePath, "utf8")) as unknown);
}

export function validateReleaseVersion(value: unknown): string {
  return parsePlainSemVer(value).value;
}
