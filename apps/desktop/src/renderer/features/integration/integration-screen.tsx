import { useCallback, useEffect, useRef, useState } from "react";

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
    case "busy":
      return translate("renderer:integration.restartBusy");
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
    case "busy":
      return translate("renderer:integration.restartBusy");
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
const HISTORY_STATUS_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error("Session history status timed out")),
      timeoutMs,
    );
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("Session history status failed"));
      },
    );
  });
}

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
  onRefresh,
}: {
  readonly message: string | null;
  readonly failure: IntegrationRecoveryFailure | null;
  readonly onRefresh?: (() => void) | undefined;
}) {
  const { t } = useAppLocalization();
  if (message === null) return null;
  return (
    <div className="notice notice--error integration-mode-error" role="alert">
      <span>{message}</span>
      {onRefresh === undefined ? null : (
        <button className="button" onClick={onRefresh} type="button">
          {t("renderer:app.nativeSwitchGuard.retry")}
        </button>
      )}
      {failure === null ? null : (
        <details>
          <summary>{t("renderer:integration.recoveryInstructions")}</summary>
          <small>
            {t("renderer:integration.recoverySupportCode")}: <code>{failure.supportCode}</code>
          </small>
          <a href="#/diagnostics">{t("renderer:integration.recoveryDiagnostics")}</a>
        </details>
      )}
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
  void historyLoading;
  return !consent || busy;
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
  readonly onRetryHistory?: () => void;
  readonly onRefresh?: () => void;
  readonly onRestoreHistory: () => void;
  readonly onRestartCodex: (migrateChats: boolean) => void;
}

function HistoryRecoveryCard({
  history,
  historyLoading,
  historyError,
  pending,
  onAdoptHistory,
  onRestoreHistory,
  onRetryHistory,
}: Pick<
  IntegrationPanelProps,
  | "history"
  | "historyLoading"
  | "historyError"
  | "pending"
  | "onAdoptHistory"
  | "onRestoreHistory"
  | "onRetryHistory"
>) {
  const { t } = useAppLocalization();
  if (!historyLoading && historyError === null && history?.repairRequired !== true) return null;
  const adoptable = history?.recovery?.adoptable === true;
  const backupAvailable = history?.recovery?.backupState === "valid";
  const disabled = pending !== null || historyLoading;
  return (
    <section
      className="integration-history integration-history--warning"
      role={historyLoading ? undefined : "status"}
    >
      <strong>{t("renderer:integration.historyTitle")}</strong>
      {historyLoading ? (
        <LoadingState compact id="integration-history-loading">
          {t("renderer:integration.historyLoading")}
        </LoadingState>
      ) : (
        <>
          <span>{historyError ?? t("renderer:integration.historyRepairRequired")}</span>
          {historyError === null && adoptable ? (
            <button
              className="button button--primary"
              disabled={disabled}
              onClick={onAdoptHistory}
              type="button"
            >
              {t("renderer:integration.adoptHistory")}
            </button>
          ) : historyError === null && backupAvailable ? (
            <>
              <small>{t("renderer:integration.historyExactRestoreWarning")}</small>
              <button
                className="button button--danger"
                disabled={disabled}
                onClick={onRestoreHistory}
                type="button"
              >
                {t("renderer:integration.restoreHistory")}
              </button>
            </>
          ) : (
            <button className="button" disabled={disabled} onClick={onRetryHistory} type="button">
              {t("renderer:integration.mode.retryHistory")}
            </button>
          )}
          {history?.recovery?.failureStage == null ? null : (
            <details>
              <summary>{t("renderer:integration.recoveryInstructions")}</summary>
              {t("renderer:integration.historyRecoveryDetails", {
                stage: history.recovery.failureStage,
                cause: history.recovery.failureCause ?? "unknown",
              })}
            </details>
          )}
        </>
      )}
    </section>
  );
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
  onRetryHistory = () => undefined,
  onRefresh = () => undefined,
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

      <ModeTransitionErrorNotice
        failure={recoveryFailure}
        message={recoveryFailure?.message ?? error}
        onRefresh={onRefresh}
      />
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
              disabled={pending !== null || (effectiveMigrateChats && historyLoading)}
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
              disabled={pending !== null}
              onChange={(event) => setConsent(event.target.checked)}
              type="checkbox"
            />
            <span>{t("renderer:integration.consent")}</span>
          </label>
        )}
        <HistoryRecoveryCard
          history={history}
          historyLoading={historyLoading}
          historyError={historyError}
          pending={pending}
          onAdoptHistory={onAdoptHistory}
          onRestoreHistory={onRestoreHistory}
          onRetryHistory={onRetryHistory}
        />
        {!historyLoading &&
        historyError === null &&
        history !== null &&
        !history.repairRequired &&
        (connected || migratedHistoryFound) ? (
          <section className="integration-history">
            <strong>{t("renderer:integration.historyTitle")}</strong>
            <span>{t("renderer:integration.mode.chatVisibilityPreservedHelp")}</span>
            {connected && nativeHistoryFound ? (
              <button
                className="button"
                disabled={historyActionBusy}
                onClick={() => onRestartCodex(true)}
                type="button"
              >
                {t("renderer:integration.migrateHistory")}
              </button>
            ) : null}
          </section>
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
  const mounted = useRef(true);
  const summaryRevision = useRef(0);
  const historyRevision = useRef(0);
  const [nativeAccountChoice, setNativeAccountChoice] = useState<string | null>(null);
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

  const refreshSummary = useCallback(async () => {
    const revision = ++summaryRevision.current;
    try {
      const [nextStatus, nextMode, app, accountResponse, nextRouting] = await withTimeout(
        Promise.all([
          window.codexSwitcher.getIntegrationStatus(),
          window.codexSwitcher.getIntegrationMode(),
          window.codexSwitcher.getAppStatus().catch(() => null),
          window.codexSwitcher.listAccounts(),
          window.codexSwitcher.getRoutingStatus(),
        ]),
        HISTORY_STATUS_TIMEOUT_MS,
      );
      if (!mounted.current || revision !== summaryRevision.current) return null;
      setStatus(nextStatus);
      setMode(nextMode);
      if (app !== null) setPlatform(app.platform);
      setAccounts(accountResponse.accounts);
      setRouting(nextRouting);
      return { status: nextStatus, mode: nextMode };
    } catch {
      if (mounted.current && revision === summaryRevision.current) {
        setError(t("renderer:integration.loadError"));
      }
      return null;
    }
  }, [t]);

  const refreshHistory = useCallback(async (): Promise<SessionHistoryStatusResponse | null> => {
    const revision = ++historyRevision.current;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const nextHistory = await withTimeout(
        window.codexSwitcher.getSessionHistoryStatus(),
        HISTORY_STATUS_TIMEOUT_MS,
      );
      if (!mounted.current || revision !== historyRevision.current) return null;
      setHistory(nextHistory);
      return nextHistory;
    } catch {
      if (mounted.current && revision === historyRevision.current) {
        setHistoryError(t("renderer:integration.historyLoadError"));
      }
      return null;
    } finally {
      if (mounted.current && revision === historyRevision.current) setHistoryLoading(false);
    }
  }, [t]);

  const refreshAll = async () => {
    await Promise.all([refreshSummary(), refreshHistory()]);
  };

  useEffect(() => {
    mounted.current = true;
    void Promise.resolve().then(refreshSummary);
    void Promise.resolve().then(refreshHistory);
    const onFocus = () => {
      void refreshSummary();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      mounted.current = false;
      summaryRevision.current += 1;
      historyRevision.current += 1;
      window.removeEventListener("focus", onFocus);
    };
  }, [refreshSummary, refreshHistory]);

  const mutate = async (
    key: string,
    operation: () => Promise<IntegrationMutationResponse>,
    successMessage: string,
  ) => {
    summaryRevision.current += 1;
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
      await refreshSummary();
      setPending(null);
    }
  };

  const restartCodex = async (migrateChats: boolean) => {
    summaryRevision.current += 1;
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
      await refreshSummary();
      setPending(null);
    }
  };

  const restoreHistory = async () => {
    if (!window.confirm(t("renderer:integration.historyExactRestoreWarning"))) return;
    summaryRevision.current += 1;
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
      await refreshSummary();
      setPending(null);
    }
  };

  const adoptHistory = async () => {
    summaryRevision.current += 1;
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
      await refreshSummary();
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
    summaryRevision.current += 1;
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
      await refreshSummary();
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
      await refreshSummary();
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
      await refreshSummary();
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
      await refreshSummary();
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
      await refreshSummary();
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
      await refreshSummary();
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

  const selectedMode = draftMode ?? mode.mode;
  const automaticModeChangePending =
    mode.mode === "native-manual" && selectedMode === "automatic-router";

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
          aria-controls="integration-mode-panel"
          aria-selected={selectedMode === "automatic-router"}
          className={`integration-mode__tab${
            selectedMode === "automatic-router" ? " integration-mode__tab--selected" : ""
          }`}
          disabled={pending !== null}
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
          {t("renderer:integration.mode.automatic")}
        </button>
        <button
          aria-controls="integration-mode-panel"
          aria-selected={selectedMode === "native-manual"}
          className={`integration-mode__tab${
            selectedMode === "native-manual" ? " integration-mode__tab--selected" : ""
          }`}
          disabled={pending !== null}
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
    return (
      <section className="integration-panel">
        {modeChooser}
        {nativeRecoveryNotice}
        {nativeStatusNotice}
        <ModeTransitionErrorNotice
          failure={recoveryFailure}
          message={error}
          onRefresh={() => void refreshAll()}
        />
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

          <HistoryRecoveryCard
            history={history}
            historyLoading={historyLoading}
            historyError={historyError}
            pending={pending}
            onRetryHistory={() => void refreshHistory()}
            onAdoptHistory={() => void adoptHistory()}
            onRestoreHistory={() => void restoreHistory()}
          />
          <p className="integration-mode-transition__history">
            {t("renderer:integration.mode.chatVisibilityPreserved")}
          </p>

          <div className="integration-mode-transition__actions">
            <button
              aria-busy={pending === "automatic-mode"}
              className="button button--primary"
              disabled={pending !== null || !mode.available}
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
    const unmanagedNativeAccount =
      mode.mode === "native-manual" && mode.observedAccount?.state === "unmanaged"
        ? mode.observedAccount
        : null;
    const chosenAccountId = nativeAccountChoice ?? mode.activeAccountId ?? accounts[0]?.id;
    return (
      <section className="integration-panel">
        {modeChooser}
        {nativeRecoveryNotice}
        {nativeStatusNotice}
        <ModeTransitionErrorNotice
          failure={recoveryFailure}
          message={error}
          onRefresh={() => void refreshAll()}
        />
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
        <HistoryRecoveryCard
          history={history}
          historyLoading={historyLoading}
          historyError={historyError}
          pending={pending}
          onRetryHistory={() => void refreshHistory()}
          onAdoptHistory={() => void adoptHistory()}
          onRestoreHistory={() => void restoreHistory()}
        />
        <p>{t("renderer:integration.mode.chatVisibilityPreserved")}</p>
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
          <label>
            <span>{t("renderer:integration.mode.chooseAccount")}</span>
            <select
              aria-label={t("renderer:integration.mode.chooseAccount")}
              disabled={pending !== null}
              value={chosenAccountId ?? ""}
              onChange={(event) => setNativeAccountChoice(event.currentTarget.value)}
            >
              {accounts.map((account, index) => (
                <option key={account.id} value={account.id}>
                  {`${index + 1}. ${account.displayName?.trim() || account.email}`}
                </option>
              ))}
            </select>
          </label>
          <a className="button" href="#/dashboard">
            {t("common:actions.openDashboard")}
          </a>
          <ul className="routing-account-list">
            {accounts
              .filter((account) => account.id === chosenAccountId)
              .map((account) => {
                const active = mode.mode === "native-manual" && mode.activeAccountId === account.id;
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
                      disabled={active || pending !== null || !mode.available}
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
              (status.code === "connected-and-healthy" ||
                status.code === "connected-router-stopped") &&
              status.managed &&
              status.bound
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
          onRetryHistory={() => void refreshHistory()}
          onRefresh={() => void refreshAll()}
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
