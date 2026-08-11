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
  readonly revalidateMenuData: () => Promise<void>;
  readonly selectAccount: (accountId: string, expectedMode: TrayIntegrationMode) => Promise<void>;
  readonly selectAutomatic: (expectedMode: "automatic-router") => Promise<void>;
  readonly reportActionError: () => void;
  readonly recordMenuOpened: () => void;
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
  #menu: Menu | undefined;
  #unsubscribeLanguageChange: (() => void) | undefined;
  #refreshTimer: ReturnType<typeof setInterval> | undefined;
  #revalidationInFlight: Promise<void> | undefined;
  #actionInFlight = false;

  #setMenu(model: ReturnType<typeof createTrayMenuModel>): void {
    const accountItems: MenuItemConstructorOptions[] =
      model.accountMenu.kind === "automatic-routing"
        ? [
            {
              label: model.accountMenu.automaticLabel,
              type: "radio",
              enabled:
                !this.#actionInFlight &&
                model.accountMenu.accounts.some((account) => account.selected),
              checked: model.accountMenu.accounts.every((account) => !account.selected),
              click: () =>
                void this.#runAction(() => this.#options.selectAutomatic("automatic-router")),
            },
            ...model.accountMenu.accounts.map((account) =>
              this.#accountMenuItem(account, "automatic-router"),
            ),
          ]
        : model.accountMenu.accounts.map((account) =>
            this.#accountMenuItem(account, "native-manual"),
          );
    this.#menu = Menu.buildFromTemplate([
      { label: model.openLabel, click: this.#options.openWindow },
      { type: "separator" },
      { enabled: false, label: model.routerLabel },
      ...(model.activeAccountLabel === null
        ? []
        : [{ enabled: false, label: model.activeAccountLabel }]),
      { label: model.accountMenu.label, submenu: accountItems },
      { type: "separator" },
      { label: model.quitLabel, click: this.#options.requestQuit },
    ]);
  }

  #accountMenuItem(
    account: ReturnType<typeof createTrayMenuModel>["accountMenu"]["accounts"][number],
    expectedMode: TrayIntegrationMode,
  ): MenuItemConstructorOptions {
    return {
      enabled: account.enabled && !account.selected && !this.#actionInFlight,
      label: account.menuLabel,
      type: "radio",
      checked: account.selected,
      click: () =>
        void this.#runAction(() => this.#options.selectAccount(account.accountId, expectedMode)),
    };
  }

  async #runAction(action: () => Promise<void>): Promise<void> {
    if (this.#actionInFlight) return;
    this.#actionInFlight = true;
    try {
      await action();
    } catch {
      this.#options.reportActionError();
    } finally {
      this.#actionInFlight = false;
      await this.#refresh();
    }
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

  async #showMenu(): Promise<void> {
    await this.#refresh();
    if (!this.#tray || !this.#menu) return;
    this.#options.recordMenuOpened();
    this.#tray.popUpContextMenu(this.#menu);
    if (this.#revalidationInFlight === undefined) {
      const revalidation = this.#options
        .revalidateMenuData()
        .catch(() => undefined)
        .then(() => this.#refresh())
        .finally(() => {
          if (this.#revalidationInFlight === revalidation) {
            this.#revalidationInFlight = undefined;
          }
        });
      this.#revalidationInFlight = revalidation;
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
    tray.on("click", () => void this.#showMenu());
    tray.on("right-click", () => void this.#showMenu());
    this.#refreshTimer = setInterval(() => void this.#refresh(), 30_000);
    this.#refreshTimer.unref?.();
  }

  stop(): void {
    if (this.#refreshTimer !== undefined) clearInterval(this.#refreshTimer);
    this.#refreshTimer = undefined;
    this.#tray?.destroy();
    this.#tray = undefined;
    this.#menu = undefined;
    this.#revalidationInFlight = undefined;
    this.#unsubscribeLanguageChange?.();
    this.#unsubscribeLanguageChange = undefined;
  }
}
