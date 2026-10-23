import { useEffect, useState } from "react";

import type {
  AccountDto,
  AppStatusResponse,
  IntegrationModeMutationResponse,
  IntegrationModeStatusResponse,
  IntegrationMutationResponse,
  IntegrationStatusResponse,
  RestartCodexResponse,
  RoutingStatusResponse,
  AutomaticRoutingPreferences,
  SessionHistoryStatusResponse,
} from "@codex-switcher/shared-ipc";
import type { TranslationKey } from "@codex-switcher/localization";
import { effectiveQuotaRemainingPercent } from "@codex-switcher/core";
import { ActivityIndicator, LoadingState } from "../../components/activity-indicator.js";
import { NativeAccountImportBanner } from "../../components/native-account-import-banner.js";
import { NativeCredentialConflictBanner } from "../../components/native-credential-conflict-banner.js";
import { useAppLocalization } from "../../localization.js";
import { notifyAppSummaryChanged } from "../../app-summary-events.js";
import { AutomaticRoutingSettings } from "../routing/automatic-routing-settings.js";

function actionError(
  errorCode: IntegrationMutationResponse["errorCode"],
  translate: (key: TranslationKey) => string,
): string {
  switch (errorCode) {
    case "consent-required":
      return translate("renderer:integration.error.consent-required");
    case "router-unavailable":
      return translate("renderer:integration.error.router-unavailable");
    case "configuration-conflict":
      return translate("renderer:integration.error.configuration-conflict");
    case "invalid-artifact":
      return translate("renderer:integration.error.invalid-artifact");
    case "repair-required":
      return translate("renderer:integration.error.repair-required");
    case "invalid-paths":
      return translate("renderer:integration.error.invalid-paths");
    case "codex-processes-running":
      return translate("renderer:integration.error.codex-processes-running");
    case "history-processes-running":
      return translate("renderer:integration.error.history-processes-running");
    case "history-stop-failed":
      return translate("renderer:integration.error.history-stop-failed");
    case "history-operation-failed":
      return translate("renderer:integration.error.history-operation-failed");
    case "unknown":
      return translate("renderer:integration.error.unknown");
    case null:
      return "";
  }
}

function modeActionError(
  errorCode: IntegrationModeMutationResponse["errorCode"],
  translate: (key: TranslationKey) => string,
): string {
  switch (errorCode) {
    case "background-work-timeout":
      return translate("renderer:integration.mode.backgroundWorkTimeout");
    case "router-unavailable":
      return translate("renderer:integration.error.router-unavailable");
    case "history-operation-failed":
      return translate("renderer:integration.error.history-operation-failed");
    case "history-repair-required":
      return translate("renderer:integration.historyRepairRequired");
    case "integration-repair-required":
      return translate("renderer:integration.error.repair-required");
    case null:
      return "";
    default:
      return translate("renderer:integration.mode.operationFailed");
  }
}

interface IntegrationRecoveryFailure {
  readonly message: string;
  readonly supportCode: string;
}

const RECOVERY_FAILURE_STORAGE_KEY = "codex-switcher:last-integration-failure";
const MANUAL_HISTORY_REVERSE_COMMAND = "codex-routerctl history-reverse --yes";
const MANUAL_DISCONNECT_COMMAND = "codex-routerctl disconnect";

function requestedModeFromHash(): IntegrationModeStatusResponse["mode"] | null {
  const query = window.location.hash.split("?", 2)[1];
  if (query === undefined) return null;
  const requested = new URLSearchParams(query).get("mode");
  return requested === "automatic-router" || requested === "native-manual" ? requested : null;
}

function storedRecoveryFailure(
  translate: (key: TranslationKey) => string,
): IntegrationRecoveryFailure | null {
  try {
    const supportCode = window.sessionStorage.getItem(RECOVERY_FAILURE_STORAGE_KEY);
    return supportCode === null || !/^[A-Za-z0-9._:-]{1,255}$/u.test(supportCode)
      ? null
      : {
          message: translate("renderer:integration.recoveryPreviousFailure"),
          supportCode,
        };
  } catch {
    return null;
  }
}

function boundedSupportCode(parts: readonly (string | null | undefined)[]): string {
  return parts
    .filter((part): part is string => part !== null && part !== undefined && part.length > 0)
    .join(":")
    .slice(0, 255);
}

function ModeTransitionErrorNotice({
  message,
  failure,
}: {
  readonly message: string | null;
  readonly failure: IntegrationRecoveryFailure | null;
}) {
  const { t } = useAppLocalization();
  if (message === null) return null;
  return (
    <div className="notice notice--error integration-mode-error" role="alert">
      <span>{message}</span>
      {failure === null ? null : (
        <small>
          {t("renderer:integration.recoverySupportCode")}: <code>{failure.supportCode}</code>
        </small>
      )}
      <a href="#/diagnostics">{t("renderer:integration.recoveryDiagnostics")}</a>
    </div>
  );
}

function statusTone(code: IntegrationStatusResponse["code"]): "ready" | "warning" | "idle" {
  if (code === "connected-and-healthy") return "ready";
  if (
    code === "configuration-drift" ||
    code === "bound-but-unmanaged" ||
    code === "repair-required"
  ) {
    return "warning";
  }
  return "idle";
}

export function isInitialConnectDisabled(
  consent: boolean,
  busy: boolean,
  historyLoading: boolean,
): boolean {
  return !consent || busy || historyLoading;
}

function restartOutcomeMessage(
  outcome: RestartCodexResponse["outcome"],
  translate: (key: TranslationKey) => string,
): { readonly kind: "success" | "error"; readonly message: string } {
  switch (outcome) {
    case "restarted":
      return { kind: "success", message: translate("renderer:integration.restartSucceeded") };
    case "started":
      return { kind: "success", message: translate("renderer:integration.startSucceeded") };
    case "switcher-dependent":
      return { kind: "error", message: translate("renderer:integration.restartDependent") };
    case "not-found":
      return { kind: "error", message: translate("renderer:integration.restartNotFound") };
    case "ambiguous":
      return { kind: "error", message: translate("renderer:integration.restartAmbiguous") };
    case "unsupported":
      return { kind: "error", message: translate("renderer:integration.restartUnavailable") };
    case "process-check-failed":
      return { kind: "error", message: translate("renderer:integration.restartCheckFailed") };
    case "busy":
      return { kind: "error", message: translate("renderer:integration.restartBusy") };
    case "quit-failed":
    case "quit-timeout":
      return { kind: "error", message: translate("renderer:integration.restartQuitFailed") };
    case "codex-cli-running":
      return { kind: "error", message: translate("renderer:integration.restartCliRunning") };
    case "stopped-action-failed":
      return {
        kind: "error",
        message: translate("renderer:integration.restartStoppedActionFailed"),
      };
    case "launch-failed":
    case "launch-timeout":
      return { kind: "error", message: translate("renderer:integration.restartLaunchFailed") };
  }
}

