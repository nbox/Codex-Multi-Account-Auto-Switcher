#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const workspaceRoot = path.resolve(import.meta.dirname, "..");
const build = spawnSync(process.execPath, [path.join(import.meta.dirname, "build-workspace.mjs")], {
  cwd: workspaceRoot,
  env: {
    ...process.env,
    CODEX_SWITCHER_RENDERER_DEVELOPMENT: "1",
    CODEX_SWITCHER_RENDERER_PROFILING: "1",
  },
  stdio: "inherit",
});

if (build.error !== undefined) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);

await import(pathToFileURL(path.join(import.meta.dirname, "start-desktop-development.mjs")).href);
