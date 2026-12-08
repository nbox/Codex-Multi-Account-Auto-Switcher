import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const desktop = path.join(root, "apps/desktop");
const requireDesktop = createRequire(path.join(desktop, "package.json"));
const requireRoot = createRequire(path.join(root, "package.json"));
const { createServer } = await import(requireDesktop.resolve("vite"));
const { _electron: electron } = requireRoot("@playwright/test");
const profile = await mkdtemp(path.join(os.tmpdir(), "switcher-readme-electron-"));
const output = path.join(root, "docs/assets/screenshots");
let server;
let application;
try {
  server = await createServer({
    root: desktop,
    configFile: path.join(desktop, "vite.config.ts"),
    // Load the shipped UI rather than forcing development-only panels.
    define: {
      "import.meta.env.DEV": "false",
      "import.meta.env.CODEX_SWITCHER_RENDERER_DEVELOPMENT": "false",
    },
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const relativeExecutable = (
    await readFile(path.join(desktop, "node_modules/electron/path.txt"), "utf8")
  ).trim();
  application = await electron.launch({
    executablePath: path.join(desktop, "node_modules/electron/dist", relativeExecutable),
    args: [path.join(root, "tests/electron/readme-window.cjs"), "--force-device-scale-factor=2"],
    cwd: root,
    timeout: 30_000,
    env: { ...process.env, SWITCHER_SCREENSHOT_PROFILE: profile },
  });
  const page = await application.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mkdir(output, { recursive: true });
  for (const [route, filename, selector] of [
    ["dashboard", "dashboard.png", ".account-list"],
    ["integration", "automatic-routing.png", "#automatic-routing-title"],
    ["settings", "settings.png", ".settings-panel"],
  ]) {
    await page.goto(`${origin}readme-preview.html#/${route}`);
    await page.locator(selector).waitFor({ timeout: 20_000 });
    await page.locator('[aria-busy="true"]').waitFor({ state: "hidden", timeout: 10_000 });
    await page.evaluate(() => globalThis.document.fonts.ready);
    if (await page.locator('[role="alert"]').count()) throw new Error(`UI error on ${route}`);
    if (errors.length) throw new Error(errors.join("\n"));
    if (
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isVisible(),
      )
    ) {
      throw new Error("Screenshot window unexpectedly became visible");
    }
    await page.screenshot({
      path: path.join(output, filename),
      fullPage: true,
      animations: "disabled",
    });
    console.log(`Saved ${filename}: ${await page.title()}`);
  }
} finally {
  await application?.close();
  await server?.close();
  await rm(profile, { recursive: true, force: true });
}
