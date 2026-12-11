import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { Metafile } from "esbuild";

import {
  analyzeRecoveryBundle,
  generateLicenseResources,
  sourceNotice,
} from "./build-licenses.mjs";

const roots: string[] = [];
const emptyRecovery: Metafile = { inputs: {}, outputs: {} };

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(electronVersion = "42.11.10") {
  const root = await mkdtemp(path.join(os.tmpdir(), "codex-license-test-"));
  roots.push(root);
  const desktop = path.join(root, "apps/desktop");
  const modules = path.join(desktop, "node_modules");
  await mkdir(modules, { recursive: true });
  await writeFile(
    path.join(desktop, "package.json"),
    JSON.stringify({
      name: "codex-switcher",
      version: "0.1.0",
      license: "GPL-3.0-or-later",
      dependencies: { sample: "1.0.0" },
      devDependencies: { electron: electronVersion },
    }),
  );
  await writeFile(
    path.join(root, "release-metadata.json"),
    JSON.stringify({
      mode: "fixture",
      github: { owner: "fixture-owner", repository: "fixture-repository" },
    }),
  );
  await writeFile(path.join(root, "LICENSE"), "Exact project license\n");
  for (const [name, version] of [
    ["sample", "1.0.0"],
    ["electron", electronVersion],
  ]) {
    const directory = path.join(modules, name!);
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, "package.json"),
      JSON.stringify({ name, version, license: "MIT", main: "index.js" }),
    );
    await writeFile(path.join(directory, "index.js"), "");
    await writeFile(path.join(directory, "LICENSE"), `${name} original license\n`);
  }
  const electron = path.join(modules, "electron");
  await mkdir(path.join(electron, "dist"));
  await writeFile(path.join(electron, "dist/version"), electronVersion);
  await writeFile(path.join(electron, "dist/LICENSE"), "Electron original license\n");
  await writeFile(
    path.join(electron, "dist/LICENSES.chromium.html"),
    "<html>Original Chromium notices</html>\n",
  );
  return { root, modules, electron, output: path.join(root, "generated/licenses") };
}

