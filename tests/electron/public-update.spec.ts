import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { _electron as electron, expect, test } from "@playwright/test";

const executablePath = process.env["BASELINE_APP_PATH"];
const baseline = process.env["EXPECTED_BASELINE"];
const update = process.env["EXPECTED_UPDATE"];

test("the previous public app offers the newly published download", async () => {
  test.skip(!executablePath || !baseline || !update, "Requires two real public releases");
  if (!executablePath || !baseline || !update) return;

  const profile = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-update-"));
  const codexHome = path.join(profile, "codex-home");
  try {
    await mkdir(codexHome);
    const app = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${path.join(profile, "app")}`],
      env: { ...process.env, CODEX_HOME: codexHome },
    });
    try {
      expect(await app.evaluate(({ app }) => app.getVersion())).toBe(baseline);
      const page = await app.firstWindow();
      const updateDialog = page.getByRole("dialog");
      await expect(updateDialog).toBeVisible({ timeout: 14_000 });
      await expect(updateDialog).toContainText(`Version ${update} is ready`);
      await updateDialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(updateDialog).toBeHidden();
      await page.locator('nav a[href="#/settings"]').click();
      const updates = page.locator(".settings-row").filter({
        has: page.getByText("Updates", { exact: true }),
      });
      const check = updates.getByRole("button", { name: "Check", exact: true });
      await check.click();
      const expected = `Version ${update} is available. Download it manually from the release page.`;
      try {
        await expect(updates).toContainText(expected, { timeout: 14_000 });
      } catch {
        // Expose the result of the real IPC call rather than only a renderer timeout.
        const status = await page.evaluate(() => window.codexSwitcher.checkManualUpgrade());
        expect(status).toMatchObject({
          currentVersion: baseline,
          latestVersion: update,
          updateAvailable: true,
        });
        await check.click();
        await expect(updates).toContainText(expected, { timeout: 14_000 });
      }
      await expect(updates.getByRole("button", { name: "Release page" })).toBeEnabled();
    } finally {
      await app.close();
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
