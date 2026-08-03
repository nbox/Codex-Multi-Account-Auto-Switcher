const electron = require("electron");

const SAFE_STORAGE_APPLICATION_NAME = "Codex Switcher";

electron.app.setName(SAFE_STORAGE_APPLICATION_NAME);

void import("./dist/main/index.js").catch((error) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : "Desktop bootstrap failed";
  process.stderr.write(`${message}\n`);
  electron.app.exit(1);
});
