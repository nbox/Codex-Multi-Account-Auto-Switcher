#!/usr/bin/env node

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { prepareMacosDevelopmentLauncher } from "./prepare-macos-development-launcher.mjs";

if (process.platform !== "darwin") {
  throw new Error("The development launcher packaging check is available only on macOS");
}

const workspaceRoot = path.resolve(import.meta.dirname, "..");
const desktopDirectory = path.join(workspaceRoot, "apps", "desktop");
const requireFromDesktop = createRequire(path.join(desktopDirectory, "package.json"));
const electronExecutable = requireFromDesktop("electron");
const electronVersion = requireFromDesktop("electron/package.json").version;
const cacheDirectory = mkdtempSync(
  path.join(realpathSync(os.tmpdir()), "codex-switcher-launcher-check-"),
);

try {
  const launcher = prepareMacosDevelopmentLauncher({
    cacheDirectory,
    electronExecutable,
    electronVersion,
    registerWithLaunchServices: false,
    workspaceRoot,
  });
  process.stdout.write(`Development launcher verified: ${launcher.appPath}\n`);
} finally {
  rmSync(cacheDirectory, { force: true, recursive: true });
}
