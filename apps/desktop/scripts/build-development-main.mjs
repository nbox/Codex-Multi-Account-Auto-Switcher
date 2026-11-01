import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

const workspaceRoot = path.resolve(import.meta.dirname, "../../..");
const desktopRoot = path.resolve(import.meta.dirname, "..");
const outputDirectory = path.join(desktopRoot, "build", "development-runtime", "main");
const workspacePackage = (name) => path.join(workspaceRoot, "packages", name, "src", "index.ts");

// Build-time metadata only: the running app never invokes git or reads its
// working tree. Do not include paths, branch names, diffs, or remote URLs.
const revision = spawnSync("git", ["rev-parse", "--short=12", "HEAD"], {
  cwd: workspaceRoot,
  encoding: "utf8",
  timeout: 5_000,
});
const revisionText = revision.status === 0 ? revision.stdout.trim() : "";
const dirty = spawnSync("git", ["diff-index", "--quiet", "HEAD", "--"], {
  cwd: workspaceRoot,
  timeout: 5_000,
});
const buildId =
  /^[a-f0-9]{12}$/u.test(revisionText) && (dirty.status === 0 || dirty.status === 1)
    ? `${revisionText}${dirty.status === 1 ? "-dirty" : ""}`
    : "unversioned";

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
  define: {
    __CODEX_SWITCHER_BUILD_ID__: JSON.stringify(buildId),
  },
  bundle: true,
  // Bundling does not discover new Worker(new URL(...)) dependencies. Keep the
  // worker next to the bundled index, where its import.meta.url resolves it.
  entryPoints: {
    index: "apps/desktop/src/main/index.ts",
    "usage-summary-read-worker": "apps/desktop/src/main/usage/usage-summary-read-worker.ts",
  },
  external: ["electron"],
  format: "esm",
  logLevel: "info",
  outdir: outputDirectory,
  platform: "node",
  sourcemap: true,
  target: "node22",
});

// The normal desktop build runs this script immediately after tsc. Stamp that
// production entry too, without introducing a runtime metadata file. Repeated
// builds replace only our own prefix; standalone tsc retains its safe fallback.
const productionEntry = path.join(desktopRoot, "dist", "main", "index.js");
try {
  const source = await readFile(productionEntry, "utf8");
  const unstamped = source.replace(
    /^const __CODEX_SWITCHER_BUILD_ID__ = "(?:[a-f0-9]{12}(?:-dirty)?|unversioned)"; /u,
    "",
  );
  await writeFile(
    productionEntry,
    `const __CODEX_SWITCHER_BUILD_ID__ = ${JSON.stringify(buildId)}; ${unstamped}`,
    "utf8",
  );
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}
