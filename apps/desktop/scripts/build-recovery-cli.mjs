import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

const workspaceRoot = path.resolve(import.meta.dirname, "../../..");
const desktopRoot = path.resolve(import.meta.dirname, "..");
const outputDirectory = path.join(desktopRoot, "build", "codex-routerctl");
const metadata = JSON.parse(
  await readFile(path.join(workspaceRoot, "release-metadata.json"), "utf8"),
);
const bundleName = metadata.product?.bundleName;
const executableName = metadata.product?.executableName;

for (const [label, value] of [
  ["bundleName", bundleName],
  ["executableName", executableName],
]) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    value.includes("\n") ||
    value.includes("\r") ||
    value.includes('"')
  ) {
    throw new Error(`Release metadata ${label} is unsafe for a recovery launcher`);
  }
}

await mkdir(outputDirectory, { recursive: true });
await build({
  absWorkingDir: workspaceRoot,
  alias: {
    "@codex-switcher/codex-integration": path.join(
      workspaceRoot,
      "packages/codex-integration/src/index.ts",
    ),
    "@codex-switcher/core": path.join(workspaceRoot, "packages/core/src/index.ts"),
    "@codex-switcher/diagnostics": path.join(workspaceRoot, "packages/diagnostics/src/index.ts"),
    "@codex-switcher/platform-node": path.join(
      workspaceRoot,
      "packages/platform-node/src/index.ts",
    ),
  },
  bundle: true,
  entryPoints: ["tools/codex-routerctl/src/index.ts"],
  format: "esm",
  logLevel: "info",
  outfile: path.join(outputDirectory, "codex-routerctl.mjs"),
  platform: "node",
  target: "node22",
});

const macosLauncher = `#!/bin/sh
set -eu

launcher_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
contents_dir="$(CDPATH= cd -- "$launcher_dir/../.." && pwd)"

ELECTRON_RUN_AS_NODE=1 exec "$contents_dir/MacOS/${bundleName}" \\
  "$launcher_dir/codex-routerctl.mjs" "$@"
`;
const windowsLauncher = `@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\\..\\${executableName}.exe" "%~dp0codex-routerctl.mjs" %*
exit /b %ERRORLEVEL%
`;
const macosLauncherPath = path.join(outputDirectory, "codex-routerctl");
await writeFile(macosLauncherPath, macosLauncher, { encoding: "utf8", mode: 0o755 });
await chmod(macosLauncherPath, 0o755);
await writeFile(path.join(outputDirectory, "codex-routerctl.cmd"), windowsLauncher, "utf8");
