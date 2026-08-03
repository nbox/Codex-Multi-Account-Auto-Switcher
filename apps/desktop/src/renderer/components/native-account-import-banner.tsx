import type { IntegrationModeStatusResponse } from "@codex-switcher/shared-ipc";

import { useAppLocalization } from "../localization.js";
import { ActivityIndicator } from "./activity-indicator.js";

type ObservedNativeAccount = NonNullable<IntegrationModeStatusResponse["observedAccount"]>;

export function NativeAccountImportBanner({
  account,
  disabled,
  importing,
  onImport,
}: {
  readonly account: ObservedNativeAccount;
  readonly disabled: boolean;
  readonly importing: boolean;
  readonly onImport: () => void;
}) {
  const { t } = useAppLocalization();
  const accountLabel =
    account.displayName ?? account.email ?? t("renderer:integration.mode.unknownNativeAccount");

  return (
    <div className="native-account-import notice notice--warning" role="status">
      <div>
        <strong>
          {t("renderer:integration.mode.unmanagedAccountTitle", {
            account: accountLabel,
          })}
        </strong>
        <span>
          {account.importAvailable
            ? t("renderer:integration.mode.unmanagedAccountDescription")
            : t("renderer:integration.mode.importUnavailable")}
        </span>
      </div>
      {account.importAvailable ? (
        <button
          aria-busy={importing}
          className="button button--primary"
          disabled={disabled}
          onClick={onImport}
          type="button"
        >
          {importing ? <ActivityIndicator /> : null}
          {importing
            ? t("renderer:integration.mode.importing")
            : t("renderer:integration.mode.importAccount")}
        </button>
      ) : null}
    </div>
  );
}
