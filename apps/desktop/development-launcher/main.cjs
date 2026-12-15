const { existsSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const electron = require("electron");

electron.app.setName("Codex Switcher");
// Keep OAuth callbacks from selecting an installed production app while the
// development launcher is running.
process.env.CODEX_SWITCHER_PROTOCOL_SCHEME = "codex-switcher-dev";

const applicationDirectory = process.env.CODEX_SWITCHER_DEVELOPMENT_APP_PATH;
if (
  typeof applicationDirectory !== "string" ||
  !path.isAbsolute(applicationDirectory) ||
  applicationDirectory.includes("\0")
) {
  throw new Error("CODEX_SWITCHER_DEVELOPMENT_APP_PATH must be an absolute path");
}
const mainEntry = path.join(applicationDirectory, "dist", "main", "index.js");
if (!existsSync(mainEntry)) {
  throw new Error(`The built desktop main entry is missing: ${mainEntry}`);
}

void import(pathToFileURL(mainEntry).href).catch((error) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : "Desktop bootstrap failed";
  process.stderr.write(`${message}\n`);
  electron.app.exit(1);
});
