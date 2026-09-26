import * as React from "react";
import type { IntegrationModeStatusResponse } from "@codex-switcher/shared-ipc";

import { useAppLocalization } from "../localization.js";
import { ActivityIndicator } from "./activity-indicator.js";

type Conflict = NonNullable<IntegrationModeStatusResponse["credentialConflict"]>;

export function NativeCredentialConflictBanner({
  conflict,
  disabled,
  pending,
  onResolve,
}: {
  readonly conflict: Conflict;
  readonly disabled: boolean;
  readonly pending: "codex" | "saved" | null;
  readonly onResolve: (choice: "codex" | "saved") => void;
}) {
  const { t } = useAppLocalization();
  const name =
    conflict.displayName ?? conflict.email ?? t("renderer:integration.mode.unknownNativeAccount");
  return (
    <div className="native-account-import notice notice--warning" role="alert">
      <div>
        <strong>{t("renderer:integration.mode.credentialConflictTitle", { account: name })}</strong>
        <span>{t("renderer:integration.mode.credentialConflictDescription")}</span>
      </div>
      <div className="native-credential-conflict__actions">
        <button
          className="button button--primary"
          disabled={disabled || pending !== null}
          onClick={() => onResolve("codex")}
          type="button"
        >
          {pending === "codex" ? <ActivityIndicator /> : null}
          {t("renderer:integration.mode.useCodexSignIn")}
        </button>
        <button
          className="button"
          disabled={disabled || pending !== null}
          onClick={() => onResolve("saved")}
          type="button"
        >
          {pending === "saved" ? <ActivityIndicator /> : null}
          {t("renderer:integration.mode.restoreSavedSignIn")}
        </button>
      </div>
    </div>
  );
}
