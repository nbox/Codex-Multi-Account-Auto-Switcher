const { existsSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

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
  console.error(error);
  process.exitCode = 1;
});
