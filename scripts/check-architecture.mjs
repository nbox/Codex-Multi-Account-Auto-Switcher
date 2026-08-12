import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import madge from "madge";

const root = process.cwd();
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const packageDependencies = new Map([
  ["auth", new Set(["core"])],
  ["codex-integration", new Set(["core", "platform-node"])],
  ["core", new Set()],
  ["diagnostics", new Set(["core"])],
  ["localization", new Set()],
  ["platform-node", new Set()],
  ["router", new Set(["core"])],
  ["shared-ipc", new Set(["localization"])],
  ["storage", new Set(["core", "platform-node"])],
]);

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function collectFiles(directory) {
  if (!(await exists(directory))) return [];
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (["build", "coverage", "dist", "node_modules", "out", "release"].includes(entry.name)) {
      continue;
    }
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(entryPath)));
    } else if (sourceExtensions.has(path.extname(entry.name))) {
      files.push(entryPath);
    }
  }
  return files;
}

function importsFrom(source) {
  const imports = [];
  const pattern =
    /(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1] ?? match[2];
    if (specifier) imports.push(specifier);
  }
  return imports;
}

function packageNameFromSpecifier(specifier) {
  const match = /^@codex-switcher\/([^/]+)(?:\/.*)?$/.exec(specifier);
  return match?.[1] ?? null;
}

function packageRootFor(relativeFile) {
  const match = /^(apps|packages|tools)\/[^/]+/.exec(relativeFile);
  return match?.[0] ?? null;
}

async function checkSourceBoundaries() {
  const failures = [];
  const files = [
    ...(await collectFiles(path.join(root, "apps"))),
    ...(await collectFiles(path.join(root, "packages"))),
    ...(await collectFiles(path.join(root, "tools"))),
  ];

  for (const file of files) {
    const relativeFile = path.relative(root, file).split(path.sep).join("/");
    const source = await readFile(file, "utf8");

    if (/@ts-(?:ignore|expect-error)|\bas\s+any\b/.test(source)) {
      failures.push(`${relativeFile}: type-safety suppression is forbidden`);
    }

    for (const specifier of importsFrom(source)) {
      if (specifier.includes("temp/") || specifier.includes("/src/")) {
        failures.push(`${relativeFile}: forbidden internal/deep import ${specifier}`);
      }

      const ownerRoot = packageRootFor(relativeFile);
      if (ownerRoot && specifier.startsWith(".")) {
        const resolved = path.resolve(path.dirname(file), specifier);
        const absoluteOwnerRoot = path.join(root, ownerRoot);
        if (
          resolved !== absoluteOwnerRoot &&
          !resolved.startsWith(`${absoluteOwnerRoot}${path.sep}`)
        ) {
          failures.push(`${relativeFile}: relative import escapes package boundary: ${specifier}`);
        }
      }

      if (relativeFile.startsWith("apps/desktop/src/renderer/")) {
        if (
          specifier === "electron" ||
          specifier.startsWith("node:") ||
          specifier.includes("/main/") ||
          specifier.includes("/preload/")
        ) {
          failures.push(`${relativeFile}: renderer privilege import ${specifier}`);
        }
      }

      const packageMatch = /^packages\/([^/]+)\//.exec(relativeFile);
      const importedPackage = packageNameFromSpecifier(specifier);
      if (packageMatch && importedPackage) {
        const owner = packageMatch[1];
        const allowed = packageDependencies.get(owner);
        if (!allowed || !allowed.has(importedPackage)) {
          failures.push(`${relativeFile}: ${owner} cannot depend on ${importedPackage}`);
        }
      }

      if (
        relativeFile.startsWith("packages/core/") &&
        (specifier === "electron" || specifier === "react" || specifier.startsWith("node:"))
      ) {
        failures.push(`${relativeFile}: core must remain runtime-neutral (${specifier})`);
      }
    }
  }

  return failures;
}

async function checkPackageEntryPoints() {
  const packagesDirectory = path.join(root, "packages");
  if (!(await exists(packagesDirectory))) return [];
  const failures = [];
  const entries = await readdir(packagesDirectory, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(packagesDirectory, entry.name, "package.json");
    if (!(await exists(manifestPath))) continue;
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (!manifest.exports || typeof manifest.exports !== "object") {
      failures.push(`packages/${entry.name}/package.json: package must declare public exports`);
    }
  }
  return failures;
}

async function checkCycles() {
  const roots = [];
  for (const directory of ["apps", "packages", "tools"]) {
    if (await exists(path.join(root, directory))) roots.push(directory);
  }
  if (roots.length === 0) return [];
  const graph = await madge(roots, {
    baseDir: root,
    excludeRegExp: [/[/\\]build[/\\]/u],
    fileExtensions: ["ts", "tsx", "js", "mjs", "cjs"],
    tsConfig: path.join(root, "tsconfig.json"),
  });
  return graph.circular().map((cycle) => `dependency cycle: ${cycle.join(" -> ")}`);
}