describe("packaged component license resources", () => {
  it("bundles the verified source references alongside the pinned Electron runtime notices", async () => {
    const data = await fixture("42.11.16");
    const notice = "# FFmpeg source references\n";
    await mkdir(path.join(data.root, "docs"));
    await writeFile(path.join(data.root, "docs/ffmpeg-source.md"), notice);
    await generateLicenseResources({
      workspaceRoot: data.root,
      outputDirectory: data.output,
      recoveryMetafile: emptyRecovery,
    });
    expect(await readFile(path.join(data.output, "electron/FFMPEG-SOURCE.md"), "utf8")).toBe(
      notice,
    );
    expect(await readFile(path.join(data.output, "inventory.json"), "utf8")).toContain(
      "electron/FFMPEG-SOURCE.md",
    );
  });

  it("copies original texts and emits a path-free inventory without inventing a fixture repository", async () => {
    const data = await fixture();
    await generateLicenseResources({
      workspaceRoot: data.root,
      outputDirectory: data.output,
      recoveryMetafile: emptyRecovery,
    });
    expect(await readFile(path.join(data.output, "LICENSE"), "utf8")).toBe(
      "Exact project license\n",
    );
    expect(await readFile(path.join(data.output, "packages/sample@1.0.0/LICENSE"), "utf8")).toBe(
      "sample original license\n",
    );
    expect(await readFile(path.join(data.output, "electron/LICENSES.chromium.html"), "utf8")).toBe(
      "<html>Original Chromium notices</html>\n",
    );
    const inventory = await readFile(path.join(data.output, "inventory.json"), "utf8");
    expect(inventory).not.toContain(data.root);
    expect(inventory).toContain('"source": null');
    expect(inventory).toContain('"version": "42.11.10"');
    expect(await readFile(path.join(data.output, "SOURCE-CODE.txt"), "utf8")).not.toContain(
      "github.com/fixture-owner",
    );
    expect(await readFile(path.join(data.output, "SOURCE-CODE.txt"), "utf8")).toContain(
      "Copyright (C) 2026 Codex Switcher Contributors",
    );
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).resolves.toMatchObject({ componentCount: 3 });
  });

  it("rejects a missing package license instead of substituting a generic MIT text", async () => {
    const data = await fixture();
    await rm(path.join(data.modules, "sample/LICENSE"));
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).rejects.toThrow("Missing license text for sample");
  });

  it("reads license metadata from packages with import-only exports", async () => {
    const data = await fixture();
    await writeFile(
      path.join(data.modules, "sample/package.json"),
      JSON.stringify({
        name: "sample",
        version: "1.0.0",
        license: "MIT",
        exports: { ".": { import: "./index.js" } },
      }),
    );
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).resolves.toMatchObject({ componentCount: 3 });
  });

  it("preserves the last complete license set if runtime notices are missing", async () => {
    const data = await fixture();
    await generateLicenseResources({
      workspaceRoot: data.root,
      outputDirectory: data.output,
      recoveryMetafile: emptyRecovery,
    });
    const previous = await readFile(path.join(data.output, "inventory.json"));
    await rm(path.join(data.electron, "dist/LICENSES.chromium.html"));
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).rejects.toThrow();
    expect(await readFile(path.join(data.output, "inventory.json"))).toEqual(previous);
  });

  it("rejects stale installed dependencies and mismatched Electron binaries", async () => {
    const data = await fixture();
    const manifest = path.join(data.electron, "package.json");
    await writeFile(
      manifest,
      JSON.stringify({ name: "electron", version: "41.10.3", license: "MIT" }),
    );
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).rejects.toThrow("Installed Electron does not match");
    await writeFile(
      manifest,
      JSON.stringify({ name: "electron", version: "42.11.10", license: "MIT" }),
    );
    await writeFile(path.join(data.electron, "dist/version"), "41.10.3");
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).rejects.toThrow("Electron binary version");
    await writeFile(
      path.join(data.modules, "sample/package.json"),
      JSON.stringify({ name: "sample", version: "2.0.0", license: "MIT" }),
    );
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).rejects.toThrow("does not match the pinned version");
  });

  it("does not overwrite an unmanaged output directory", async () => {
    const data = await fixture();
    await mkdir(data.output, { recursive: true });
    await writeFile(path.join(data.output, "unrelated.txt"), "preserve");
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).rejects.toThrow("not managed by this generator");
    expect(await readFile(path.join(data.output, "unrelated.txt"), "utf8")).toBe("preserve");
  });

  it("analyzes the actual recovery build options and rejects unaccounted external imports", async () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    const metafile = await analyzeRecoveryBundle(root, path.join(os.tmpdir(), "licenses"));
    expect(Object.keys(metafile.inputs)).toContain("tools/codex-routerctl/src/index.ts");
    expect(Object.keys(metafile.inputs).filter((file) => file.includes("node_modules/"))).toEqual(
      [],
    );
    const data = await fixture();
    const input = path.join(data.modules, "sample/index.js");
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: {
          inputs: {
            [input]: {
              bytes: 0,
              imports: [{ path: "unlicensed-library", kind: "import-statement", external: true }],
            },
          },
          outputs: {},
        },
      }),
    ).rejects.toThrow("Unaccounted external recovery dependency");
  });

  it("includes installed optional peer licenses but labels them conservatively", async () => {
    const data = await fixture();
    await writeFile(
      path.join(data.modules, "sample/package.json"),
      JSON.stringify({
        name: "sample",
        version: "1.0.0",
        license: "MIT",
        peerDependencies: { typescript: "^5", absent: "^1" },
        peerDependenciesMeta: { typescript: { optional: true }, absent: { optional: true } },
      }),
    );
    await mkdir(path.join(data.modules, "typescript"));
    await writeFile(
      path.join(data.modules, "typescript/package.json"),
      JSON.stringify({ name: "typescript", version: "5.9.3", license: "Apache-2.0" }),
    );
    await writeFile(path.join(data.modules, "typescript/LICENSE.txt"), "Apache original text\n");
    await generateLicenseResources({
      workspaceRoot: data.root,
      outputDirectory: data.output,
      recoveryMetafile: emptyRecovery,
    });
    expect(await readFile(path.join(data.output, "inventory.json"), "utf8")).toContain(
      '"installed-peer"',
    );
    expect(
      await readFile(path.join(data.output, "packages/typescript@5.9.3/LICENSE.txt"), "utf8"),
    ).toBe("Apache original text\n");
  });

  it("links production source only to the configured versioned repository", () => {
    expect(
      sourceNotice(
        { mode: "production", github: { owner: "contributors", repository: "Codex-Switcher" } },
        "1.0.0",
      ).source,
    ).toBe("https://github.com/contributors/Codex-Switcher/tree/v1.0.0");
    expect(() =>
      sourceNotice(
        { mode: "production", github: { owner: "../private", repository: "x" } },
        "1.0.0",
      ),
    ).toThrow("Invalid source repository");
  });

  it.each([
    { mode: "production", github: {} },
    { mode: "production", github: { owner: undefined, repository: undefined } },
    { mode: "production", github: { owner: 123, repository: 456 } },
    {
      mode: "production",
      github: { owner: { toString: (): string => "contributors" }, repository: "codex-switcher" },
    },
    {
      mode: "production",
      github: { owner: "contributors", repository: { toString: (): string => "codex-switcher" } },
    },
  ])("rejects missing or coercible repository identities: %j", async (metadata) => {
    expect(() => sourceNotice(metadata, "0.1.0")).toThrow("Invalid source repository metadata");
    const data = await fixture();
    await writeFile(path.join(data.root, "release-metadata.json"), JSON.stringify(metadata));
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).rejects.toThrow("Invalid source repository metadata");
  });

  it("does not hide missing required dependencies inside an installed optional peer", async () => {
    const data = await fixture();
    await writeFile(
      path.join(data.modules, "sample/package.json"),
      JSON.stringify({
        name: "sample",
        version: "1.0.0",
        license: "MIT",
        peerDependencies: { typescript: "^5" },
        peerDependenciesMeta: { typescript: { optional: true } },
      }),
    );
    await mkdir(path.join(data.modules, "typescript"));
    await writeFile(
      path.join(data.modules, "typescript/package.json"),
      JSON.stringify({
        name: "typescript",
        version: "5.9.3",
        license: "Apache-2.0",
        dependencies: { "missing-required": "1.0.0" },
      }),
    );
    await expect(
      generateLicenseResources({
        workspaceRoot: data.root,
        outputDirectory: data.output,
        recoveryMetafile: emptyRecovery,
      }),
    ).rejects.toThrow("Cannot locate installed component missing-required");
  });
});
