import { describe, expect, it } from "vitest";

import { createTrayMenuModel } from "./tray-menu-model.js";

describe("createTrayMenuModel", () => {
  it("creates stable user-facing actions and router status", () => {
    expect(createTrayMenuModel("running")).toEqual({
      openLabel: "Open Codex Switcher",
      routerLabel: "Router: Running",
      activeAccountLabel: null,
      routingLabel: "Routing account",
      accounts: [],
      quitLabel: "Quit",
    });
    expect(createTrayMenuModel("error").routerLabel).toBe("Router: Error");
  });

  it("keeps tray account items label-only and marks the selected account", () => {
    const model = createTrayMenuModel("running", [
      {
        accountId: "account-a",
        label: "owner@example.com",
        enabled: true,
        selected: true,
        active: true,
        remainingPercent: 64.4,
      },
    ]);
    expect(model.accounts[0]).toEqual({
      accountId: "account-a",
      label: "owner@example.com",
      enabled: true,
      selected: true,
      active: true,
      remainingPercent: 64.4,
    });
    expect(model.activeAccountLabel).toBe("Active: owner@example.com · 64% remaining");
    expect(JSON.stringify(model)).not.toContain("token");
  });
});