async function checkWorkflowActionPins() {
  const workflowsDirectory = path.join(root, ".github", "workflows");
  if (!(await exists(workflowsDirectory))) return [];

  const failures = [];
  const entries = await readdir(workflowsDirectory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !/\.ya?ml$/u.test(entry.name)) continue;

    const workflowPath = path.join(workflowsDirectory, entry.name);
    const workflow = await readFile(workflowPath, "utf8");
    const lines = workflow.split(/\r?\n/u);
    for (const [lineIndex, line] of lines.entries()) {
      const action = /^\s*uses:\s*([^\s#]+)/u.exec(line)?.[1];
      if (!action || action.startsWith("./") || action.startsWith("docker://")) continue;
      if (!/^[^@\s]+@[0-9a-f]{40}$/u.test(action)) {
        failures.push(
          `.github/workflows/${entry.name}:${String(lineIndex + 1)}: external action must use an immutable 40-character commit SHA (${action})`,
        );
      }
      if (action.startsWith("actions/checkout@")) {
        const remainingStep = lines
          .slice(lineIndex + 1)
          .findIndex((candidate) => /^\s+- name:/u.test(candidate));
        const end = remainingStep === -1 ? lines.length : lineIndex + 1 + remainingStep;
        if (
          !lines
            .slice(lineIndex + 1, end)
            .some((candidate) => /^\s+persist-credentials:\s+false\s*$/u.test(candidate))
        ) {
          failures.push(
            `.github/workflows/${entry.name}:${String(lineIndex + 1)}: checkout must disable persisted credentials`,
          );
        }
      }
    }
  }

  return failures;
}

async function checkDependencyPolicy() {
  const failures = [];
  const manifestPaths = [path.join(root, "package.json")];
  for (const topLevel of ["apps", "packages", "tools"]) {
    const directory = path.join(root, topLevel);
    if (!(await exists(directory))) continue;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(directory, entry.name, "package.json");
      if (await exists(manifestPath)) manifestPaths.push(manifestPath);
    }
  }

  const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
  const forbiddenSource = /^(?:git\+|https?:|file:|link:|github:|gitlab:|bitbucket:)/u;
  for (const manifestPath of manifestPaths) {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [name, specifier] of Object.entries(manifest[section] ?? {})) {
        if (
          typeof specifier !== "string" ||
          (specifier !== "workspace:*" && !exactVersion.test(specifier))
        ) {
          failures.push(
            `${path.relative(root, manifestPath)}: ${section}.${name} must use an exact version or workspace:*`,
          );
        }
      }
    }
    for (const [name, specifier] of Object.entries(manifest.peerDependencies ?? {})) {
      if (typeof specifier !== "string" || forbiddenSource.test(specifier)) {
        failures.push(
          `${path.relative(root, manifestPath)}: peerDependencies.${name} uses a forbidden source`,
        );
      }
    }
  }

  const lockfilePath = path.join(root, "pnpm-lock.yaml");
  if (await exists(lockfilePath)) {
    const lockfile = await readFile(lockfilePath, "utf8");
    for (const [lineIndex, line] of lockfile.split(/\r?\n/u).entries()) {
      if (/^ {4}resolution:/u.test(line) && !line.includes("integrity:")) {
        failures.push(
          `pnpm-lock.yaml:${String(lineIndex + 1)}: registry resolution is missing integrity`,
        );
      }
      const specifier = /^\s+specifier:\s+(.+)$/u.exec(line)?.[1];
      if (specifier !== undefined && forbiddenSource.test(specifier)) {
        failures.push(
          `pnpm-lock.yaml:${String(lineIndex + 1)}: dependency source is forbidden (${specifier})`,
        );
      }
    }
  }

  const workspacePath = path.join(root, "pnpm-workspace.yaml");
  if (await exists(workspacePath)) {
    const workspace = await readFile(workspacePath, "utf8");
    const builtDependencies =
      /^onlyBuiltDependencies:\s*\n((?:\s+-\s+.+\n?)*)/mu
        .exec(workspace)?.[1]
        ?.split(/\r?\n/u)
        .map((line) => /^\s+-\s+(.+)\s*$/u.exec(line)?.[1])
        .filter((name) => name !== undefined) ?? [];
    const expected = ["electron", "electron-winstaller", "esbuild", "unrs-resolver"];
    if (JSON.stringify([...builtDependencies].sort()) !== JSON.stringify(expected)) {
      failures.push(
        `pnpm-workspace.yaml: onlyBuiltDependencies must contain exactly ${expected.join(", ")}`,
      );
    }
  }

  return failures;
}

const forbiddenPaths = ["apps/server", "deploy/helm", "docker-compose.yml", "vendor"];
const failures = [
  ...(await checkSourceBoundaries()),
  ...(await checkPackageEntryPoints()),
  ...(await checkCycles()),
  ...(await checkWorkflowActionPins()),
  ...(await checkDependencyPolicy()),
];

for (const forbiddenPath of forbiddenPaths) {
  if (await exists(path.join(root, forbiddenPath))) {
    failures.push(`forbidden architecture path exists: ${forbiddenPath}`);
  }
}

if (failures.length > 0) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write("Architecture boundaries: OK\n");
}
