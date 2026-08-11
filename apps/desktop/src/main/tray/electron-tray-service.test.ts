import { afterEach, describe, expect, it, vi } from "vitest";

const electronMocks = vi.hoisted(() => {
  class MockTray {
    readonly handlers = new Map<string, () => void>();
    readonly popUpContextMenu = vi.fn();
    readonly setToolTip = vi.fn();
    readonly destroy = vi.fn();

    on(event: string, listener: () => void): this {
      this.handlers.set(event, listener);
      return this;
    }
  }

  return {
    buildFromTemplate: vi.fn((template: unknown) => ({ template })),
    trays: [] as MockTray[],
    MockTray,
  };
});

vi.mock("electron", () => ({
  Menu: {
    buildFromTemplate: electronMocks.buildFromTemplate,
  },
  nativeImage: {
    createFromBitmap: () => ({
      isEmpty: () => false,
      setTemplateImage: vi.fn(),
    }),
  },
  Tray: class extends electronMocks.MockTray {
    constructor() {
      super();
      electronMocks.trays.push(this);
    }
  },
}));

import { createLocalizationInstance } from "@codex-switcher/localization";
import type { MenuItemConstructorOptions } from "electron";

import { ElectronTrayService } from "./electron-tray-service.js";

function invokeClick(item: MenuItemConstructorOptions): void {
  if (item.click === undefined) throw new Error("Expected a clickable menu item");
  Reflect.apply(item.click, undefined, []);
}

describe("ElectronTrayService", () => {
  afterEach(() => {
    electronMocks.buildFromTemplate.mockClear();
    electronMocks.trays.length = 0;
    vi.restoreAllMocks();
  });

  it("opens the menu on either click and switches native accounts through the provided workflow", async () => {
    const localization = createLocalizationInstance("en");
    const selectAccount = vi.fn().mockResolvedValue(undefined);
    const revalidateMenuData = vi.fn().mockResolvedValue(undefined);
    const openWindow = vi.fn();
    const recordMenuOpened = vi.fn();
    const service = new ElectronTrayService({
      getRouterState: () => "running",
      getMenuData: vi.fn().mockResolvedValue({
        integrationMode: "native-manual",
        accounts: [
          {
            accountId: "account-a",
            label: "Current",
            enabled: true,
            selected: true,
            active: true,
            remainingPercent: 81,
          },
          {
            accountId: "account-b",
            label: "Next",
            enabled: true,
            selected: false,
            active: false,
            remainingPercent: 42,
          },
        ],
      }),
      revalidateMenuData,
      selectAccount,
      selectAutomatic: vi.fn().mockResolvedValue(undefined),
      reportActionError: vi.fn(),
      recordMenuOpened,
      openWindow,
      requestQuit: vi.fn(),
      translate: (key, options) =>
        options === undefined ? localization.t(key) : localization.t(key, options),
      subscribeLanguageChange: () => () => undefined,
    });

    service.start();
    const tray = electronMocks.trays[0];
    if (tray === undefined) throw new Error("Tray was not created");

    tray.handlers.get("click")?.();
    await vi.waitFor(() => expect(tray.popUpContextMenu).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(revalidateMenuData).toHaveBeenCalledTimes(1));
    expect(openWindow).not.toHaveBeenCalled();

    tray.handlers.get("right-click")?.();
    await vi.waitFor(() => expect(tray.popUpContextMenu).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(revalidateMenuData).toHaveBeenCalledTimes(2));
    expect(recordMenuOpened).toHaveBeenCalledTimes(2);

    const menu = tray.popUpContextMenu.mock.calls.at(-1)?.[0] as
      { template: MenuItemConstructorOptions[] } | undefined;
    const accountMenu = menu?.template.find(({ label }) => label === "Codex account");
    const accounts = accountMenu?.submenu as MenuItemConstructorOptions[] | undefined;
    expect(accounts?.map(({ label }) => label)).toEqual([
      "Current · 81% remaining",
      "Next · 42% remaining",
    ]);
    expect(accounts?.[0]).toMatchObject({ checked: true, enabled: false });

    if (accounts?.[1] === undefined) throw new Error("Account menu is incomplete");
    invokeClick(accounts[1]);
    await vi.waitFor(() =>
      expect(selectAccount).toHaveBeenCalledWith("account-b", "native-manual"),
    );

    const openItem = menu?.template.find(({ label }) => label === "Open Codex Switcher");
    if (openItem === undefined) throw new Error("Open action is missing");
    invokeClick(openItem);
    expect(openWindow).toHaveBeenCalledOnce();

    service.stop();
    expect(tray.destroy).toHaveBeenCalledOnce();
  });
});
