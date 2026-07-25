#!/usr/bin/env node

import { spawn } from "node:child_process";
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

const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
environment.CODEX_SWITCHER_DEV_TRACE ??= "1";

const child = spawn(electronExecutable, [desktopDirectory], {
  cwd: desktopDirectory,
  detached: true,
  env: environment,
  stdio: "ignore",
});
let launchError = null;
let exitCode = null;
child.once("error", (error) => {
  launchError = error;
});
child.once("exit", (code) => {
  exitCode = code;
});
child.unref();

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
    process.exit(0);
  }
  if (launchError !== null || exitCode !== null) break;
}

if (launchError !== null) throw launchError;
throw new Error(
  exitCode === null
    ? `Codex Switcher did not become healthy at ${healthUrl}`
    : `Codex Switcher exited before becoming healthy (exit code ${String(exitCode)})`,
);
