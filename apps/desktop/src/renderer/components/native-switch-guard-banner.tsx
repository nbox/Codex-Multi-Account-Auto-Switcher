import { useCallback, useEffect, useRef, useState } from "react";

import { ActivityIndicator } from "./activity-indicator.js";
import { useAppLocalization } from "../localization.js";

export type NativeSwitchGuardBannerState =
  | "ready"
  | "refresh-draining"
  | "switching"
  | "ownership-unverified"
  | "profile-unverified"
  | "interface-account-unset"
  | "status-unavailable";

export function NativeSwitchGuardStatus({
  integrationPage = false,
}: {
  readonly integrationPage?: boolean;
}) {
  const [state, setState] = useState<NativeSwitchGuardBannerState | null>(null);
  const [retrying, setRetrying] = useState(false);
  const readRevision = useRef(0);

  const refresh = useCallback(async (manualRetry = false) => {
    const revision = ++readRevision.current;
    setRetrying(manualRetry);
    try {
      const status = await window.codexSwitcher.getNativeSwitchGuardStatus();
      if (revision === readRevision.current) setState(status.state);
    } catch {
      if (revision === readRevision.current) setState("status-unavailable");
    } finally {
      if (revision === readRevision.current) setRetrying(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.codexSwitcher.onNativeSwitchGuardChanged(() => void refresh());
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    queueMicrotask(() => {
      if (active) void refresh();
    });
    return () => {
      active = false;
      readRevision.current += 1;
      unsubscribe();
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  useEffect(() => {
    if (state !== "refresh-draining" && state !== "switching") return;
    const interval = window.setInterval(() => void refresh(), 1_000);
    return () => window.clearInterval(interval);
  }, [refresh, state]);

  if (integrationPage && state === "profile-unverified") return null;
  return (
    <NativeSwitchGuardBanner onRetry={() => void refresh(true)} retrying={retrying} state={state} />
  );
}

export function NativeSwitchGuardBanner({
  state,
  retrying,
  onRetry,
}: {
  readonly state: NativeSwitchGuardBannerState | null;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}) {
  const { t } = useAppLocalization();
  if (state === null || state === "ready") return null;

  const waiting = state === "refresh-draining" || state === "switching";
  const message =
    state === "refresh-draining"
      ? t("renderer:app.nativeSwitchGuard.refreshDraining")
      : state === "switching"
        ? t("renderer:app.nativeSwitchGuard.switching")
        : state === "profile-unverified"
          ? t("renderer:integration.mode.profileAdoptionTitle")
          : state === "ownership-unverified"
            ? t("renderer:app.nativeSwitchGuard.ownershipUnverified")
            : state === "interface-account-unset"
              ? t("renderer:app.nativeSwitchGuard.interfaceAccountUnset")
              : t("renderer:app.nativeSwitchGuard.statusUnavailable");

  return (
    <div
      aria-live={waiting ? "polite" : undefined}
      className={`notice notice--warning native-switch-guard${waiting ? " native-switch-guard--waiting" : ""}`}
      role={waiting ? "status" : "alert"}
    >
      {waiting ? <ActivityIndicator size="medium" /> : null}
      <span>{message}</span>
      {state === "profile-unverified" ? (
        <a className="button" href="#/integration">
          {t("renderer:app.screen.integration.title")}
        </a>
      ) : waiting ? null : (
        <button
          aria-busy={retrying}
          className="button"
          disabled={retrying}
          onClick={onRetry}
          type="button"
        >
          {retrying ? <ActivityIndicator /> : null}
          {t("renderer:app.nativeSwitchGuard.retry")}
        </button>
      )}
    </div>
  );
}
