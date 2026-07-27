import { describe, expect, it } from "vitest";

import { createTrayMenuModel } from "./tray-menu-model.js";

describe("createTrayMenuModel", () => {
  it("creates stable user-facing actions and router status", () => {
    expect(
      createTrayMenuModel({
        routerState: "running",
        integrationMode: "automatic-router",
        accounts: [],
      }),
    ).toEqual({
      openLabel: "Open Codex Switcher",
      routerLabel: "Router: Running",
      activeAccountLabel: null,
      routingLabel: "Routing account",
      accounts: [],
      quitLabel: "Quit",
    });
    expect(
      createTrayMenuModel({
        routerState: "error",
        integrationMode: "automatic-router",
        accounts: [],
      }).routerLabel,
    ).toBe("Router: Error");
  });

  it("keeps tray account items label-only and marks the selected account", () => {
    const model = createTrayMenuModel({
      routerState: "running",
      integrationMode: "automatic-router",
      accounts: [
        {
          accountId: "account-a",
          label: "owner@example.com",
          enabled: true,
          selected: true,
          active: true,
          remainingPercent: 64.4,
        },
      ],
    });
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

  it("labels the native account explicitly and hides automatic routing controls", () => {
    const model = createTrayMenuModel({
      routerState: "running",
      integrationMode: "native-manual",
      accounts: [
        {
          accountId: "account-a",
          label: "Owner",
          enabled: true,
          selected: false,
          active: true,
          remainingPercent: 9.2,
        },
      ],
    });

    expect(model.activeAccountLabel).toBe("Native Codex account: Owner · 9% remaining");
    expect(model.routingLabel).toBeNull();
    expect(model.accounts[0]?.selected).toBe(false);
  });

  it("keeps unknown native quota explicit", () => {
    const model = createTrayMenuModel({
      routerState: "running",
      integrationMode: "native-manual",
      accounts: [
        {
          accountId: "account-a",
          label: "Owner",
          enabled: true,
          selected: false,
          active: true,
          remainingPercent: null,
        },
      ],
    });

    expect(model.activeAccountLabel).toBe("Native Codex account: Owner · quota unknown");
  });
});
