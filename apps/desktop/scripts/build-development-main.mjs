import { mkdir } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

const workspaceRoot = path.resolve(import.meta.dirname, "../../..");
const desktopRoot = path.resolve(import.meta.dirname, "..");
const outputDirectory = path.join(desktopRoot, "build", "development-runtime", "main");
const workspacePackage = (name) => path.join(workspaceRoot, "packages", name, "src", "index.ts");

await mkdir(outputDirectory, { recursive: true });
await build({
  absWorkingDir: workspaceRoot,
  alias: {
    "@codex-switcher/auth": workspacePackage("auth"),
    "@codex-switcher/codex-integration": workspacePackage("codex-integration"),
    "@codex-switcher/core": workspacePackage("core"),
    "@codex-switcher/diagnostics": workspacePackage("diagnostics"),
    "@codex-switcher/localization": workspacePackage("localization"),
    "@codex-switcher/platform-node": workspacePackage("platform-node"),
    "@codex-switcher/router": workspacePackage("router"),
    "@codex-switcher/shared-ipc": workspacePackage("shared-ipc"),
    "@codex-switcher/storage": workspacePackage("storage"),
  },
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  bundle: true,
  entryPoints: ["apps/desktop/src/main/index.ts"],
  external: ["electron"],
  format: "esm",
  logLevel: "info",
  outfile: path.join(outputDirectory, "index.js"),
  platform: "node",
  sourcemap: true,
  target: "node22",
});
