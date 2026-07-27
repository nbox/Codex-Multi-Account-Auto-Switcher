import {
  createLocalizationInstance,
  type LocalizationTranslator,
} from "@codex-switcher/localization";

export type TrayRouterState = "stopped" | "starting" | "running" | "stopping" | "error";
export type TrayIntegrationMode = "automatic-router" | "native-manual";

export interface TrayMenuSnapshot {
  readonly routerState: TrayRouterState;
  readonly integrationMode: TrayIntegrationMode;
  readonly accounts: readonly TrayAccountItem[];
}

export interface TrayMenuModel {
  readonly openLabel: string;
  readonly routerLabel: string;
  readonly activeAccountLabel: string | null;
  readonly routingLabel: string | null;
  readonly accounts: readonly TrayAccountItem[];
  readonly quitLabel: string;
}

export interface TrayAccountItem {
  readonly accountId: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly selected: boolean;
  readonly active: boolean;
  readonly remainingPercent: number | null;
}

export type TrayTranslator = LocalizationTranslator;

const fallbackLocalization = createLocalizationInstance("en");
const fallbackTranslator: TrayTranslator = (key, options) =>
  options === undefined ? fallbackLocalization.t(key) : fallbackLocalization.t(key, options);

export function createTrayMenuModel(
  snapshot: TrayMenuSnapshot,
  translate: TrayTranslator = fallbackTranslator,
): TrayMenuModel {
  const state = translate(`main:tray.routerState.${snapshot.routerState}`);
  const activeAccount = snapshot.accounts.find((account) => account.active);
  const nativeMode = snapshot.integrationMode === "native-manual";
  return {
    openLabel: translate("main:tray.open"),
    routerLabel: translate("main:tray.router", { state }),
    activeAccountLabel:
      activeAccount === undefined
        ? null
        : activeAccount.remainingPercent === null
          ? translate(
              nativeMode
                ? "main:tray.nativeAccountUnknownQuota"
                : "main:tray.activeAccountUnknownQuota",
              { account: activeAccount.label },
            )
          : translate(nativeMode ? "main:tray.nativeAccount" : "main:tray.activeAccount", {
              account: activeAccount.label,
              percent: Math.round(activeAccount.remainingPercent),
            }),
    routingLabel: nativeMode ? null : translate("main:tray.routingAccount"),
    accounts: snapshot.accounts,
    quitLabel: translate("main:tray.quit"),
  };
}