function withRecoveryDetails(
  message: string,
  result: Pick<RestartCodexResponse, "failureStage" | "failureCause">,
  translate: (key: TranslationKey, options?: Readonly<Record<string, unknown>>) => string,
): string {
  return result.failureStage === undefined || result.failureStage === null
    ? message
    : `${message} ${translate("renderer:integration.historyRecoveryDetails", {
        stage: result.failureStage,
        cause: result.failureCause ?? "unknown",
      })}`;
}

export interface IntegrationPanelProps {
  readonly status: IntegrationStatusResponse;
  readonly history: SessionHistoryStatusResponse | null;
  readonly historyLoading: boolean;
  readonly historyError: string | null;
  readonly pending: string | null;
  readonly error: string | null;
  readonly recoveryFailure?: IntegrationRecoveryFailure | null;
  readonly message: string | null;
  readonly onConnect: () => void;
  readonly onDisconnect: () => void;
  readonly onRepair: (strategy: "restore-native" | "reconnect") => void;
  readonly onAdoptHistory?: () => void;
  readonly onRestoreHistory: () => void;
  readonly onRestartCodex: (migrateChats: boolean) => void;
}

export function IntegrationPanel({
  status,
  history,
  historyLoading,
  historyError,
  pending,
  error,
  recoveryFailure = null,
  message,
  onConnect,
  onDisconnect,
  onRepair,
  onAdoptHistory = () => undefined,
  onRestoreHistory,
  onRestartCodex,
}: IntegrationPanelProps) {
  const { t } = useAppLocalization();
  const [consent, setConsent] = useState(false);
  const [migrateChats, setMigrateChats] = useState(false);
  const canDisconnect = status.managed || status.bound;
  const connected =
    status.managed &&
    status.bound &&
    (status.code === "connected-and-healthy" || status.code === "connected-router-stopped");
  const canConnect = status.code === "not-connected";
  const needsRepair =
    status.code === "configuration-drift" ||
    status.code === "bound-but-unmanaged" ||
    status.code === "repair-required";
  const tone = statusTone(status.code);
  const nativeHistoryFound =
    history !== null && history.forward.jsonlRecordsMatched + history.forward.sqliteRowsMatched > 0;
  const migratedHistoryFound =
    history !== null && history.reverse.jsonlRecordsMatched + history.reverse.sqliteRowsMatched > 0;
  const effectiveMigrateChats =
    migrateChats && nativeHistoryFound && history?.repairRequired !== true;
  const historyActionBusy = pending !== null || historyLoading;

  return (
    <section className="integration-panel" aria-labelledby="integration-title">
      <div className="integration-summary">
        <article className="integration-summary-card">
          <span>{t("renderer:integration.bindingStatus")}</span>
          <strong className={`status-value status-value--${tone}`}>
            {t(`renderer:integration.status.${status.code}`)}
          </strong>
          <small>{t(`renderer:integration.detail.${status.code}`)}</small>
        </article>
        <article className="integration-summary-card">
          <span>{t("renderer:integration.cli")}</span>
          <strong>
            {status.cli === "found" ? t("common:status.detected") : t("common:status.needsReview")}
          </strong>
          <small>
            {status.cli === "found"
              ? t("renderer:integration.candidateAvailable")
              : t(`renderer:integration.cliState.${status.cli}`)}
          </small>
        </article>
        <article className="integration-summary-card">
          <span>{t("renderer:integration.router")}</span>
          <strong>
            {status.router === "healthy"
              ? t("common:status.healthy")
              : t("common:status.unavailable")}
          </strong>
          <small>
            {status.router === "healthy"
              ? t("renderer:integration.loopbackPassed")
              : t("renderer:integration.noRemote")}
          </small>
        </article>
      </div>

      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}
      {recoveryFailure === null ? null : (
        <div className="integration-recovery" role="alert">
          <strong>{t("renderer:integration.recoveryTitle")}</strong>
          <span>{recoveryFailure.message}</span>
          <span>
            {t("renderer:integration.recoverySupportCode")}:{" "}
            <code>{recoveryFailure.supportCode}</code>
          </span>
          <a className="button integration-recovery__diagnostics" href="#/diagnostics">
            {t("renderer:integration.recoveryDiagnostics")}
          </a>
          <details>
            <summary>{t("renderer:integration.recoveryInstructions")}</summary>
            <ol>
              <li>{t("renderer:integration.recoveryStepClose")}</li>
              <li>
                {t("renderer:integration.recoveryStepCommands")}
                <code className="integration-recovery__command">
                  {MANUAL_HISTORY_REVERSE_COMMAND}
                </code>
                <code className="integration-recovery__command">{MANUAL_DISCONNECT_COMMAND}</code>
              </li>
              <li>{t("renderer:integration.recoveryStepReopen")}</li>
            </ol>
            <small>{t("renderer:integration.recoveryNoReinstall")}</small>
          </details>
        </div>
      )}
      {message === null ? null : (
        <div className="notice notice--success" role="status">
          {message}
        </div>
      )}

      <div className="integration-actions">
        <div>
          <p className="section-kicker">{t("renderer:integration.reversible")}</p>
          <h2 id="integration-title">
            {t(connected ? "renderer:integration.connectedTitle" : "renderer:integration.title")}
          </h2>
          <p>
            {t(
              connected
                ? "renderer:integration.connectedDescription"
                : "renderer:integration.description",
            )}
          </p>
        </div>
        {connected && status.restartRequired ? (
          <div className="integration-restart" role="note">
            <strong>{t("renderer:integration.restartTitle")}</strong>
            <span>{t("renderer:integration.restartRequiredDescription")}</span>
            <span className="integration-restart__warning">
              {t("renderer:integration.restartWarning")}
            </span>
            {nativeHistoryFound && history?.repairRequired !== true ? (
              <label className="integration-consent integration-history__choice">
                <input
                  checked={effectiveMigrateChats}
                  disabled={historyActionBusy}
                  onChange={(event) => setMigrateChats(event.target.checked)}
                  type="checkbox"
                />
                <span>{t("renderer:integration.migrateOption")}</span>
              </label>
            ) : null}
            <button
              aria-busy={pending === "restart-codex"}
              className="button button--primary integration-restart__button"
              disabled={historyActionBusy}
              onClick={() => onRestartCodex(effectiveMigrateChats)}
              type="button"
            >
              {pending === "restart-codex" ? <ActivityIndicator /> : null}
              {pending === "restart-codex"
                ? t("renderer:integration.restartingCodex")
                : t(
                    effectiveMigrateChats
                      ? "renderer:integration.migrateAndRestart"
                      : "renderer:integration.restartCodex",
                  )}
            </button>
          </div>
        ) : connected ? null : (
          <label className="integration-consent">
            <input
              aria-describedby={historyLoading ? "integration-history-loading" : undefined}
              checked={consent}
              disabled={pending !== null || historyLoading}
              onChange={(event) => setConsent(event.target.checked)}
              type="checkbox"
            />
            <span>{t("renderer:integration.consent")}</span>
          </label>
        )}
        {historyLoading || historyError !== null ? (
          <div
            aria-busy={historyLoading}
            className={`integration-history${historyError === null ? "" : " integration-history--warning"}`}
            role={historyError === null ? undefined : "alert"}
          >
            <strong>{t("renderer:integration.historyTitle")}</strong>
            {historyLoading ? (
              <LoadingState
                className="integration-history__loading"
                compact
                id="integration-history-loading"
              >
                {t("renderer:integration.historyLoading")}
              </LoadingState>
            ) : (
              <span>{historyError}</span>
            )}
          </div>
        ) : history !== null && (connected || history.repairRequired || migratedHistoryFound) ? (
          <div
            className={`integration-history${history.repairRequired ? " integration-history--warning" : ""}`}
            role="status"
          >
            <strong>{t("renderer:integration.historyTitle")}</strong>
            <span>
              {history.repairRequired
                ? t("renderer:integration.historyRepairRequired")
                : !connected && migratedHistoryFound
                  ? t("renderer:integration.historyMigratedFound", {
                      files: history.reverse.jsonlFilesMatched,
                      rows: history.reverse.sqliteRowsMatched,
                    })
                  : nativeHistoryFound
                    ? t("renderer:integration.historyNativeFound", {
                        files: history.forward.jsonlFilesMatched,
                        rows: history.forward.sqliteRowsMatched,
                      })
                    : migratedHistoryFound
                      ? t("renderer:integration.historyMigratedFound", {
                          files: history.reverse.jsonlFilesMatched,
                          rows: history.reverse.sqliteRowsMatched,
                        })
                      : t("renderer:integration.historyUpToDate")}
            </span>
            {history.backupAvailable ? (
              <small>{t("renderer:integration.historyBackupAvailable")}</small>
            ) : null}
            {history.recovery?.failureStage === null || history.recovery === null ? null : (
              <small>
                {t("renderer:integration.historyRecoveryDetails", {
                  stage: history.recovery.failureStage,
                  cause: history.recovery.failureCause ?? "unknown",
                })}
              </small>
            )}
            {history.recovery?.adoptable === true ? (
              <>
                <small>{t("renderer:integration.historyAdoptRecommended")}</small>
                <button
                  aria-busy={pending === "adopt-history"}
                  className="button button--primary integration-history__action"
                  disabled={historyActionBusy}
                  onClick={onAdoptHistory}
                  type="button"
                >
                  {pending === "adopt-history" ? <ActivityIndicator /> : null}
                  {pending === "adopt-history"
                    ? t("renderer:integration.adoptingHistory")
                    : t("renderer:integration.adoptHistory")}
                </button>
              </>
            ) : null}
            {history.repairRequired && history.backupAvailable ? (
              <>
                <small>{t("renderer:integration.historyExactRestoreWarning")}</small>
                <button
                  aria-busy={pending === "restore-history"}
                  className="button button--danger integration-history__action"
                  disabled={historyActionBusy}
                  onClick={onRestoreHistory}
                  type="button"
                >
                  {pending === "restore-history" ? <ActivityIndicator /> : null}
                  {pending === "restore-history"
                    ? t("renderer:integration.restoringHistory")
                    : t("renderer:integration.restoreHistory")}
                </button>
              </>
            ) : null}
            {connected &&
            !status.restartRequired &&
            nativeHistoryFound &&
            !history.repairRequired ? (
              <button
                aria-busy={pending === "restart-codex"}
                className="button integration-history__action"
                disabled={historyActionBusy}
                onClick={() => onRestartCodex(true)}
                type="button"
              >
                {pending === "restart-codex" ? <ActivityIndicator /> : null}
                {pending === "restart-codex"
                  ? t("renderer:integration.restartingCodex")
                  : t("renderer:integration.migrateHistory")}
              </button>
            ) : null}
            {connected &&
            !status.restartRequired &&
            nativeHistoryFound &&
            !history.repairRequired ? (
              <small>{t("renderer:integration.restartWarning")}</small>
            ) : null}
          </div>
        ) : null}
        {connected ? (
          <div className="integration-native-auth" role="note">
            <strong>{t("renderer:integration.nativeAccountTitle")}</strong>
            <span>{t("renderer:integration.nativeAccountDescription")}</span>
            <span>{t("renderer:integration.nativeAccountRestoreWarning")}</span>
          </div>
        ) : null}
        <div className="integration-action-row">
          {canConnect ? (
            <button
              aria-describedby={historyLoading ? "integration-history-loading" : undefined}
              aria-busy={pending === "connect"}
              className="button button--primary"
              disabled={isInitialConnectDisabled(consent, pending !== null, historyLoading)}
              onClick={onConnect}
              type="button"
            >
              {pending === "connect" ? <ActivityIndicator /> : null}
              {pending === "connect"
                ? t("renderer:integration.connecting")
                : t("renderer:integration.connect")}
            </button>
          ) : null}
          {connected || migratedHistoryFound || (needsRepair && canDisconnect) ? (
            <button
              aria-busy={pending === "disconnect"}
              className="button"
              disabled={historyActionBusy || (!connected && !migratedHistoryFound && !consent)}
              onClick={onDisconnect}
              type="button"
            >
              {pending === "disconnect" ? <ActivityIndicator /> : null}
              {pending === "disconnect"
                ? t("renderer:integration.restoring")
                : t(
                    migratedHistoryFound && !connected
                      ? "renderer:integration.restoreChats"
                      : migratedHistoryFound
                        ? "renderer:integration.restoreChatsDisconnect"
                        : "renderer:integration.disconnect",
                  )}
            </button>
          ) : null}
          {needsRepair ? (
            <button
              aria-busy={pending === "repair"}
              className="button button--danger"
              disabled={!consent || historyActionBusy}
              onClick={() => onRepair("restore-native")}
              type="button"
            >
              {pending === "repair" ? <ActivityIndicator /> : null}
              {pending === "repair"
                ? t("renderer:integration.repairing")
                : t("renderer:integration.repair")}
            </button>
          ) : null}
        </div>
      </div>

      <div className="integration-safety" role="note">
        <strong>{t("renderer:integration.safetyTitle")}</strong>
        <span>{t("renderer:integration.safetyDescription")}</span>
        <span>{t("renderer:integration.historyVisibility")}</span>
      </div>
    </section>
  );
}

