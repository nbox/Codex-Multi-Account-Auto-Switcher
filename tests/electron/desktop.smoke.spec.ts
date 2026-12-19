import { access, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";

const workspaceRoot = fileURLToPath(new URL("../../", import.meta.url));
const desktopDirectory = path.join(workspaceRoot, "apps", "desktop");
const electronPackageDirectory = path.join(desktopDirectory, "node_modules", "electron");

async function resolveElectronExecutable(): Promise<string> {
  const relativeExecutable = (
    await readFile(path.join(electronPackageDirectory, "path.txt"), "utf8")
  ).trim();
  if (!relativeExecutable) throw new Error("Electron path.txt is empty");
  return path.join(electronPackageDirectory, "dist", relativeExecutable);
}

test("opens the desktop shell, keeps the service alive when hidden, and shuts down cleanly", async () => {
  let electronApplication: ElectronApplication | undefined;
  let healthOrigin: string | undefined;
  const userDataDirectory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-electron-smoke-"));
  const codexHome = path.join(userDataDirectory, "codex-home");
  await mkdir(codexHome, { recursive: true });
  const packagedExecutable = process.env["PACKAGED_APP_PATH"];

  try {
    electronApplication = await electron.launch({
      args:
        packagedExecutable === undefined
          ? [".", `--user-data-dir=${userDataDirectory}`]
          : [`--user-data-dir=${userDataDirectory}`],
      cwd: desktopDirectory,
      env: {
        ...process.env,
        CODEX_HOME: codexHome,
        CODEX_SWITCHER_DATA_DIRECTORY: userDataDirectory,
        CODEX_SWITCHER_ROUTER_PORT: "0",
        DESKTOP_RENDERER_URL: "",
      },
      executablePath: packagedExecutable ?? (await resolveElectronExecutable()),
    });

    const page = await electronApplication.firstWindow();
    const actualUserDataDirectory = await electronApplication.evaluate(({ app }) =>
      app.getPath("userData"),
    );
    expect(await realpath(actualUserDataDirectory)).toBe(await realpath(userDataDirectory));
    await expect(
      access(path.join(actualUserDataDirectory, "metadata.sqlite3")),
    ).resolves.toBeUndefined();
    await expect(page).toHaveTitle("Codex Switcher");
    await expect(page.getByRole("region", { name: "Current status" })).toBeVisible();
    await expect(page.locator("#accounts-list-title")).toBeVisible();
    await expect(page.locator(".account-list, .accounts-empty")).toBeVisible();
    await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+F`);
    const findBar = page.getByRole("search");
    await expect(findBar).toBeVisible();
    await page.getByRole("searchbox").fill("Accounts");
    await expect(findBar).not.toContainText("No matches");
    await page.keyboard.press("Escape");
    await expect(findBar).toBeHidden();
    const accountsToolbar = page.locator(".accounts-toolbar");
    // Hosted runners can open a narrower window than a local desktop.
    // Verify both layouts at explicit widths rather than assuming one height.
    for (const [width, direction] of [
      [960, "column"],
      [1_400, "row"],
    ] as const) {
      await page.setViewportSize({ width, height: 820 });
      await expect(accountsToolbar).toHaveCSS("flex-direction", direction);
      expect(
        await accountsToolbar.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
    await page.locator('nav a[href="#/settings"]').click();
    const version = await electronApplication.evaluate(({ app }) => app.getVersion());
    await expect(page.getByText(`Switcher version ${version}`)).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Storage limit" })).toBeEnabled();
    await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("ru");
    await expect(page.getByText(`Версия Switcher ${version}`)).toBeVisible();
    for (const width of [760, 960, 1_400]) {
      await page.setViewportSize({ width, height: 820 });
      expect(
        await page
          .locator(".settings-row")
          .evaluateAll((rows) => rows.every((row) => row.scrollWidth <= row.clientWidth + 1)),
      ).toBe(true);
    }
    await page.getByRole("combobox", { name: "Язык", exact: true }).selectOption("en");
    await expect(page.getByText(`Switcher version ${version}`)).toBeVisible();
    await page.locator('nav a[href="#/usage"]').click();
    await expect(page.locator("#usage-title")).toBeVisible();
    await expect(page.locator(".usage-panel")).toHaveAttribute("aria-busy", "false");
    await expect(
      page.locator(".usage-panel > .usage-summary-grid .summary-card strong"),
    ).toHaveText(["0", "0", "0", "0", "0"]);
    await expect(page.locator(".usage-account-tokens .usage-summary-grid")).toBeVisible();
    await expect(page.locator(".usage-panel [role='alert']")).toHaveCount(0);
    // Exercise the real preload/IPC/worker path, including its location inside a packaged ASAR.
    await expect(
      page.evaluate(() =>
        window.codexSwitcher.getUsageSummary(
          "2026-01-01T00:00:00.000Z",
          "2026-01-02T00:00:00.000Z",
        ),
      ),
    ).resolves.toMatchObject({
      apiVersion: 1,
      coverage: "automatic-router-only",
      startAt: "2026-01-01T00:00:00.000Z",
      endAt: "2026-01-02T00:00:00.000Z",
      observedEventCount: 0,
      requestCount: 0,
      accounts: [],
      storage: { requestCount: 0, tokenRecordCount: 0, oldestRetainedAt: null },
      tokenUsage: {
        totals: { responseCount: 0, totalTokens: 0 },
        accounts: [],
        models: [],
        days: [],
      },
    });
    await page.locator('nav a[href="#/storage"]').click();
    await expect(page.getByRole("region", { name: "Codex storage summary" })).toBeVisible();
    await page.locator('nav a[href="#/integration"]').click();
    await expect(page.locator("#integration-mode-title")).toBeVisible();
    const automaticModeTab = page.getByRole("tab", { name: "Automatic switching" });
    await expect(page.getByRole("tablist")).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(2);
    await expect(automaticModeTab).toHaveAttribute("aria-selected", "true");
    await expect(automaticModeTab).toBeEnabled();
    expect(await automaticModeTab.evaluate((element) => getComputedStyle(element).cursor)).toBe(
      "default",
    );
    await expect(page.locator("#automatic-routing-title")).toBeVisible();
    await expect(page.locator(".routing-strategy-option")).toHaveCount(3);
    await page.evaluate(() => {
      window.location.hash = "#/accounts";
    });
    await expect(page.locator("#accounts-list-title")).toBeVisible();
    await page.evaluate(() => {
      window.location.hash = "#/routing";
    });
    await expect(page.locator("#integration-mode-title")).toBeVisible();
    await expect(
      page.evaluate(() => window.codexSwitcher.getRoutingStatus()),
    ).resolves.toMatchObject({
      apiVersion: 1,
      mode: "automatic",
      globalPinAccountId: null,
      automaticStrategy: "active-first",
      activeAccountId: null,
      accountPoolMode: "compatible",
      customAccountIds: [],
      requireModelCompatibility: true,
      retryCapacityErrors: true,
      retryTransientErrors: true,
      maxRetryAttempts: 100,
      maxRetryAttemptsPerAccount: 5,
    });
    await expect(
      page.evaluate(() => window.codexSwitcher.getIntegrationMode()),
    ).resolves.toMatchObject({
      apiVersion: 1,
      mode: "automatic-router",
      activeAccountId: null,
    });

    const safeStorageRoundTrip = await electronApplication.evaluate(({ safeStorage }) => {
      if (!safeStorage.isEncryptionAvailable()) return false;
      const probe = "codex-switcher-safe-storage-probe";
      return safeStorage.decryptString(safeStorage.encryptString(probe)) === probe;
    });
    expect(safeStorageRoundTrip).toBe(true);

    const status = await page.evaluate(() => window.codexSwitcher.getAppStatus());
    expect(status.router.state).toBe("running");
    expect(status.router.host).toBe("127.0.0.1");
    expect(status.router.port).not.toBeNull();
    if (!status.router.port) throw new Error("Router did not expose its bound port");
    healthOrigin = `http://${status.router.host}:${status.router.port}`;
    const healthResponse = await fetch(`${healthOrigin}/health`);
    expect(healthResponse.status).toBe(200);
    await expect(healthResponse.json()).resolves.toEqual({ status: "ok" });

    const rejectFixture = () => fetch(`${healthOrigin}/v1/responses`, { method: "POST" });
    const readRoutingTrace = () =>
      page.evaluate(async () => {
        const { json } = await window.codexSwitcher.getDiagnosticPreview();
        return (JSON.parse(json) as { routingTrace: unknown[] }).routingTrace;
      });
    const untraced = await rejectFixture();
    expect(untraced.status).toBe(401);
    await untraced.text();
    expect(await readRoutingTrace()).toEqual([]);
    await page.evaluate(() => window.codexSwitcher.setDetailedLogging(true));
    const traced = await rejectFixture();
    expect(traced.status).toBe(401);
    await traced.text();
    const requestId = traced.headers.get("x-request-id");
    await expect
      .poll(readRoutingTrace)
      .toMatchObject([
        { details: { requestId, phase: "ingress", route: "responses" } },
        { details: { requestId, phase: "downstream", downstreamStatus: 401 } },
      ]);
    await page.evaluate(() => window.codexSwitcher.setDetailedLogging(false));

    await electronApplication.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });
    await expect
      .poll(() =>
        electronApplication?.evaluate(
          ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false,
        ),
      )
      .toBe(false);
    expect((await fetch(`${healthOrigin}/health`)).status).toBe(200);

    await electronApplication.evaluate(({ app }) => {
      app.emit("activate");
    });
    await expect
      .poll(() =>
        electronApplication?.evaluate(
          ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false,
        ),
      )
      .toBe(true);

    await electronApplication.close();
    electronApplication = undefined;
    await expect(fetch(`${healthOrigin}/health`)).rejects.toThrow();
  } finally {
    await electronApplication?.close();
    await rm(userDataDirectory, { recursive: true, force: true });
  }
});
