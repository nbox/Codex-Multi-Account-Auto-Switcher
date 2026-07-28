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
  readonly accountMenu: TrayAccountMenu;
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

export interface TrayMenuAccountItem extends TrayAccountItem {
  readonly menuLabel: string;
}

export type TrayAccountMenu =
  | {
      readonly kind: "automatic-routing";
      readonly label: string;
      readonly automaticLabel: string;
      readonly accounts: readonly TrayMenuAccountItem[];
    }
  | {
      readonly kind: "native-manual";
      readonly label: string;
      readonly accounts: readonly TrayMenuAccountItem[];
    };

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
  const accounts = snapshot.accounts.map((account) => ({
    ...account,
    menuLabel:
      account.remainingPercent === null
        ? translate("main:tray.accountWithUnknownQuota", { account: account.label })
        : translate("main:tray.accountWithQuota", {
            account: account.label,
            percent: Math.round(account.remainingPercent),
          }),
  }));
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
    accountMenu: nativeMode
      ? {
          kind: "native-manual",
          label: translate("main:tray.nativeAccountMenu"),
          accounts,
        }
      : {
          kind: "automatic-routing",
          label: translate("main:tray.routingAccount"),
          automaticLabel: translate("main:tray.automatic"),
          accounts,
        },
    quitLabel: translate("main:tray.quit"),
  };
}
