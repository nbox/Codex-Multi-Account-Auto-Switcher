import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";

import type { PlannedAssets, ReleaseAsset, ReleaseMetadata } from "./types.js";

function render(template: string, version: string, arch: string): string {
  return template
    .replaceAll("${version}", version)
    .replaceAll("${arch}", arch)
    .replaceAll("${ext}", "dmg");
}

export function planAssets(metadata: ReleaseMetadata, version: string): PlannedAssets {
  const assets: readonly ReleaseAsset[] = [
    { name: render(metadata.artifacts.macosArm64Dmg, version, "arm64"), kind: "macos-arm64" },
    { name: render(metadata.artifacts.macosX64Dmg, version, "x64"), kind: "macos-x64" },
    {
      name: metadata.artifacts.windowsX64Installer
        .replaceAll("${version}", version)
        .replaceAll("${arch}", "x64")
        .replaceAll("${ext}", "exe"),
      kind: "windows-x64",
    },
  ];
  const names = new Set<string>();
  for (const asset of assets) {
    if (names.has(asset.name)) throw new TypeError("Expected asset names must be unique");
    names.add(asset.name);
    if (asset.name.includes("/") || asset.name.includes("\\") || asset.name.includes("..")) {
      throw new TypeError("Expected asset names must be basenames");
    }
  }
  return { version, assets, checksumsName: "SHA256SUMS.txt" };
}

export function validateAssetDirectory(
  planned: PlannedAssets,
  actualNames: readonly string[],
): void {
  const expected = new Set(planned.assets.map(({ name }) => name));
  const actual = new Set(actualNames);
  if (actual.size !== actualNames.length)
    throw new Error("Artifact directory contains duplicate names");
  const missing = [...expected].filter((name) => !actual.has(name));
  const extras = [...actual].filter((name) => !expected.has(name));
  if (missing.length > 0 || extras.length > 0) {
    throw new Error(
      `Artifact set mismatch; missing=${missing.join(",")}; extras=${extras.join(",")}`,
    );
  }
}

export async function sha256File(filePath: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    if (!Buffer.isBuffer(chunk)) throw new TypeError("Release asset stream must contain bytes");
    digest.update(chunk);
  }
  return digest.digest("hex");
}

export async function createChecksums(directory: string, planned: PlannedAssets): Promise<string> {
  const rows = await Promise.all(
    planned.assets.map(
      async ({ name }) => `${await sha256File(path.join(directory, name))}  ${name}`,
    ),
  );
  return `${rows.sort().join("\n")}\n`;
}
