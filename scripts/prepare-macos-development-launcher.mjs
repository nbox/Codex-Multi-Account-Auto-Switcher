import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  createPnpmShim,
  createToolchainEnvironment,
  inspectWorkspaceToolchain,
} from "./workspace-toolchain.mjs";

const DISPLAY_NAME = "Codex Switcher";
const LAUNCHER_SCHEMA_VERSION = 1;
const LAUNCH_SERVICES_REGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

function sha256Files(filePaths) {
  const hash = createHash("sha256");
  for (const filePath of filePaths) hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function bundleIsValid(appPath) {
  const verification = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], {
    stdio: "ignore",
  });
  return (
    verification.status === 0 && existsSync(path.join(appPath, "Contents", "MacOS", DISPLAY_NAME))
  );
}

function launcherIsValid(appPath, metadataPath, expectedMetadata) {
  try {
    const actualMetadata = JSON.parse(readFileSync(metadataPath, "utf8"));
    if (JSON.stringify(actualMetadata) !== JSON.stringify(expectedMetadata)) return false;
    return bundleIsValid(appPath);
  } catch {
    return false;
  }
}

function registerLauncher(appPath) {
  const registration = spawnSync(LAUNCH_SERVICES_REGISTER, ["-f", appPath], { stdio: "ignore" });
  if (registration.error !== undefined) throw registration.error;
  if (registration.status !== 0) {
    throw new Error(
      `LaunchServices registration failed with exit code ${String(registration.status ?? 1)}`,
    );
  }
}

export function prepareMacosDevelopmentLauncher(options) {
  if (process.platform !== "darwin") {
    throw new Error("The branded development launcher is available only on macOS");
  }
  const launcherProject = path.join(
    options.workspaceRoot,
    "apps",
    "desktop",
    "development-launcher",
  );
  const outputDirectory = path.join(options.cacheDirectory, "launcher");
  const appPath = path.join(outputDirectory, `${DISPLAY_NAME}.app`);
  const metadataPath = path.join(outputDirectory, "launcher-metadata.json");
  const expectedMetadata = {
    schemaVersion: LAUNCHER_SCHEMA_VERSION,
    electronExecutableSha256: sha256Files([options.electronExecutable]),
    launcherSourceSha256: sha256Files([
      path.join(launcherProject, "electron-builder.config.mjs"),
      path.join(launcherProject, "development-runtime.json"),
      path.join(launcherProject, "main.cjs"),
      path.join(launcherProject, "package.json"),
      path.join(options.workspaceRoot, "apps", "desktop", "build", "icon.icns"),
      path.join(options.workspaceRoot, "apps", "desktop", "scripts", "after-pack.cjs"),
    ]),
  };

  if (launcherIsValid(appPath, metadataPath, expectedMetadata)) {
    if (options.registerWithLaunchServices !== false) registerLauncher(appPath);
    return {
      appPath,
      executablePath: path.join(appPath, "Contents", "MacOS", DISPLAY_NAME),
      reused: true,
    };
  }

  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  const stagingDirectory = path.join(
    options.cacheDirectory,
    `.development-launcher-${String(process.pid)}-${randomUUID()}`,
  );
  const toolchainDirectory = path.join(
    options.cacheDirectory,
    `.development-toolchain-${String(process.pid)}-${randomUUID()}`,
  );
  const toolchain = inspectWorkspaceToolchain({ workspaceRoot: options.workspaceRoot });
  createPnpmShim({
    corepackExecutable: toolchain.corepackExecutable,
    directory: toolchainDirectory,
    platform: process.platform,
  });
  const toolchainEnvironment = createToolchainEnvironment({
    environment: process.env,
    nodeExecutable: process.execPath,
    platform: process.platform,
  });
  toolchainEnvironment.PATH = `${toolchainDirectory}${path.delimiter}${toolchainEnvironment.PATH ?? ""}`;
  try {
    const packaged = spawnSync(
      toolchain.corepackExecutable,
      [
        "pnpm",
        "--dir",
        path.join(options.workspaceRoot, "apps", "desktop"),
        "exec",
        "electron-builder",
        "--projectDir",
        launcherProject,
        "--config",
        "electron-builder.config.mjs",
        "--dir",
        "--mac",
        `--${process.arch === "arm64" ? "arm64" : "x64"}`,
        "--publish",
        "never",
      ],
      {
        cwd: options.workspaceRoot,
        env: {
          ...toolchainEnvironment,
          CODEX_SWITCHER_DEVELOPMENT_ELECTRON_VERSION: options.electronVersion,
          CODEX_SWITCHER_DEVELOPMENT_LAUNCHER_OUTPUT: stagingDirectory,
        },
        stdio: "inherit",
      },
    );
    if (packaged.error !== undefined) throw packaged.error;
    if (packaged.status !== 0) {
      throw new Error(
        `The macOS development launcher build failed with exit code ${String(packaged.status ?? 1)}`,
      );
    }
    const packagedAppPath = path.join(
      stagingDirectory,
      process.arch === "arm64" ? "mac-arm64" : "mac",
      `${DISPLAY_NAME}.app`,
    );
    if (!bundleIsValid(packagedAppPath)) {
      throw new Error("The generated macOS development launcher is invalid");
    }
    rmSync(appPath, { recursive: true, force: true });
    renameSync(packagedAppPath, appPath);
    writeFileSync(metadataPath, `${JSON.stringify(expectedMetadata, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } finally {
    rmSync(stagingDirectory, { recursive: true, force: true });
    rmSync(toolchainDirectory, { recursive: true, force: true });
  }

  if (options.registerWithLaunchServices !== false) registerLauncher(appPath);
  rmSync(path.join(options.workspaceRoot, "temp", "development-launcher"), {
    recursive: true,
    force: true,
  });

  return {
    appPath,
    executablePath: path.join(appPath, "Contents", "MacOS", DISPLAY_NAME),
    reused: false,
  };
}
