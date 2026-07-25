export type TrayRouterState = "stopped" | "starting" | "running" | "stopping" | "error";

export interface TrayMenuModel {
  readonly openLabel: string;
  readonly routerLabel: string;
  readonly routingLabel: string;
  readonly accounts: readonly TrayAccountItem[];
  readonly quitLabel: string;
}

export interface TrayAccountItem {
  readonly accountId: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly selected: boolean;
}

export type TrayTranslator = LocalizationTranslator;

const fallbackLocalization = createLocalizationInstance("en");
const fallbackTranslator: TrayTranslator = (key, options) =>
  options === undefined ? fallbackLocalization.t(key) : fallbackLocalization.t(key, options);

export function createTrayMenuModel(
  routerState: TrayRouterState,
  accounts: readonly TrayAccountItem[] = [],
  translate: TrayTranslator = fallbackTranslator,
): TrayMenuModel {
  const state = translate(`main:tray.routerState.${routerState}`);
  return {
    openLabel: translate("main:tray.open"),
    routerLabel: translate("main:tray.router", { state }),
    routingLabel: translate("main:tray.routingAccount"),
    accounts,
    quitLabel: translate("main:tray.quit"),
  };
}
import {
  createLocalizationInstance,
  type LocalizationTranslator,
} from "@codex-switcher/localization";
