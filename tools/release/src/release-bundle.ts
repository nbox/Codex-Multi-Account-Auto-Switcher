import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { planAssets, sha256File } from "./assets.js";
import { renderCask, validateCask } from "./cask.js";
import { renderReleaseNotes } from "./release-notes.js";
import type { ReleaseMetadata } from "./types.js";

const CHECKSUM_ROW = /^([a-f0-9]{64}) {2}([A-Za-z0-9][A-Za-z0-9._-]{0,199})$/u;

export interface PreparedReleaseBundle {
  readonly outputDirectory: string;
  readonly releaseNotesPath: string;
  readonly caskPath?: string;
  readonly hashes: Readonly<Record<string, string>>;
}

export function parseChecksumManifest(
  text: string,
  expectedNames: readonly string[],
): Readonly<Record<string, string>> {
  const rows = text.trimEnd().split("\n");
  const hashes = new Map<string, string>();
  for (const row of rows) {
    const match = CHECKSUM_ROW.exec(row);
    if (match === null || match[1] === undefined || match[2] === undefined) {
      throw new Error("Checksum manifest contains an invalid row");
    }
    if (hashes.has(match[2])) throw new Error("Checksum manifest contains a duplicate asset");
    hashes.set(match[2], match[1]);
  }
  const expected = [...expectedNames].sort();
  const actual = [...hashes.keys()].sort();
  if (actual.length !== expected.length || actual.some((name, index) => name !== expected[index])) {
    throw new Error("Checksum manifest does not match the expected release assets");
  }
  return Object.fromEntries(hashes);
}

export async function prepareReleaseBundle(input: {
  readonly metadata: ReleaseMetadata;
  readonly version: string;
  readonly stagedDirectory: string;
  readonly outputDirectory: string;
  readonly templatePath: string;
  readonly includeCask?: boolean;
}): Promise<PreparedReleaseBundle> {
  const assets = planAssets(input.metadata, input.version);
  const expectedStagedNames = [
    ...assets.assets.map(({ name }) => name),
    assets.checksumsName,
  ].sort();
  const actualStagedNames = (await readdir(input.stagedDirectory)).sort();
  if (
    actualStagedNames.length !== expectedStagedNames.length ||
    actualStagedNames.some((name, index) => name !== expectedStagedNames[index])
  ) {
    throw new Error("Prepared release requires the exact staged asset set");
  }

  const checksumText = await readFile(
    path.join(input.stagedDirectory, assets.checksumsName),
    "utf8",
  );
  const hashes = parseChecksumManifest(
    checksumText,
    assets.assets.map(({ name }) => name),
  );
  for (const { name } of assets.assets) {
    if ((await sha256File(path.join(input.stagedDirectory, name))) !== hashes[name]) {
      throw new Error(`Checksum verification failed for ${name}`);
    }
  }

  let caskPath: string | undefined;
  if (input.includeCask === true) {
    const arm64Name = assets.assets.find(({ kind }) => kind === "macos-arm64")?.name;
    const x64Name = assets.assets.find(({ kind }) => kind === "macos-x64")?.name;
    if (arm64Name === undefined || x64Name === undefined) {
      throw new Error("Both macOS architectures are required");
    }
    const caskHashes = { arm64: hashes[arm64Name] ?? "", x64: hashes[x64Name] ?? "" };
    const cask = renderCask(input.metadata, input.version, caskHashes);
    validateCask(cask, input.metadata, caskHashes);
    const caskDirectory = path.join(input.outputDirectory, "Casks");
    await mkdir(caskDirectory, { recursive: true });
    caskPath = path.join(caskDirectory, `${input.metadata.homebrew.caskSlug}.rb`);
    await writeFile(caskPath, cask, "utf8");
  }
  const notes = renderReleaseNotes(
    await readFile(input.templatePath, "utf8"),
    input.metadata,
    assets,
    {
      summary: "Unsigned desktop builds for macOS and Windows.",
      changes: `[See the changelog for this version](https://github.com/${input.metadata.github.owner}/${input.metadata.github.repository}/blob/v${input.version}/CHANGELOG.md).`,
    },
  );

  await mkdir(input.outputDirectory, { recursive: true });
  const releaseNotesPath = path.join(input.outputDirectory, "release-notes.md");
  await Promise.all([
    writeFile(releaseNotesPath, notes, "utf8"),
    writeFile(
      path.join(input.outputDirectory, "release-plan.json"),
      `${JSON.stringify(
        {
          version: input.version,
          tag: `v${input.version}`,
          assets: expectedStagedNames,
          hashes,
          releaseNotes: path.basename(releaseNotesPath),
          ...(caskPath === undefined ? {} : { cask: `Casks/${path.basename(caskPath)}` }),
          publicReleaseEnabled: input.metadata.distribution.publicReleaseEnabled,
        },
        null,
        2,
      )}\n`,
      "utf8",
    ),
  ]);
  return {
    outputDirectory: input.outputDirectory,
    releaseNotesPath,
    hashes,
    ...(caskPath === undefined ? {} : { caskPath }),
  };
}
