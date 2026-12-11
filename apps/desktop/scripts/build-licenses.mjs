#!/usr/bin/env node

import { createHash } from "node:crypto";
import { createRequire, isBuiltin } from "node:module";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { recoveryBuildOptions } from "./recovery-build-options.mjs";

const MANAGED_MARKER = ".codex-switcher-licenses";
const SAFE_PACKAGE_NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u;
const SAFE_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?$/u;
const NOTICE_NAME =
  /^(?:licen[sc]e|copying|notice)(?:[._-]|$)|^third.?party.*(?:notice|licen[sc]e)/iu;

async function manifestAt(directory) {
  const manifestPath = path.join(directory, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!SAFE_PACKAGE_NAME.test(manifest.name) || !SAFE_VERSION.test(manifest.version)) {
    throw new Error(`Invalid component identity in ${manifestPath}`);
  }
  return { directory: await realpath(directory), manifest, scopes: new Set() };
}

async function installedPackage(name, from) {
  if (!SAFE_PACKAGE_NAME.test(name)) throw new Error("Invalid dependency name");
  const require = createRequire(path.join(from, "package.json"));
  for (const directory of require.resolve.paths(name) ?? []) {
    try {
      const component = await manifestAt(path.join(directory, name));
      if (component.manifest.name === name) return component;
      throw new Error(`Installed dependency identity differs from ${name}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const error = new Error(`Cannot locate installed component ${name}`);
  error.code = "MODULE_NOT_FOUND";
  error.packageName = name;
  throw error;
}

async function componentForInput(inputPath) {
  let directory = path.dirname(await realpath(inputPath));
  for (;;) {
    try {
      return await manifestAt(directory);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error("Recovery input has no package identity");
    directory = parent;
  }
}

export async function collectProductionComponents(desktopDirectory) {
  const components = new Map();
  const desktop = await manifestAt(desktopDirectory);
  async function visit(name, from, scope, expectedVersion) {
    const component = await installedPackage(name, from);
    if (expectedVersion !== undefined && component.manifest.version !== expectedVersion) {
      throw new Error(`Installed ${name} does not match the pinned version ${expectedVersion}`);
    }
    const existing = components.get(component.directory);
    if (existing !== undefined) {
      existing.scopes.add(scope);
      return;
    }
    component.scopes.add(scope);
    components.set(component.directory, component);
    for (const [dependency, requirement] of Object.entries(component.manifest.dependencies ?? {})) {
      await visit(
        dependency,
        component.directory,
        "production-dependency",
        requirement.startsWith("workspace:")
          ? undefined
          : SAFE_VERSION.test(requirement)
            ? requirement
            : undefined,
      );
    }
    for (const [field, dependencyScope] of [
      ["optionalDependencies", "optional-dependency"],
      ["peerDependencies", "installed-peer"],
    ]) {
      for (const dependency of Object.keys(component.manifest[field] ?? {})) {
        try {
          await visit(dependency, component.directory, dependencyScope);
        } catch (error) {
          const optional =
            field === "optionalDependencies" ||
            component.manifest.peerDependenciesMeta?.[dependency]?.optional === true;
          if (!optional || error.code !== "MODULE_NOT_FOUND" || error.packageName !== dependency)
            throw error;
        }
      }
    }
  }
  for (const [name, requirement] of Object.entries(desktop.manifest.dependencies ?? {})) {
    if (!requirement.startsWith("workspace:") && !SAFE_VERSION.test(requirement)) {
      throw new Error(`Desktop production dependency ${name} must be pinned`);
    }
    await visit(
      name,
      desktop.directory,
      "production-dependency",
      requirement.startsWith("workspace:") ? undefined : requirement,
    );
  }
  return components;
}

export async function analyzeRecoveryBundle(workspaceRoot, outputDirectory) {
  const result = await build({
    ...recoveryBuildOptions(workspaceRoot, path.join(outputDirectory, "recovery-analysis.mjs")),
    logLevel: "silent",
    metafile: true,
    write: false,
  });
  return result.metafile;
}

async function componentNotices(component) {
  const files = [];
  for (const entry of await readdir(component.directory, { withFileTypes: true })) {
    if (!entry.isFile() || !NOTICE_NAME.test(entry.name)) continue;
    const content = await readFile(path.join(component.directory, entry.name));
    if (content.length === 0) throw new Error(`Empty notice for ${component.manifest.name}`);
    files.push({ name: entry.name, content });
  }
  if (!files.some((file) => /^(?:licen[sc]e|copying)(?:[._-]|$)/iu.test(file.name))) {
    throw new Error(`Missing license text for ${component.manifest.name}`);
  }
  return files.sort((left, right) => left.name.localeCompare(right.name, "en"));
}

export function sourceNotice(metadata, version) {
  if (
    typeof version !== "string" ||
    !SAFE_VERSION.test(version) ||
    !["fixture", "production"].includes(metadata?.mode)
  ) {
    throw new Error("Invalid source notice metadata");
  }
  const owner = metadata.github?.owner;
  const repository = metadata.github?.repository;
  if (
    typeof owner !== "string" ||
    typeof repository !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/u.test(owner) ||
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/u.test(repository)
  ) {
    throw new Error("Invalid source repository metadata");
  }
  const source =
    metadata.mode === "production"
      ? `https://github.com/${owner}/${repository}/tree/v${version}`
      : null;
  return {
    source,
    text: `Codex Multi-Account Auto-Switcher ${version}\nCopyright (C) 2026 Codex Switcher Contributors\nLicense: GPL-3.0-or-later; see LICENSE for the complete terms.\n\n${source === null ? "This is a local fixture build, not configured for public distribution. No public source repository is asserted." : `Corresponding source location for this version: ${source}\nThe publisher must make the corresponding source and build instructions available with the distributed release.`}\n\nThe source repository includes workspace packages, renderer, preload, recovery CLI, lockfile and build instructions. See .github/CONTRIBUTING.md for building from source. Electron and other third-party components retain their respective licenses; see inventory.json and the accompanying original notices.\n`,
  };
}

export async function generateLicenseResources({
  workspaceRoot,
  outputDirectory,
  recoveryMetafile,
}) {
  const desktopDirectory = path.join(workspaceRoot, "apps/desktop");
  const desktop = await manifestAt(desktopDirectory);
  const metadata = JSON.parse(
    await readFile(path.join(workspaceRoot, "release-metadata.json"), "utf8"),
  );
  if (desktop.manifest.license !== "GPL-3.0-or-later") {
    throw new Error("Desktop license differs from the project license");
  }
  const source = sourceNotice(metadata, desktop.manifest.version);
  const components = await collectProductionComponents(desktopDirectory);
  const recovery =
    recoveryMetafile ?? (await analyzeRecoveryBundle(workspaceRoot, outputDirectory));
  const externalBuiltins = new Set();
  for (const [input, details] of Object.entries(recovery.inputs)) {
    const component = await componentForInput(path.resolve(workspaceRoot, input));
    const existing = components.get(component.directory);
    if (existing === undefined) components.set(component.directory, component);
    (existing ?? component).scopes.add("recovery-bundle");
    for (const dependency of details.imports) {
      if (!dependency.external) continue;
      if (!isBuiltin(dependency.path))
        throw new Error(`Unaccounted external recovery dependency ${dependency.path}`);
      externalBuiltins.add(dependency.path);
    }
  }
  const electron = await installedPackage("electron", desktopDirectory);
  if (electron.manifest.version !== desktop.manifest.devDependencies?.electron) {
    throw new Error(
      "Installed Electron does not match the pinned runtime; install the release dependencies first",
    );
  }
  const binaryVersion = (await readFile(path.join(electron.directory, "dist/version"), "utf8"))
    .trim()
    .replace(/^v/u, "");
  if (binaryVersion !== electron.manifest.version)
    throw new Error("Electron binary version does not match its package");
  if (path.basename(outputDirectory) !== "licenses")
    throw new Error("License output must be a dedicated licenses directory");

  const resources = new Map();
  const inventory = [];
  function addResource(relativePath, content) {
    const existing = resources.get(relativePath);
    if (existing !== undefined && !existing.equals(content)) {
      throw new Error(`Conflicting notice texts for ${relativePath}`);
    }
    resources.set(relativePath, content);
    return { path: relativePath, sha256: createHash("sha256").update(content).digest("hex") };
  }
  const ownLicense = await readFile(path.join(workspaceRoot, "LICENSE"));
  if (ownLicense.length === 0) throw new Error("Project license is empty");
  const projectLicense = addResource("LICENSE", ownLicense);
  inventory.push({
    name: desktop.manifest.name,
    version: desktop.manifest.version,
    license: "GPL-3.0-or-later",
    scopes: ["desktop-application"],
    notices: [projectLicense],
  });
  for (const component of [...components.values()].sort((left, right) =>
    `${left.manifest.name}@${left.manifest.version}`.localeCompare(
      `${right.manifest.name}@${right.manifest.version}`,
      "en",
    ),
  )) {
    const relativeComponent = path.relative(workspaceRoot, component.directory);
    const internal =
      relativeComponent.startsWith(`packages${path.sep}`) ||
      relativeComponent === path.join("tools", "codex-routerctl");
    if (internal && component.manifest.license !== "GPL-3.0-or-later")
      throw new Error("Workspace component license differs from the project license");
    const notices = internal
      ? [projectLicense]
      : (await componentNotices(component)).map((notice) =>
          addResource(
            `packages/${component.manifest.name.replaceAll("/", "_")}@${component.manifest.version}/${notice.name}`,
            notice.content,
          ),
        );
    inventory.push({
      name: component.manifest.name,
      version: component.manifest.version,
      license: component.manifest.license ?? "SEE LICENSE TEXT",
      scopes: [...component.scopes].sort(),
      notices,
    });
  }
  const electronNotices = [];
  for (const name of ["LICENSE", "LICENSES.chromium.html"]) {
    const content = await readFile(path.join(electron.directory, "dist", name));
    if (content.length === 0) throw new Error(`Electron ${name} is empty`);
    electronNotices.push(addResource(`electron/${name}`, content));
  }
  if (electron.manifest.version === "42.11.16") {
    electronNotices.push(
      addResource(
        "electron/FFMPEG-SOURCE.md",
        await readFile(path.join(workspaceRoot, "docs/ffmpeg-source.md")),
      ),
    );
  }
  inventory.push({
    name: "electron",
    version: electron.manifest.version,
    license: electron.manifest.license,
    scopes: ["desktop-runtime", "recovery-runtime"],
    notices: electronNotices,
  });
  addResource("SOURCE-CODE.txt", Buffer.from(source.text));
  addResource(
    "inventory.json",
    Buffer.from(
      `${JSON.stringify({ schemaVersion: 1, applicationVersion: desktop.manifest.version, releaseMode: metadata.mode, source: source.source, scope: "Conservative installed production dependency graph, including installed peers; graph membership does not assert execution. Recovery bundle inputs are analyzed using the same esbuild options as its build. Electron notices cover the embedded runtime and its third-party components.", recovery: { entryPoint: "tools/codex-routerctl/src/index.ts", externalBuiltins: [...externalBuiltins].sort() }, components: inventory }, null, 2)}\n`,
    ),
  );
  await mkdir(path.dirname(outputDirectory), { recursive: true });
  const stagingDirectory = await mkdtemp(path.join(path.dirname(outputDirectory), ".licenses-"));
  let backupDirectory;
  try {
    for (const [relativePath, content] of resources) {
      const destination = path.join(stagingDirectory, relativePath);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, content);
    }
    await writeFile(path.join(stagingDirectory, MANAGED_MARKER), "1\n");
    let outputExists = false;
    try {
      await stat(outputDirectory);
      outputExists = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (outputExists) {
      let marker;
      try {
        marker = await readFile(path.join(outputDirectory, MANAGED_MARKER), "utf8");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (marker !== "1\n")
        throw new Error("License output directory is not managed by this generator");
      backupDirectory = `${stagingDirectory}-previous`;
      await rename(outputDirectory, backupDirectory);
    }
    try {
      await rename(stagingDirectory, outputDirectory);
    } catch (error) {
      if (backupDirectory !== undefined) await rename(backupDirectory, outputDirectory);
      throw error;
    }
    if (backupDirectory !== undefined) await rm(backupDirectory, { recursive: true, force: true });
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
  return { componentCount: inventory.length, outputDirectory };
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const workspaceRoot = path.resolve(import.meta.dirname, "../../..");
  const outputDirectory = path.join(workspaceRoot, "apps/desktop/build/licenses");
  const result = await generateLicenseResources({ workspaceRoot, outputDirectory });
  process.stdout.write(`Packaged ${result.componentCount} component license records.\n`);
}
