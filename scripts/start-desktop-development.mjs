#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const workspaceRoot = path.resolve(import.meta.dirname, "..");
const desktopDirectory = path.join(workspaceRoot, "apps", "desktop");
const requireFromDesktop = createRequire(path.join(desktopDirectory, "package.json"));
const electronExecutable = requireFromDesktop("electron");
const configuredPort = Number.parseInt(process.env.CODEX_SWITCHER_ROUTER_PORT ?? "1456", 10);
const routerPort =
  Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65_535
    ? configuredPort
    : 1456;
const healthUrl = `http://127.0.0.1:${String(routerPort)}/health`;
const foreground = process.argv.includes("--foreground");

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

function prepareMacosDevelopmentBundle() {
  const architecture = process.arch === "arm64" ? "arm64" : "x64";
  const corepack = process.platform === "win32" ? "corepack.cmd" : "corepack";
  const packaged = spawnSync(
    corepack,
    [
      "pnpm",
      "--dir",
      desktopDirectory,
      "exec",
      "electron-builder",
      "--config",
      "electron-builder.development.config.mjs",
      "--dir",
      "--mac",
      `--${architecture}`,
      "--publish",
      "never",
    ],
    { cwd: workspaceRoot, env: process.env, stdio: "inherit" },
  );
  if (packaged.error !== undefined) throw packaged.error;
  if (packaged.status !== 0) process.exit(packaged.status ?? 1);
  const outputDirectory = architecture === "arm64" ? "mac-arm64" : "mac";
  return path.join(
    workspaceRoot,
    "temp",
    "development-package",
    outputDirectory,
    "Codex Switcher.app",
    "Contents",
    "MacOS",
    "Codex Switcher",
  );
}

const launchExecutable =
  process.platform === "darwin" ? prepareMacosDevelopmentBundle() : electronExecutable;
const launchArguments = process.platform === "darwin" ? [] : [desktopDirectory];

const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
environment.CODEX_SWITCHER_DEV_TRACE ??= "1";

const child = spawn(launchExecutable, launchArguments, {
  cwd: desktopDirectory,
  detached: !foreground,
  env: environment,
  stdio: foreground ? "inherit" : "ignore",
});
let launchError = null;
let exitCode = null;
child.once("error", (error) => {
  launchError = error;
});
child.once("exit", (code) => {
  exitCode = code;
});
if (!foreground) child.unref();

for (let attempt = 0; attempt < 50; attempt += 1) {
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
    if (!foreground) process.exit(0);
    if (launchError !== null) throw launchError;
    if (exitCode !== null) process.exit(exitCode);
    const completed = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 0));
    });
    process.exit(completed);
  }
  if (launchError !== null || exitCode !== null) break;
}

if (launchError !== null) throw launchError;
throw new Error(
  exitCode === null
    ? `Codex Switcher did not become healthy at ${healthUrl}`
    : `Codex Switcher exited before becoming healthy (exit code ${String(exitCode)})`,
);
