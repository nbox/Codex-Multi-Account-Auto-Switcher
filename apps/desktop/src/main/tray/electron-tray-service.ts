import {
  Menu,
  nativeImage,
  Tray,
  type MenuItemConstructorOptions,
  type NativeImage,
} from "electron";
import type { LocalizationTranslator } from "@codex-switcher/localization";

import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import {
  createTrayMenuModel,
  type TrayAccountItem,
  type TrayIntegrationMode,
  type TrayRouterState,
} from "./tray-menu-model.js";

export interface TrayMenuData {
  readonly integrationMode: TrayIntegrationMode;
  readonly accounts: readonly TrayAccountItem[];
}

export interface ElectronTrayServiceOptions {
  readonly getRouterState: () => TrayRouterState;
  readonly getMenuData: () => Promise<TrayMenuData>;
  readonly selectAccount: (accountId: string) => Promise<void>;
  readonly selectAutomatic: () => Promise<void>;
  readonly openWindow: () => void;
  readonly requestQuit: () => void;
  readonly translate: LocalizationTranslator;
  readonly subscribeLanguageChange: (listener: () => void) => () => void;
}

function createTrayImage(translate: ElectronTrayServiceOptions["translate"]): NativeImage {
  const size = 32;
  const center = (size - 1) / 2;
  const bitmap = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const horizontal = x - center;
      const vertical = y - center;
      const radius = Math.hypot(horizontal, vertical);
      const angle = Math.atan2(vertical, horizontal);
      const belongsToMark = radius >= 9 && radius <= 13.5 && Math.abs(angle) >= 0.58;
      if (belongsToMark) {
        const offset = (y * size + x) * 4;
        bitmap[offset] = 0;
        bitmap[offset + 1] = 0;
        bitmap[offset + 2] = 0;
        bitmap[offset + 3] = 255;
      }
    }
  }
  const image = nativeImage.createFromBitmap(bitmap, {
    height: size,
    scaleFactor: 2,
    width: size,
  });
  if (image.isEmpty()) {
    throw new Error(translate("main:dialogs.trayIconError"));
  }
  image.setTemplateImage(process.platform === "darwin");
  return image;
}

export class ElectronTrayService implements LifecycleService {
  readonly name = "electron-tray";
  readonly #options: ElectronTrayServiceOptions;
  #tray: Tray | undefined;
  #unsubscribeLanguageChange: (() => void) | undefined;
  #refreshTimer: ReturnType<typeof setInterval> | undefined;

  #setMenu(model: ReturnType<typeof createTrayMenuModel>): void {
    if (!this.#tray) return;
    const accountItems: MenuItemConstructorOptions[] = [
      {
        label: this.#options.translate("main:tray.automatic"),
        type: "radio",
        checked: model.accounts.every((account) => !account.selected),
        click: () =>
          void this.#options
            .selectAutomatic()
            .then(() => void this.#refresh())
            .catch(() => undefined),
      },
      ...model.accounts.map((account) => ({
        enabled: account.enabled,
        label: account.label,
        type: "radio" as const,
        checked: account.selected,
        click: () =>
          void this.#options
            .selectAccount(account.accountId)
            .then(() => void this.#refresh())
            .catch(() => undefined),
      })),
    ];
    this.#tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: model.openLabel, click: this.#options.openWindow },
        { type: "separator" },
        { enabled: false, label: model.routerLabel },
        ...(model.activeAccountLabel === null
          ? []
          : [{ enabled: false, label: model.activeAccountLabel }]),
        ...(model.routingLabel === null
          ? []
          : [{ label: model.routingLabel, submenu: accountItems }]),
        { type: "separator" },
        { label: model.quitLabel, click: this.#options.requestQuit },
      ]),
    );
  }

  async #refresh(): Promise<void> {
    try {
      const data = await this.#options.getMenuData();
      this.#setMenu(
        createTrayMenuModel(
          {
            routerState: this.#options.getRouterState(),
            integrationMode: data.integrationMode,
            accounts: data.accounts,
          },
          this.#options.translate,
        ),
      );
    } catch {
      // Tray remains usable with its last known menu when account state is unavailable.
    }
  }

  constructor(options: ElectronTrayServiceOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#tray) throw new Error("Tray service is already running");
    const tray = new Tray(createTrayImage(this.#options.translate));
    tray.setToolTip(this.#options.translate("common:brand.accessibleName"));
    this.#tray = tray;
    this.#setMenu(
      createTrayMenuModel(
        {
          routerState: this.#options.getRouterState(),
          integrationMode: "automatic-router",
          accounts: [],
        },
        this.#options.translate,
      ),
    );
    void this.#refresh();
    this.#unsubscribeLanguageChange = this.#options.subscribeLanguageChange(() => {
      this.#tray?.setToolTip(this.#options.translate("common:brand.accessibleName"));
      void this.#refresh();
    });
    tray.on("click", this.#options.openWindow);
    tray.on("right-click", () => void this.#refresh());
    this.#refreshTimer = setInterval(() => void this.#refresh(), 30_000);
    this.#refreshTimer.unref?.();
  }

  stop(): void {
    if (this.#refreshTimer !== undefined) clearInterval(this.#refreshTimer);
    this.#refreshTimer = undefined;
    this.#tray?.destroy();
    this.#tray = undefined;
    this.#unsubscribeLanguageChange?.();
    this.#unsubscribeLanguageChange = undefined;
  }
}
