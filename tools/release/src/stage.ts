import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { createChecksums, planAssets, sha256File } from "./assets.js";
import { assertUnsignedPeFile } from "./pe-inspection.js";
import type { ReleaseMetadata } from "./types.js";

export interface StagedReleaseAssets {
  readonly directory: string;
  readonly assetNames: readonly string[];
  readonly checksumsName: string;
  readonly checksums: Readonly<Record<string, string>>;
}

export async function stageReleaseAssets(input: {
  readonly metadata: ReleaseMetadata;
  readonly version: string;
  readonly inputDirectory: string;
  readonly outputDirectory: string;
  readonly windowsApplicationPath: string;
}): Promise<StagedReleaseAssets> {
  const planned = planAssets(input.metadata, input.version);
  const installer = planned.assets.find(({ kind }) => kind === "windows-x64");
  if (!installer) throw new Error("Windows x64 installer is missing from the release plan");
  // NSIS uses a PE32 bootstrap executable even for an x64 application payload.
  // The installer must be unsigned; payload architecture is verified on the unpacked app below.
  await assertUnsignedPeFile(path.join(input.inputDirectory, installer.name));
  const windowsApplication = await assertUnsignedPeFile(input.windowsApplicationPath);
  if (!windowsApplication.isAmd64) {
    throw new Error("Packaged Windows application is not AMD64");
  }

  await mkdir(path.dirname(input.outputDirectory), { recursive: true });
  await mkdir(input.outputDirectory);
  for (const asset of planned.assets) {
    await copyFile(
      path.join(input.inputDirectory, asset.name),
      path.join(input.outputDirectory, asset.name),
    );
  }
  const checksumsText = await createChecksums(input.outputDirectory, planned);
  await writeFile(path.join(input.outputDirectory, planned.checksumsName), checksumsText, "utf8");

  const expectedNames = [...planned.assets.map(({ name }) => name), planned.checksumsName].sort();
  const actualNames = (await readdir(input.outputDirectory)).sort();
  if (
    actualNames.length !== expectedNames.length ||
    actualNames.some((name, index) => name !== expectedNames[index])
  ) {
    throw new Error("Staged release directory does not contain the exact public asset set");
  }
  const checksumEntries = await Promise.all(
    planned.assets.map(
      async ({ name }) => [name, await sha256File(path.join(input.outputDirectory, name))] as const,
    ),
  );
  return {
    directory: input.outputDirectory,
    assetNames: planned.assets.map(({ name }) => name),
    checksumsName: planned.checksumsName,
    checksums: Object.fromEntries(checksumEntries),
  };
}
