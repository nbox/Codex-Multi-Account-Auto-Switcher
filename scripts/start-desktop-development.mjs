#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { prepareMacosDevelopmentLauncher } from "./prepare-macos-development-launcher.mjs";
import {
  prepareMacosDevelopmentRuntime,
  resolveMacosDevelopmentCacheDirectory,
} from "./prepare-macos-development-runtime.mjs";

const workspaceRoot = path.resolve(import.meta.dirname, "..");
const desktopDirectory = path.join(workspaceRoot, "apps", "desktop");
const requireFromDesktop = createRequire(path.join(desktopDirectory, "package.json"));
const electronExecutable = requireFromDesktop("electron");
const electronVersion = requireFromDesktop("electron/package.json").version;
const configuredPort = Number.parseInt(process.env.CODEX_SWITCHER_ROUTER_PORT ?? "1456", 10);
const routerPort =
  Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65_535
    ? configuredPort
    : 1456;
const healthUrl = `http://127.0.0.1:${String(routerPort)}/health`;
const foreground = process.argv.includes("--foreground");
const startupTimeoutMs = 30_000;

async function routerIsHealthy() {
  try {
    const response = await fetch(healthUrl, {
      method: "GET",
      signal: AbortSignal.timeout(750),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.status === "ok";
  } catch {
    return false;
  }
}

if (await routerIsHealthy()) {
  process.stdout.write(`Codex Switcher is already running (${healthUrl}).\n`);
  process.exit(0);
}

if (typeof electronExecutable !== "string" || !path.isAbsolute(electronExecutable)) {
  throw new Error("Unable to resolve the workspace Electron executable");
}

const macosCacheDirectory =
  process.platform === "darwin"
    ? resolveMacosDevelopmentCacheDirectory({
        environment: process.env,
        homeDirectory: os.homedir(),
      })
    : undefined;
const macosRuntime =
  macosCacheDirectory === undefined
    ? undefined
    : prepareMacosDevelopmentRuntime({
        cacheDirectory: macosCacheDirectory,
        workspaceRoot,
      });
const macosLauncher =
  macosCacheDirectory === undefined
    ? undefined
    : prepareMacosDevelopmentLauncher({
        cacheDirectory: macosCacheDirectory,
        electronExecutable,
        electronVersion,
        workspaceRoot,
      });
if (macosLauncher !== undefined) {
  process.stdout.write(
    macosLauncher.reused
      ? "Reusing the stable Codex Switcher macOS development launcher.\n"
      : "Created the stable Codex Switcher macOS development launcher.\n",
  );
}
const launchExecutable = macosLauncher?.executablePath ?? electronExecutable;
const launchArguments = [desktopDirectory];

const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
environment.CODEX_SWITCHER_DEV_TRACE ??= "1";
// Development callbacks must never resolve to an installed production app,
// regardless of whether the platform uses the macOS launcher or raw Electron.
environment.CODEX_SWITCHER_PROTOCOL_SCHEME = "codex-switcher-dev";
environment.CODEX_SWITCHER_DEVELOPMENT_APP_PATH =
  macosRuntime?.applicationDirectory ?? desktopDirectory;

let launchError = null;
let exitCode = null;
let child;
if (macosLauncher !== undefined && !foreground) {
  const opened = spawnSync("/usr/bin/open", ["-n", macosLauncher.appPath], {
    cwd: desktopDirectory,
    env: environment,
    stdio: "inherit",
  });
  if (opened.error !== undefined) throw opened.error;
  if (opened.status !== 0) {
    throw new Error(
      `macOS could not open Codex Switcher (exit code ${String(opened.status ?? 1)})`,
    );
  }
} else {
  const command = macosLauncher === undefined ? launchExecutable : "/usr/bin/open";
  const args = macosLauncher === undefined ? launchArguments : ["-n", "-W", macosLauncher.appPath];
  child = spawn(command, args, {
    cwd: desktopDirectory,
    detached: macosLauncher === undefined && !foreground,
    env: environment,
    stdio: foreground ? "inherit" : "ignore",
  });
  child.once("error", (error) => {
    launchError = error;
  });
  child.once("exit", (code) => {
    exitCode = code;
  });
}
const startupDeadline = Date.now() + startupTimeoutMs;
while (Date.now() < startupDeadline) {
  await new Promise((resolve) => setTimeout(resolve, 200));
  if (await routerIsHealthy()) {
    process.stdout.write(
      [
        `Codex Switcher started independently (${healthUrl}).`,
        "Closing or restarting Codex will not stop this development instance.",
        "Use the tray menu to quit it. Operational logs remain in the documented application log.",
        "",
      ].join("\n"),
    );
    if (!foreground) {
      child?.unref();
      process.exit(0);
    }
    if (launchError !== null) throw launchError;
    if (exitCode !== null) process.exit(exitCode);
    const completed = await new Promise((resolve, reject) => {
      if (child === undefined) return resolve(0);
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 0));
    });
    process.exit(completed);
  }
  if (launchError !== null || exitCode !== null) break;
}

if (launchError !== null) throw launchError;
if (macosLauncher !== undefined && exitCode === null) {
  const escapedExecutable = macosLauncher.executablePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const terminated = spawnSync(
    "/usr/bin/pkill",
    ["-TERM", "-f", `^${escapedExecutable}(?:\\s|$)`],
    { stdio: "ignore" },
  );
  if (terminated.error !== undefined) throw terminated.error;
} else if (exitCode === null && child !== undefined) {
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
}
throw new Error(
  exitCode === null
    ? `Codex Switcher did not become healthy at ${healthUrl} within ${String(startupTimeoutMs / 1_000)} seconds; the stalled development process was stopped`
    : `Codex Switcher exited before becoming healthy (exit code ${String(exitCode)})`,
);
