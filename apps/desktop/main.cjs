const electron = require("electron");
const path = require("node:path");

const SAFE_STORAGE_APPLICATION_NAME = "Codex Switcher";
const APPLICATION_DATA_DIRECTORY_NAME = "Codex Multi-Account Auto-Switcher";

electron.app.setName(SAFE_STORAGE_APPLICATION_NAME);
// Set the persistent profile before app.whenReady(). The recovery CLI resolves
// the same canonical directory independently of Electron's display name.
if (
  !process.argv.some(
    (argument) => argument === "--user-data-dir" || argument.startsWith("--user-data-dir="),
  )
) {
  electron.app.setPath(
    "userData",
    path.join(electron.app.getPath("appData"), APPLICATION_DATA_DIRECTORY_NAME),
  );
}

void import("./dist/main/index.js").catch((error) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : "Desktop bootstrap failed";
  process.stderr.write(`${message}\n`);
  electron.app.exit(1);
});
