// Screenshot-only shell. Never loads the production main process or its credential storage.
const { app, BrowserWindow, session } = require("electron");

if (!process.env.SWITCHER_SCREENSHOT_PROFILE) throw new Error("An isolated profile is required");
app.setPath("userData", process.env.SWITCHER_SCREENSHOT_PROFILE);
let screenshotWindow;
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const protocol = new URL(details.url).protocol;
    const local = new URL(details.url).hostname === "127.0.0.1";
    callback({ cancel: !local && !["about:", "data:", "devtools:"].includes(protocol) });
  });
  screenshotWindow = new BrowserWindow({
    show: false,
    width: 1600,
    height: 1100,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  void screenshotWindow.loadURL("about:blank");
});
app.on("window-all-closed", () => app.quit());
