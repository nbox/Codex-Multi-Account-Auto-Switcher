import type { PlannedAssets, ReleaseMetadata } from "./types.js";

export interface ReleaseNoteValues {
  readonly summary: string;
  readonly changes: string;
}

export function releaseOwnershipMarker(metadata: ReleaseMetadata): string {
  return `<!-- release-owner:${metadata.product.applicationId} -->`;
}

function releaseBaseUrl(metadata: ReleaseMetadata, version: string): string {
  return `https://github.com/${metadata.github.owner}/${metadata.github.repository}/releases/download/v${version}`;
}

function tapName(repository: string): string {
  return repository.startsWith("homebrew-") ? repository.slice("homebrew-".length) : repository;
}

export function homebrewInstallTarget(metadata: ReleaseMetadata): string {
  return `${metadata.homebrew.tapOwner}/${tapName(metadata.homebrew.tapRepository)}/${metadata.homebrew.caskSlug}`;
}

export function renderReleaseNotes(
  template: string,
  metadata: ReleaseMetadata,
  assets: PlannedAssets,
  values: ReleaseNoteValues,
): string {
  const byKind = new Map(assets.assets.map((asset) => [asset.kind, asset.name]));
  const baseUrl = releaseBaseUrl(metadata, assets.version);
  const assetUrl = (kind: PlannedAssets["assets"][number]["kind"]): string => {
    const name = byKind.get(kind);
    if (name === undefined) throw new Error(`Release asset ${kind} is missing`);
    return `${baseUrl}/${name}`;
  };
  const documentationUrl = `https://github.com/${metadata.github.owner}/${metadata.github.repository}/blob/${metadata.github.defaultBranch}/${metadata.releaseNotes.documentationPath}`;
  const replacements: Readonly<Record<string, string>> = {
    version: assets.version,
    releaseMarker: releaseOwnershipMarker(metadata),
    summary: values.summary,
    macosArm64Url: assetUrl("macos-arm64"),
    macosX64Url: assetUrl("macos-x64"),
    windowsX64Url: assetUrl("windows-x64"),
    checksumsUrl: `${baseUrl}/${assets.checksumsName}`,
    homebrewCask: homebrewInstallTarget(metadata),
    documentationUrl,
    changes: values.changes,
  };
  let rendered = template;
  for (const [name, value] of Object.entries(replacements)) {
    rendered = rendered.replaceAll(`\${${name}}`, value);
  }
  const unresolved = [...rendered.matchAll(/\$\{([^}]+)\}/gu)].map((match) => match[1]);
  if (unresolved.length > 0) {
    throw new Error(`Release notes contain unresolved tokens: ${unresolved.join(", ")}`);
  }
  validateReleaseNotes(rendered, metadata, assets);
  return rendered.endsWith("\n") ? rendered : `${rendered}\n`;
}

export function validateReleaseNotes(
  notes: string,
  metadata: ReleaseMetadata,
  assets: PlannedAssets,
): void {
  const required = [
    ...assets.assets.map(({ name }) => name),
    assets.checksumsName,
    `brew install --cask ${homebrewInstallTarget(metadata)}`,
    metadata.releaseNotes.documentationPath,
    releaseOwnershipMarker(metadata),
  ];
  for (const value of required) {
    if (!notes.includes(value)) throw new Error(`Release notes are missing ${value}`);
  }
  if (!/unsigned/iu.test(notes) || !/first use/iu.test(notes)) {
    throw new Error("Release notes must explain unsigned artifacts and first use");
  }
}
