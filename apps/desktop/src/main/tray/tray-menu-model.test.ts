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
      accountMenu: {
        kind: "automatic-routing",
        label: "Routing account",
        automaticLabel: "Automatic",
        accounts: [],
      },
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

  it("shows quota beside every routing account and marks the selected account", () => {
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
    expect(model.accountMenu.accounts[0]).toEqual({
      accountId: "account-a",
      label: "owner@example.com",
      menuLabel: "owner@example.com · 64% remaining",
      enabled: true,
      selected: true,
      active: true,
      remainingPercent: 64.4,
    });
    expect(model.activeAccountLabel).toBe("Active: owner@example.com · 64% remaining");
    expect(model.accountMenu.kind).toBe("automatic-routing");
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
          selected: true,
          active: true,
          remainingPercent: 9.2,
        },
      ],
    });

    expect(model.activeAccountLabel).toBe("Native Codex account: Owner · 9% remaining");
    expect(model.accountMenu).toMatchObject({
      kind: "native-manual",
      label: "Codex account",
      accounts: [
        {
          accountId: "account-a",
          menuLabel: "Owner · 9% remaining",
          selected: true,
        },
      ],
    });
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
    expect(model.accountMenu.accounts[0]?.menuLabel).toBe("Owner · quota unknown");
  });
});
