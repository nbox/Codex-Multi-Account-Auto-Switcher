import { planAssets } from "./assets.js";
import { releaseOwnershipMarker } from "./release-notes.js";
import type { ReleaseRecord } from "./publication-state.js";
import type { ReleaseMetadata } from "./types.js";

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 65_536) {
    throw new TypeError(`${name} must be a bounded string`);
  }
  return value;
}

function optionalString(value: unknown, name: string): string {
  if (value === null || value === "") return "";
  if (typeof value !== "string" || value.length > 65_536) {
    throw new TypeError(`${name} must be a bounded string or null`);
  }
  return value;
}

function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`${name} must be a boolean`);
  return value;
}

export function releaseRecordsFromGitHub(input: {
  readonly releases: unknown;
  readonly metadata: ReleaseMetadata;
  readonly version: string;
  readonly tagCommitMatches: boolean;
}): readonly ReleaseRecord[] {
  if (!Array.isArray(input.releases))
    throw new TypeError("GitHub Releases response must be an array");
  const releaseValues =
    input.releases.length > 0 && input.releases.every((value) => Array.isArray(value))
      ? input.releases.flat()
      : input.releases;
  const assets = planAssets(input.metadata, input.version);
  const expectedNames = new Set([...assets.assets.map(({ name }) => name), assets.checksumsName]);
  const expectedTitle = `${input.metadata.product.productName} ${input.version}`;
  const marker = releaseOwnershipMarker(input.metadata);

  return releaseValues.map((value, index) => {
    const release = record(value, `release[${index}]`);
    const tag = requiredString(release["tag_name"], `release[${index}].tag_name`);
    const draft = boolean(release["draft"], `release[${index}].draft`);
    const prerelease = boolean(release["prerelease"], `release[${index}].prerelease`);
    const name = optionalString(release["name"], `release[${index}].name`);
    const body = optionalString(release["body"], `release[${index}].body`);
    const rawAssets = release["assets"];
    if (!Array.isArray(rawAssets)) throw new TypeError(`release[${index}].assets must be an array`);
    const names = rawAssets.map((asset, assetIndex) =>
      requiredString(
        record(asset, `release[${index}].assets[${assetIndex}]`)["name"],
        `release[${index}].assets[${assetIndex}].name`,
      ),
    );
    const uniqueNames = new Set(names);
    const hasConflict =
      uniqueNames.size !== names.length || names.some((assetName) => !expectedNames.has(assetName));
    const hasAllExpected =
      uniqueNames.size === expectedNames.size &&
      [...expectedNames].every((assetName) => uniqueNames.has(assetName));
    return {
      tag,
      state: draft ? "draft" : "published",
      productOwned: name === expectedTitle && body.includes(marker) && !prerelease,
      tagCommitMatches: input.tagCommitMatches,
      assets: hasConflict ? "conflicting" : hasAllExpected ? "matching" : "repairable",
    };
  });
}