export function IntegrationScreen() {
  const { t } = useAppLocalization();
  const [status, setStatus] = useState<IntegrationStatusResponse | null>(null);
  const [platform, setPlatform] = useState<AppStatusResponse["platform"] | null>(null);
  const [history, setHistory] = useState<SessionHistoryStatusResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recoveryFailure, setRecoveryFailure] = useState<IntegrationRecoveryFailure | null>(() =>
    storedRecoveryFailure(t),
  );
  const [message, setMessage] = useState<string | null>(null);
  const [mode, setMode] = useState<IntegrationModeStatusResponse | null>(null);
  const [accounts, setAccounts] = useState<readonly AccountDto[]>([]);
  const [routing, setRouting] = useState<RoutingStatusResponse | null>(null);
  const [draftMode, setDraftMode] = useState<IntegrationModeStatusResponse["mode"] | null>(
    requestedModeFromHash,
  );

  const rememberRecoveryFailure = (
    message: string,
    parts: readonly (string | null | undefined)[],
  ) => {
    const failure = { message, supportCode: boundedSupportCode(parts) };
    setRecoveryFailure(failure);
    try {
      window.sessionStorage.setItem(RECOVERY_FAILURE_STORAGE_KEY, failure.supportCode);
    } catch {
      // The in-memory recovery panel remains available when session storage is blocked.
    }
  };

  const clearRecoveryFailure = () => {
    setRecoveryFailure(null);
    try {
      window.sessionStorage.removeItem(RECOVERY_FAILURE_STORAGE_KEY);
    } catch {
      // A successful action still clears the in-memory recovery panel.
    }
  };

  useEffect(() => {
    let active = true;
    void window.codexSwitcher
      .getIntegrationStatus()
      .then((nextStatus) => {
        if (active) setStatus(nextStatus);
      })
      .catch(() => {
        if (active) setError(t("renderer:integration.loadError"));
      });
    void window.codexSwitcher
      .getAppStatus()
      .then((nextStatus) => {
        if (active) setPlatform(nextStatus.platform);
      })
      .catch(() => undefined);
    void Promise.all([
      window.codexSwitcher.getIntegrationMode(),
      window.codexSwitcher.listAccounts(),
      window.codexSwitcher.getRoutingStatus(),
    ])
      .then(([nextMode, accountResponse, nextRouting]) => {
        if (!active) return;
        setMode(nextMode);
        setAccounts(accountResponse.accounts);
        setRouting(nextRouting);
      })
      .catch(() => {
        if (active) setError(t("renderer:integration.mode.loadError"));
      });
    void window.codexSwitcher
      .getSessionHistoryStatus()
      .then((nextHistory) => {
        if (active) {
          setHistory(nextHistory);
          setHistoryError(null);
        }
      })
      .catch(() => {
        if (active) setHistoryError(t("renderer:integration.historyLoadError"));
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  useEffect(() => {
    let active = true;
    const refreshObservedNativeAccount = () => {
      void Promise.all([
        window.codexSwitcher.getIntegrationMode(),
        window.codexSwitcher.listAccounts(),
      ])
        .then(([nextMode, accountResponse]) => {
          if (!active) return;
          setMode(nextMode);
          setAccounts(accountResponse.accounts);
        })
        .catch(() => {
          if (active) setError(t("renderer:integration.mode.loadError"));
        });
    };
    window.addEventListener("focus", refreshObservedNativeAccount);
    return () => {
      active = false;
      window.removeEventListener("focus", refreshObservedNativeAccount);
    };
  }, [t]);

  const refreshHistory = async (): Promise<SessionHistoryStatusResponse | null> => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const nextHistory = await window.codexSwitcher.getSessionHistoryStatus();
      setHistory(nextHistory);
      return nextHistory;
    } catch {
      setHistoryError(t("renderer:integration.historyLoadError"));
      return null;
    } finally {
      setHistoryLoading(false);
    }
  };

  const mutate = async (
    key: string,
    operation: () => Promise<IntegrationMutationResponse>,
    successMessage: string,
  ) => {
    setPending(key);
    setError(null);
    setMessage(null);
    try {
      const result = await operation();
      setStatus(result.status);
      const failure = actionError(result.errorCode, t);
      if (failure.length > 0) {
        const desktopFailure =
          result.desktopOutcome === undefined
            ? ""
            : ` ${restartOutcomeMessage(result.desktopOutcome, t).message}`;
        const failureMessage =
          result.failureStage === undefined || result.failureStage === null
            ? `${failure}${desktopFailure}`
            : `${failure}${desktopFailure} ${t("renderer:integration.historyRecoveryDetails", {
                stage: result.failureStage,
                cause: result.failureCause ?? "unknown",
              })}`;
        rememberRecoveryFailure(failureMessage, [
          result.errorCode,
          result.desktopOutcome,
          result.failureStage,
          result.failureCause,
        ]);
      } else {
        clearRecoveryFailure();
        setMessage(successMessage);
      }
      void refreshHistory();
    } catch {
      rememberRecoveryFailure(t("renderer:integration.loadError"), ["renderer-ipc", key]);
    } finally {
      setPending(null);
    }
  };

  const restartCodex = async (migrateChats: boolean) => {
    setPending("restart-codex");
    setError(null);
    setMessage(null);
    try {
      const result = await window.codexSwitcher.restartCodex(migrateChats);
      const outcome = restartOutcomeMessage(result.outcome, t);
      if (outcome.kind === "success") {
        clearRecoveryFailure();
        setStatus((current) =>
          current === null ? current : { ...current, restartRequired: false },
        );
        setMessage(
          result.historyOutcome === "migrated"
            ? t("renderer:integration.migrationSucceeded")
            : result.historyOutcome === "unchanged"
              ? t("renderer:integration.migrationUnchanged")
              : outcome.message,
        );
        void refreshHistory();
      } else {
        void refreshHistory();
        rememberRecoveryFailure(
          withRecoveryDetails(
            result.historyOutcome === "failed" || result.historyOutcome === "repair-required"
              ? t("renderer:integration.migrationFailed")
              : outcome.message,
            result,
            t,
          ),
          [
            "restart",
            result.outcome,
            result.historyOutcome,
            result.failureStage,
            result.failureCause,
          ],
        );
      }
    } catch {
      rememberRecoveryFailure(t("renderer:integration.restartCheckFailed"), [
        "renderer-ipc",
        "restart",
      ]);
    } finally {
      setPending(null);
    }
  };

  const restoreHistory = async () => {
    setPending("restore-history");
    setError(null);
    setMessage(null);
    try {
      const result = await window.codexSwitcher.restoreSessionHistory();
      const outcome = restartOutcomeMessage(result.outcome, t);
      void refreshHistory();
      if (outcome.kind === "success" && result.historyOutcome === "restored") {
        clearRecoveryFailure();
        setStatus((current) =>
          current === null ? current : { ...current, restartRequired: false },
        );
        setMessage(t("renderer:integration.historyRestored"));
      } else if (result.historyOutcome === "no-backup") {
        rememberRecoveryFailure(t("renderer:integration.historyBackupUnavailable"), [
          "history-restore",
          result.outcome,
          result.historyOutcome,
        ]);
      } else {
        rememberRecoveryFailure(
          withRecoveryDetails(
            result.historyOutcome === "failed" || result.historyOutcome === "repair-required"
              ? t("renderer:integration.historyRestoreFailed")
              : outcome.message,
            result,
            t,
          ),
          [
            "history-restore",
            result.outcome,
            result.historyOutcome,
            result.failureStage,
            result.failureCause,
          ],
        );
      }
    } catch {
      rememberRecoveryFailure(t("renderer:integration.historyRestoreFailed"), [
        "renderer-ipc",
        "history-restore",
      ]);
    } finally {
      setPending(null);
    }
  };

  const adoptHistory = async () => {
    setPending("adopt-history");
    setError(null);
    setMessage(null);
    try {
      const result = await window.codexSwitcher.adoptSessionHistory();
      const outcome = restartOutcomeMessage(result.outcome, t);
      void refreshHistory();
      if (outcome.kind === "success" && result.historyOutcome === "adopted") {
        clearRecoveryFailure();
        setMessage(t("renderer:integration.historyAdopted"));
      } else {
        rememberRecoveryFailure(
          withRecoveryDetails(t("renderer:integration.historyRestoreFailed"), result, t),
          [
            "history-adopt",
            result.outcome,
            result.historyOutcome,
            result.failureStage,
            result.failureCause,
          ],
        );
      }
    } catch {
      rememberRecoveryFailure(t("renderer:integration.historyRestoreFailed"), [
        "renderer-ipc",
        "history-adopt",
      ]);
    } finally {
      setPending(null);
    }
  };

  const changeMode = async (
    key: string,
    operation: () => ReturnType<
      | typeof window.codexSwitcher.activateAutomaticIntegration
      | typeof window.codexSwitcher.activateNativeAccount
    >,
  ) => {
    setPending(key);
    setError(null);
    setMessage(null);
    try {
      const result = await operation();
      setMode(result.status);
      notifyAppSummaryChanged();
      if (result.errorCode === null) {
        setDraftMode(null);
        clearRecoveryFailure();
        setMessage(t("renderer:integration.mode.changed"));
        setStatus(await window.codexSwitcher.getIntegrationStatus());
        void refreshHistory();
      } else {
        const failureMessage = modeActionError(result.errorCode, t);
        setError(failureMessage);
        rememberRecoveryFailure(failureMessage, [
          "mode-transition",
          result.errorCode,
          result.failurePhase,
          result.outcome,
        ]);
      }
    } catch {
      setError(t("renderer:integration.mode.operationFailed"));
    } finally {
      setPending(null);
    }
  };

  const changeRoutingStrategy = async (strategy: RoutingStatusResponse["automaticStrategy"]) => {
    setPending("routing-strategy");
    setError(null);
    setMessage(null);
    try {
      setRouting(await window.codexSwitcher.setAutomaticRoutingStrategy(strategy));
      setMessage(t("renderer:integration.routing.strategyChanged"));
    } catch {
      setError(t("renderer:integration.routing.strategyError"));
    } finally {
      setPending(null);
    }
  };

  const changeRoutingPreferences = async (preferences: AutomaticRoutingPreferences) => {
    setPending("routing-preferences");
    setError(null);
    setMessage(null);
    try {
      setRouting(await window.codexSwitcher.setAutomaticRoutingPreferences(preferences));
      setMessage(t("renderer:integration.routing.strategyChanged"));
    } catch {
      setError(t("renderer:integration.routing.strategyError"));
    } finally {
      setPending(null);
    }
  };

  const recoverNativeIntegration = async () => {
    setPending("recover-native");
    setError(null);
    setMessage(null);
    try {
      const result = await window.codexSwitcher.recoverNativeIntegration();
      setMode(result.status);
      if (result.errorCode === null) {
        clearRecoveryFailure();
        setMessage(t("renderer:integration.mode.recoverySucceeded"));
        setStatus(await window.codexSwitcher.getIntegrationStatus());
      } else {
        const failure = modeActionError(result.errorCode, t);
        setError(failure);
        rememberRecoveryFailure(failure, [
          "native-recovery",
          result.errorCode,
          result.failurePhase,
          result.outcome,
        ]);
      }
    } catch {
      setError(t("renderer:integration.mode.recoveryFailed"));
    } finally {
      setPending(null);
    }
  };

  const importNativeAccount = async () => {
    setPending("import-native-account");
    setError(null);
    setMessage(null);
    try {
      const result = await window.codexSwitcher.importNativeAccount();
      setMode(result.status);
      if (result.errorCode !== null) {
        setError(t("renderer:integration.mode.importFailed"));
        return;
      }
      const accountResponse = await window.codexSwitcher.listAccounts();
      setAccounts(accountResponse.accounts);
      notifyAppSummaryChanged();
      setMessage(t("renderer:integration.mode.importSucceeded"));
    } catch {
      setError(t("renderer:integration.mode.importFailed"));
    } finally {
      setPending(null);
    }
  };

  const resolveNativeConflict = async (choice: "codex" | "saved") => {
    const conflict = mode?.credentialConflict;
    if (conflict === null || conflict === undefined) return;
    setPending(`native-conflict:${choice}`);
    setError(null);
    setMessage(null);
    try {
      const result = await window.codexSwitcher.resolveNativeCredentialConflict({
        accountId: conflict.accountId,
        observedAuthSha256: conflict.observedAuthSha256,
        savedCredentialSha256: conflict.savedCredentialSha256,
        choice,
      });
      setMode(result.status);
      if (result.errorCode !== null) {
        setError(t("renderer:integration.mode.credentialConflictFailed"));
      } else {
        setMessage(t("renderer:integration.mode.credentialConflictResolved"));
        notifyAppSummaryChanged();
      }
    } catch {
      setError(t("renderer:integration.mode.credentialConflictFailed"));
    } finally {
      setPending(null);
    }
  };

  if (status === null || mode === null || routing === null) {
    return (
      <section className="integration-panel integration-panel--loading">
        {error ?? <LoadingState>{t("renderer:integration.loading")}</LoadingState>}
      </section>
    );
  }

  const nativeToAutomaticHistoryAvailable =
    mode.mode === "native-manual" &&
    history !== null &&
    history.forward.jsonlRecordsMatched + history.forward.sqliteRowsMatched > 0 &&
    !history.repairRequired;
  const selectedMode = draftMode ?? mode.mode;
  const automaticModeChangePending =
    mode.mode === "native-manual" && selectedMode === "automatic-router";
  const automaticHistoryReady =
    history !== null && historyError === null && !history.repairRequired;

  const modeChooser = (
    <section className="integration-mode" aria-labelledby="integration-mode-title">
      <div>
        <p className="section-kicker">{t("renderer:integration.mode.kicker")}</p>
        <h2 id="integration-mode-title">{t("renderer:integration.mode.title")}</h2>
        <p>{t(`renderer:integration.mode.description.${selectedMode}`)}</p>
        <span className="integration-mode__current">
          {t("renderer:integration.mode.current", {
            mode: t(
              mode.mode === "automatic-router"
                ? "renderer:integration.mode.automatic"
                : "renderer:integration.mode.native",
            ),
          })}
        </span>
      </div>
      <div
        aria-label={t("renderer:integration.mode.title")}
        className="integration-mode__tabs"
        role="tablist"
      >
        <button
          aria-busy={historyLoading && selectedMode !== "automatic-router"}
          aria-controls="integration-mode-panel"
          aria-selected={selectedMode === "automatic-router"}
          className={`integration-mode__tab${
            selectedMode === "automatic-router" ? " integration-mode__tab--selected" : ""
          }`}
          disabled={pending !== null || (historyLoading && selectedMode !== "automatic-router")}
          id="integration-mode-tab-automatic"
          onClick={() => {
            setError(null);
            setMessage(null);
            setDraftMode(mode.mode === "automatic-router" ? null : "automatic-router");
          }}
          title={t("renderer:integration.mode.description.automatic-router")}
          role="tab"
          type="button"
        >
          {historyLoading && selectedMode !== "automatic-router" ? <ActivityIndicator /> : null}
          {t("renderer:integration.mode.automatic")}
        </button>
        <button
          aria-busy={historyLoading && selectedMode !== "native-manual"}
          aria-controls="integration-mode-panel"
          aria-selected={selectedMode === "native-manual"}
          className={`integration-mode__tab${
            selectedMode === "native-manual" ? " integration-mode__tab--selected" : ""
          }`}
          disabled={pending !== null || (historyLoading && selectedMode !== "native-manual")}
          id="integration-mode-tab-native"
          onClick={() => {
            setError(null);
            setMessage(null);
            setDraftMode(mode.mode === "native-manual" ? null : "native-manual");
          }}
          title={t("renderer:integration.mode.nativeHint")}
          role="tab"
          type="button"
        >
          {historyLoading && selectedMode !== "native-manual" ? <ActivityIndicator /> : null}
          {t("renderer:integration.mode.native")}
        </button>
      </div>
    </section>
  );
  const nativeStatusNotice =
    !mode.available &&
    (mode.errorCode === "native-auth-drift" ||
      mode.errorCode === "native-auth-missing" ||
      mode.errorCode === "native-profile-changed") ? (
      <div className="notice notice--warning" role="alert">
        {t(
          mode.errorCode === "native-profile-changed"
            ? "renderer:integration.mode.nativeProfileChanged"
            : mode.errorCode === "native-auth-drift"
              ? "renderer:integration.mode.nativeAuthDrift"
              : "renderer:integration.mode.nativeAuthMissing",
        )}
      </div>
    ) : null;
  const nativeRecoveryNotice =
    mode.errorCode === "recovery-required" ? (
      <div className="notice notice--warning integration-native-recovery" role="alert">
        <strong>{t("renderer:integration.mode.recoveryRequiredTitle")}</strong>
        <span>{t("renderer:integration.mode.recoveryRequiredDescription")}</span>
        <button
          aria-busy={pending === "recover-native"}
          className="button button--primary"
          disabled={pending !== null}
          onClick={() => void recoverNativeIntegration()}
          type="button"
        >
          {pending === "recover-native" ? <ActivityIndicator /> : null}
          {pending === "recover-native"
            ? t("renderer:integration.mode.recovering")
            : t("renderer:integration.mode.recover")}
        </button>
      </div>
    ) : null;

  if (automaticModeChangePending) {
    const historyCheckFailed = historyError !== null || history === null;
    return (
      <section className="integration-panel">
        {modeChooser}
        {nativeRecoveryNotice}
        {nativeStatusNotice}
        <ModeTransitionErrorNotice failure={recoveryFailure} message={error} />
        <section
          aria-labelledby="integration-mode-tab-automatic automatic-mode-confirmation-title"
          className="integration-mode-transition"
          id="integration-mode-panel"
          role="tabpanel"
        >
          <div>
            <p className="section-kicker">{t("renderer:integration.mode.automatic")}</p>
            <h2 id="automatic-mode-confirmation-title">
              {t("renderer:integration.mode.automaticConfirmTitle")}
            </h2>
            <p>{t("renderer:integration.mode.automaticConfirmDescription")}</p>
            <p className="integration-restart__warning">
              {t("renderer:integration.restartWarning")}
            </p>
          </div>

          {historyCheckFailed ? (
            <div className="integration-history integration-history--warning" role="alert">
              <strong>{t("renderer:integration.historyTitle")}</strong>
              <span>{historyError ?? t("renderer:integration.historyLoadError")}</span>
              <button
                aria-busy={historyLoading}
                className="button integration-history__action"
                disabled={historyLoading || pending !== null}
                onClick={() => void refreshHistory()}
                type="button"
              >
                {historyLoading ? <ActivityIndicator /> : null}
                {t("renderer:integration.mode.retryHistory")}
              </button>
            </div>
          ) : history.repairRequired ? (
            <div className="integration-history integration-history--warning" role="alert">
              <strong>{t("renderer:integration.historyTitle")}</strong>
              <span>{t("renderer:integration.historyRepairRequired")}</span>
            </div>
          ) : nativeToAutomaticHistoryAvailable ? (
            <div className="integration-mode-transition__history" role="note">
              <strong>{t("renderer:integration.mode.chatVisibilityPreserved")}</strong>
              <small>{t("renderer:integration.mode.chatVisibilityPreservedHelp")}</small>
            </div>
          ) : (
            <div className="notice notice--success" role="status">
              {t("renderer:integration.mode.noChatChangesNeeded")}
            </div>
          )}

          <div className="integration-mode-transition__actions">
            <button
              aria-busy={pending === "automatic-mode"}
              className="button button--primary"
              disabled={
                pending !== null || historyLoading || !automaticHistoryReady || !mode.available
              }
              onClick={() =>
                void changeMode("automatic-mode", () =>
                  window.codexSwitcher.activateAutomaticIntegration(),
                )
              }
              type="button"
            >
              {pending === "automatic-mode" ? <ActivityIndicator /> : null}
              {pending === "automatic-mode"
                ? t("renderer:integration.mode.switching")
                : t("renderer:integration.mode.applyAutomatic")}
            </button>
            <button
              className="button"
              disabled={pending !== null}
              onClick={() => {
                setDraftMode(null);
                setError(null);
              }}
              type="button"
            >
              {t("common:actions.cancel")}
            </button>
          </div>
        </section>
      </section>
    );
  }

  if (selectedMode === "native-manual") {
    const leavingAutomaticMode = mode.mode === "automatic-router";
    const nativeTransitionHistoryReady =
      !leavingAutomaticMode ||
      (history !== null && historyError === null && !historyLoading && !history.repairRequired);
    const nativeTransitionHistoryFailed =
      leavingAutomaticMode && !historyLoading && (historyError !== null || history === null);
    const transitionHistoryAvailable =
      leavingAutomaticMode &&
      history !== null &&
      history.reverse.jsonlRecordsMatched + history.reverse.sqliteRowsMatched > 0 &&
      !history.repairRequired;
    const unmanagedNativeAccount =
      mode.mode === "native-manual" && mode.observedAccount?.state === "unmanaged"
        ? mode.observedAccount
        : null;
    return (
      <section className="integration-panel">
        {modeChooser}
        {nativeRecoveryNotice}
        {nativeStatusNotice}
        <ModeTransitionErrorNotice failure={recoveryFailure} message={error} />
        {platform === "win32" &&
        !mode.available &&
        mode.errorCode === "credential-store-unsupported" ? (
          <div className="notice notice--warning" role="alert">
            {t("renderer:integration.mode.windowsFileCredentialStoreRequired")}
          </div>
        ) : null}
        {leavingAutomaticMode ? (
          <div className="notice notice--warning" role="note">
            {t("renderer:integration.mode.nativeSelectionPending")}
          </div>
        ) : null}
        {message === null ? null : <div className="notice notice--success">{message}</div>}
        {unmanagedNativeAccount === null ? null : (
          <NativeAccountImportBanner
            account={unmanagedNativeAccount}
            disabled={pending !== null}
            importing={pending === "import-native-account"}
            onImport={() => void importNativeAccount()}
          />
        )}
        {mode.credentialConflict === null || mode.credentialConflict === undefined ? null : (
          <NativeCredentialConflictBanner
            conflict={mode.credentialConflict}
            disabled={pending !== null}
            pending={
              pending === "native-conflict:codex"
                ? "codex"
                : pending === "native-conflict:saved"
                  ? "saved"
                  : null
            }
            onResolve={(choice) => void resolveNativeConflict(choice)}
          />
        )}
        {nativeTransitionHistoryFailed ? (
          <div className="integration-history integration-history--warning" role="alert">
            <strong>{t("renderer:integration.historyTitle")}</strong>
            <span>{t("renderer:integration.mode.nativeHistoryRequired")}</span>
            <button
              aria-busy={historyLoading}
              className="button integration-history__action"
              disabled={historyLoading || pending !== null}
              onClick={() => void refreshHistory()}
              type="button"
            >
              {historyLoading ? <ActivityIndicator /> : null}
              {t("renderer:integration.mode.retryHistory")}
            </button>
          </div>
        ) : leavingAutomaticMode && history?.repairRequired === true ? (
          <div className="integration-history integration-history--warning" role="alert">
            <strong>{t("renderer:integration.historyTitle")}</strong>
            <span>{t("renderer:integration.historyRepairRequired")}</span>
          </div>
        ) : transitionHistoryAvailable ? (
          <div className="integration-mode-transition__history" role="note">
            <strong>{t("renderer:integration.mode.chatVisibilityPreserved")}</strong>
            <small>{t("renderer:integration.mode.chatVisibilityPreservedHelp")}</small>
          </div>
        ) : null}
        <section
          aria-labelledby="integration-mode-tab-native"
          className="routing-accounts"
          id="integration-mode-panel"
          role="tabpanel"
        >
          <div>
            <p className="section-kicker">{t("renderer:integration.mode.native")}</p>
            <h2>{t("renderer:integration.mode.chooseAccount")}</h2>
            <p>{t("renderer:integration.mode.nativeWarning")}</p>
            <p className="integration-restart__warning">
              {t("renderer:integration.restartWarning")}
            </p>
          </div>
          <ul className="routing-account-list">
            {accounts.map((account) => {
              const active = mode.activeAccountId === account.id;
              const displayName = account.displayName?.trim();
              const hasDistinctDisplayName =
                displayName !== undefined &&
                displayName.length > 0 &&
                displayName.toLocaleLowerCase() !== account.email.toLocaleLowerCase();
              const primaryLabel = hasDistinctDisplayName ? displayName : account.email;
              const remainingPercent = effectiveQuotaRemainingPercent(account.quota?.windows);
              const roundedRemaining =
                remainingPercent === null ? null : Math.round(remainingPercent);
              const quotaTone =
                roundedRemaining === null
                  ? "unknown"
                  : roundedRemaining <= 0
                    ? "exhausted"
                    : roundedRemaining <= 15
                      ? "low"
                      : "available";
              return (
                <li
                  className={`routing-account routing-account--quota-${quotaTone}${
                    active ? " routing-account--selected" : ""
                  }`}
                  key={account.id}
                >
                  <div className="routing-account__identity">
                    <strong
                      className="routing-account__title"
                      title={`${primaryLabel} — ${
                        roundedRemaining === null
                          ? t("renderer:app.quotaUnavailable")
                          : `${roundedRemaining}%`
                      }`}
                    >
                      <span className="routing-account__name">{primaryLabel}</span>
                      <span className="routing-account__quota">
                        —{" "}
                        {roundedRemaining === null
                          ? t("renderer:app.quotaUnavailable")
                          : `${roundedRemaining}%`}
                      </span>
                    </strong>
                    {hasDistinctDisplayName ? (
                      <span title={account.email}>{account.email}</span>
                    ) : null}
                  </div>
                  <span className="routing-eligibility routing-eligibility--ready">
                    {active
                      ? t("renderer:integration.mode.inUse")
                      : t("renderer:routing.availability.eligible")}
                  </span>
                  <button
                    aria-busy={pending === account.id}
                    className="button"
                    disabled={
                      active || pending !== null || !nativeTransitionHistoryReady || !mode.available
                    }
                    onClick={() =>
                      void changeMode(account.id, () =>
                        window.codexSwitcher.activateNativeAccount(account.id),
                      )
                    }
                    type="button"
                  >
                    {pending === account.id ? <ActivityIndicator /> : null}
                    {pending === account.id
                      ? t("renderer:integration.mode.switching")
                      : t("renderer:integration.mode.useAndRestart")}
                  </button>
                  <span
                    aria-label={
                      roundedRemaining === null
                        ? t("renderer:app.quotaUnavailable")
                        : t("renderer:quota.percentRemainingLabel", {
                            value: roundedRemaining,
                          })
                    }
                    className="routing-account__quota-meter"
                    role="img"
                  >
                    <span
                      style={{
                        width: `${Math.max(0, Math.min(100, roundedRemaining ?? 0))}%`,
                      }}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      </section>
    );
  }

  return (
    <>
      {modeChooser}
      {nativeRecoveryNotice}
      {nativeStatusNotice}
      <div className="notice" role="note">
        {t("renderer:integration.mode.nativeProfileNote")}
      </div>
      <div
        aria-labelledby="integration-mode-tab-automatic"
        className="integration-mode-content"
        id="integration-mode-panel"
        role="tabpanel"
      >
        {mode.mode === "automatic-router" ? (
          <AutomaticRoutingSettings
            accounts={accounts}
            busy={pending !== null}
            connected={
              status.code === "connected-and-healthy" &&
              status.managed &&
              status.bound &&
              status.router === "healthy"
            }
            onStrategy={(strategy) => void changeRoutingStrategy(strategy)}
            onPreferences={(preferences) => void changeRoutingPreferences(preferences)}
            routing={routing}
            saving={pending === "routing-strategy" || pending === "routing-preferences"}
          />
        ) : null}
        <IntegrationPanel
          error={error}
          recoveryFailure={recoveryFailure}
          history={history}
          historyError={historyError}
          historyLoading={historyLoading}
          message={message}
          onConnect={() =>
            void mutate(
              "connect",
              () => window.codexSwitcher.connectIntegration(true),
              t("renderer:integration.connected"),
            )
          }
          onDisconnect={() =>
            void mutate(
              "disconnect",
              () => window.codexSwitcher.disconnectIntegration(),
              t("renderer:integration.restored"),
            )
          }
          onRepair={(strategy) =>
            void mutate(
              "repair",
              () => window.codexSwitcher.repairIntegration(strategy),
              t("renderer:integration.repaired"),
            )
          }
          onAdoptHistory={() => void adoptHistory()}
          onRestoreHistory={() => void restoreHistory()}
          onRestartCodex={(migrateChats) => void restartCodex(migrateChats)}
          pending={pending}
          status={status}
        />
      </div>
    </>
  );
}
