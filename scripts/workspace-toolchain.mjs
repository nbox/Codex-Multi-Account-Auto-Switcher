import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ENGINE_PATTERN = /^>=(\d+\.\d+\.\d+) <(\d+)$/;
const PACKAGE_MANAGER_PATTERN = /^pnpm@(\d+\.\d+\.\d+)$/;

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (match === null) return undefined;
  return match.slice(1).map((part) => Number.parseInt(part, 10));
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    const difference = left[index] - right[index];
    if (difference !== 0) return difference;
  }
  return 0;
}

export function nodeVersionSatisfiesEngine(version, engine) {
  const versionParts = parseVersion(version);
  const engineMatch = ENGINE_PATTERN.exec(engine);
  const minimumParts = engineMatch === null ? undefined : parseVersion(engineMatch[1]);
  if (versionParts === undefined || engineMatch === null || minimumParts === undefined)
    return false;
  const upperMajor = Number.parseInt(engineMatch[2], 10);
  return compareVersions(versionParts, minimumParts) >= 0 && versionParts[0] < upperMajor;
}

export function resolveCorepackExecutable(nodeExecutable, platform) {
  const platformPath = platform === "win32" ? path.win32 : path;
  return platformPath.join(
    platformPath.dirname(nodeExecutable),
    platform === "win32" ? "corepack.cmd" : "corepack",
  );
}

export function resolvePinnedPnpmCommand(nodeExecutable, platform, arguments_) {
  const corepackExecutable = resolveCorepackExecutable(nodeExecutable, platform);
  if (platform !== "win32") return [corepackExecutable, ["pnpm", ...arguments_]];

  // Node does not directly spawn a .cmd file on Windows. Use the same Corepack
  // entry point as the pinned Node distribution's shim, without a shell.
  const entryPoint = path.win32.join(
    path.win32.dirname(corepackExecutable),
    "node_modules",
    "corepack",
    "dist",
    "corepack.js",
  );
  return [nodeExecutable, [entryPoint, "pnpm", ...arguments_]];
}

export function createToolchainEnvironment({ environment, nodeExecutable, platform }) {
  const result = {
    ...environment,
    COREPACK_DEFAULT_TO_LATEST: "0",
  };
  const pathKey =
    platform === "win32"
      ? (Object.keys(environment).find((key) => key.toLowerCase() === "path") ?? "Path")
      : "PATH";
  const platformPath = platform === "win32" ? path.win32 : path;
  const nodeDirectory = platformPath.dirname(nodeExecutable);
  const existingPath = environment[pathKey];
  result[pathKey] =
    existingPath === undefined || existingPath.length === 0
      ? nodeDirectory
      : `${nodeDirectory}${platformPath.delimiter}${existingPath}`;
  return result;
}

export function createPnpmShim({ corepackExecutable, directory, platform }) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  if (platform === "win32") {
    const shimPath = path.join(directory, "pnpm.cmd");
    writeFileSync(shimPath, `@"${corepackExecutable}" pnpm %*\r\n`, {
      encoding: "utf8",
      mode: 0o700,
    });
    return shimPath;
  }
  const shimPath = path.join(directory, "pnpm");
  writeFileSync(
    shimPath,
    [
      "#!/usr/bin/env node",
      'const { spawnSync } = require("node:child_process");',
      `const result = spawnSync(${JSON.stringify(corepackExecutable)}, ["pnpm", ...process.argv.slice(2)], { stdio: "inherit" });`,
      "if (result.error !== undefined) throw result.error;",
      "process.exit(result.status ?? 1);",
      "",
    ].join("\n"),
    { encoding: "utf8", mode: 0o700 },
  );
  return shimPath;
}

export function inspectWorkspaceToolchain({
  nodeExecutable = process.execPath,
  nodeVersion = process.versions.node,
  platform = process.platform,
  workspaceRoot,
}) {
  const manifest = JSON.parse(readFileSync(path.join(workspaceRoot, "package.json"), "utf8"));
  const nodeEngine = manifest.engines?.node;
  const packageManager = manifest.packageManager;
  if (typeof nodeEngine !== "string" || !nodeVersionSatisfiesEngine(nodeVersion, nodeEngine)) {
    const pinnedNode = readFileSync(path.join(workspaceRoot, ".nvmrc"), "utf8").trim();
    throw new Error(
      `Unsupported Node.js ${nodeVersion}. Use Node.js ${pinnedNode} from .nvmrc (run "nvm install && nvm use").`,
    );
  }
  const packageManagerMatch =
    typeof packageManager === "string" ? PACKAGE_MANAGER_PATTERN.exec(packageManager) : null;
  if (packageManagerMatch === null) {
    throw new Error('package.json must pin pnpm with an exact "packageManager" version');
  }
  const corepackExecutable = resolveCorepackExecutable(nodeExecutable, platform);
  if (!existsSync(corepackExecutable)) {
    throw new Error(
      `Corepack was not found next to the active Node.js executable (${nodeExecutable}). Reinstall Node.js from .nvmrc.`,
    );
  }
  return {
    corepackExecutable,
    nodeEngine,
    nodeVersion,
    pnpmVersion: packageManagerMatch[1],
  };
}

export function runPinnedPnpm(
  arguments_,
  {
    cwd,
    environment = process.env,
    nodeExecutable = process.execPath,
    nodeVersion = process.versions.node,
    platform = process.platform,
  },
) {
  const toolchain = inspectWorkspaceToolchain({
    nodeExecutable,
    nodeVersion,
    platform,
    workspaceRoot: cwd,
  });
  const [command, args] = resolvePinnedPnpmCommand(nodeExecutable, platform, arguments_);
  const result = spawnSync(command, args, {
    cwd,
    env: createToolchainEnvironment({ environment, nodeExecutable, platform }),
    stdio: "inherit",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `pnpm ${arguments_.join(" ")} failed with exit code ${String(result.status ?? 1)}`,
    );
  }
  return toolchain;
}

export function createWorkspaceInstallArguments() {
  return ["install", "--frozen-lockfile", "--config.confirmModulesPurge=false"];
}

export function installWorkspace(options) {
  return runPinnedPnpm(createWorkspaceInstallArguments(), options);
}
