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
      await page.locator('nav a[href="#/settings"]').click();
      const updates = page.locator(".settings-row").filter({
        has: page.getByText("Updates", { exact: true }),
      });
      await updates.getByRole("button", { name: "Check", exact: true }).click();
      await expect(updates).toContainText(
        `Version ${update} is available. Download it manually from the release page.`,
      );
      await expect(updates.getByRole("button", { name: "Release page" })).toBeEnabled();
    } finally {
      await app.close();
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
