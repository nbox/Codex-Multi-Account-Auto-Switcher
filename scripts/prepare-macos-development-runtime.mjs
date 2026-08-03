import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const DEVELOPMENT_CACHE_ENVIRONMENT_KEY = "CODEX_SWITCHER_DEVELOPMENT_CACHE_DIRECTORY";

export function resolveMacosDevelopmentCacheDirectory({ environment, homeDirectory }) {
  const override = environment[DEVELOPMENT_CACHE_ENVIRONMENT_KEY];
  if (override !== undefined) {
    if (override.length === 0 || override.includes("\0") || !path.isAbsolute(override)) {
      throw new Error(`${DEVELOPMENT_CACHE_ENVIRONMENT_KEY} must be an absolute path`);
    }
    return path.normalize(override);
  }
  return path.join(homeDirectory, "Library", "Caches", "Codex Switcher", "Development");
}

function copyDirectory(source, destination) {
  cpSync(source, destination, {
    dereference: true,
    errorOnExist: false,
    force: true,
    recursive: true,
  });
}

export function prepareMacosDevelopmentRuntime({ cacheDirectory, workspaceRoot }) {
  if (process.platform !== "darwin") {
    throw new Error("The isolated development runtime is available only on macOS");
  }
  const runtimeDirectory = path.join(cacheDirectory, "runtime");
  const stagingDirectory = path.join(
    cacheDirectory,
    `.runtime-${String(process.pid)}-${randomUUID()}`,
  );
  const stagedDesktopDirectory = path.join(stagingDirectory, "apps", "desktop");
  const sourceDesktopDirectory = path.join(workspaceRoot, "apps", "desktop");

  mkdirSync(stagedDesktopDirectory, { recursive: true, mode: 0o700 });
  try {
    copyDirectory(
      path.join(sourceDesktopDirectory, "build", "development-runtime", "main"),
      path.join(stagedDesktopDirectory, "dist", "main"),
    );
    copyDirectory(
      path.join(sourceDesktopDirectory, "dist", "preload"),
      path.join(stagedDesktopDirectory, "dist", "preload"),
    );
    copyDirectory(
      path.join(sourceDesktopDirectory, "dist", "renderer"),
      path.join(stagedDesktopDirectory, "dist", "renderer"),
    );
    copyDirectory(
      path.join(sourceDesktopDirectory, "build", "icon.png"),
      path.join(stagedDesktopDirectory, "build", "icon.png"),
    );
    cpSync(
      path.join(workspaceRoot, "release-metadata.json"),
      path.join(stagingDirectory, "release-metadata.json"),
    );
    writeFileSync(
      path.join(stagedDesktopDirectory, "package.json"),
      `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );

    rmSync(runtimeDirectory, { force: true, recursive: true });
    renameSync(stagingDirectory, runtimeDirectory);
  } catch (error) {
    rmSync(stagingDirectory, { force: true, recursive: true });
    throw error;
  }

  return {
    applicationDirectory: path.join(runtimeDirectory, "apps", "desktop"),
    runtimeDirectory,
  };
}
