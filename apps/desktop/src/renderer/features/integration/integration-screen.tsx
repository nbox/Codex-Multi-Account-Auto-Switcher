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
import { ActivityIndicator, LoadingState } from "../../components/activity-indicator.js";
import { NativeAccountImportBanner } from "../../components/native-account-import-banner.js";
import { NativeCredentialConflictBanner } from "../../components/native-credential-conflict-banner.js";
import { useAppLocalization } from "../../localization.js";
import { notifyAppSummaryChanged } from "../../app-summary-events.js";
import { AutomaticRoutingSettings } from "../routing/automatic-routing-settings.js";
import { AccountSelectionSummary } from "../accounts/account-summary.js";
import { useQuotaClock } from "../quota/use-quota-clock.js";

function isNativeAccountSelectable(account: AccountDto): boolean {
  return account.enabled && account.status !== "reauth-required" && account.status !== "error";
}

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
    default:
      return modeActionError(errorCode, translate);
  }
}

function modeActionError(
  errorCode: IntegrationModeMutationResponse["errorCode"],
  translate: (key: TranslationKey) => string,
): string {
  switch (errorCode) {
    case "configuration-conflict":
      return translate("renderer:integration.error.configuration-conflict");
    case "consent-required":
      return translate("renderer:integration.error.consent-required");
    case "invalid-artifact":
      return translate("renderer:integration.error.invalid-artifact");
    case "invalid-paths":
      return translate("renderer:integration.error.invalid-paths");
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
    case "native-auth-missing":
      return translate("renderer:integration.mode.nativeAuthMissing");
    case "native-auth-drift":
      return translate("renderer:integration.mode.nativeAuthDrift");
    case "native-profile-changed":
      return translate("renderer:integration.mode.nativeProfileChanged");
    case "credential-store-unsupported":
      return translate("renderer:integration.mode.windowsFileCredentialStoreRequired");
    case "file-store-policy-blocked":
      return translate("renderer:integration.mode.windowsFileStorePolicyBlocked");
    case "file-store-setup-failed":
      return translate("renderer:integration.mode.windowsFileStoreSetupFailed");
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
          message: translate(
            supportCode.split(":").includes("codex-cli-running")
              ? "renderer:integration.stoppedActionCliRunning"
              : "renderer:integration.recoveryPreviousFailure",
          ),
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
  processBlocked = false,
}: {
  readonly message: string | null;
  readonly failure: IntegrationRecoveryFailure | null;
  readonly onRefresh?: (() => void) | undefined;
  readonly processBlocked?: boolean;
}) {
  const { t } = useAppLocalization();
  if (message === null && !processBlocked) return null;
  const checkProcess =
    processBlocked || failure?.supportCode.split(":").includes("codex-cli-running");
  return (
    <div className="notice notice--error integration-mode-error" role="alert">
      <span>{processBlocked ? t("renderer:integration.stoppedActionCliRunning") : message}</span>
      {onRefresh === undefined ? null : (
        <button className="button" onClick={onRefresh} type="button">
          {t(
            checkProcess
              ? "renderer:integration.checkProcessesAgain"
              : "renderer:integration.refreshStatus",
          )}
        </button>
      )}
      {failure === null ? null : (
        <details>
          <summary>{t("renderer:integration.recoveryInstructions")}</summary>
          <div className="integration-mode-error__details">
            <small>
              {t("renderer:integration.recoverySupportCode")}: <code>{failure.supportCode}</code>
            </small>
            <a href="#/diagnostics">{t("renderer:integration.recoveryDiagnostics")}</a>
          </div>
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
      return { kind: "error", message: translate("renderer:integration.stoppedActionCliRunning") };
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

export interface IntegrationPanelProps {
  readonly status: IntegrationStatusResponse;
  readonly history: SessionHistoryStatusResponse | null;
  readonly historyLoading: boolean;
  readonly historyError: string | null;
  readonly pending: string | null;
  readonly error: string | null;
  readonly recoveryFailure?: IntegrationRecoveryFailure | null;
  readonly message: string | null;
  readonly fileStoreSetupAvailable?: boolean;
  readonly onConnect: () => void;
  readonly onDisconnect: () => void;
  readonly onRepair: (strategy: "restore-native" | "reconnect") => void;
  readonly onAdoptHistory?: () => void;
  readonly onRetryHistory?: () => void;
  readonly onAssessHistory?: (() => void) | undefined;
  readonly onRefresh?: () => void;
  readonly onRestoreHistory: () => void;
  readonly onRestartCodex: () => void;
}

function HistoryRecoveryCard({
  history,
  historyLoading,
  historyError,
  pending,
  onAdoptHistory,
  onRestoreHistory,
  onRetryHistory,
  onAssessHistory,
}: Pick<
  IntegrationPanelProps,
  | "history"
  | "historyLoading"
  | "historyError"
  | "pending"
  | "onAdoptHistory"
  | "onRestoreHistory"
  | "onRetryHistory"
  | "onAssessHistory"
>) {
  const { t } = useAppLocalization();
  if (history?.repairRequired !== true) return null;
  const adoptable = history?.recovery?.adoptable === true;
  const backupAvailable = history?.recovery?.backupState === "valid";
  const disabled = pending !== null || historyLoading;
  const insufficientStorage =
    (history.recovery?.failureCause ?? history.failureCause) === "insufficient-storage";
  return (
    <section
      className="integration-history integration-history--warning"
      role={historyLoading ? undefined : "status"}
    >
      <strong>{t("renderer:integration.historyRepairRequired")}</strong>
      {insufficientStorage ? <span>{t("renderer:integration.historyDiskFull")}</span> : null}
      {historyLoading ? (
        <LoadingState compact id="integration-history-loading">
          {t("renderer:integration.historyLoading")}
        </LoadingState>
      ) : (
        <>
          {historyError === null ? null : <span>{historyError}</span>}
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
            <>
              {history.recovery !== null && historyError === null ? (
                <span>{t("renderer:integration.historyBackupUnavailable")}</span>
              ) : null}
              <button
                className="button"
                disabled={disabled}
                onClick={onAssessHistory ?? onRetryHistory}
                type="button"
              >
                {t(
                  history.recovery === null
                    ? "renderer:integration.checkHistoryRecovery"
                    : "renderer:integration.mode.retryHistory",
                )}
              </button>
              {history.recovery === null && historyError === null ? null : (
                <a href="#/diagnostics">{t("renderer:integration.recoveryDiagnostics")}</a>
              )}
            </>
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
  fileStoreSetupAvailable = false,
  onConnect,
  onDisconnect,
  onRepair,
  onAdoptHistory = () => undefined,
  onRetryHistory = () => undefined,
  onAssessHistory,
  onRefresh = () => undefined,
  onRestoreHistory,
  onRestartCodex,
}: IntegrationPanelProps) {
  const { t } = useAppLocalization();
  const [consent, setConsent] = useState(false);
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
  const processBlocked = status.stoppedActionPreflight === "codex-cli-running";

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
          {status.cli === "found" ? null : (
            <small>{t(`renderer:integration.cliState.${status.cli}`)}</small>
          )}
        </article>
        <article className="integration-summary-card">
          <span>{t("renderer:integration.router")}</span>
          <strong>
            {status.router === "healthy"
              ? t("common:status.healthy")
              : t("common:status.unavailable")}
          </strong>
        </article>
      </div>

      <ModeTransitionErrorNotice
        failure={recoveryFailure}
        message={recoveryFailure?.message ?? error}
        onRefresh={onRefresh}
        processBlocked={processBlocked}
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
            <button
              aria-busy={pending === "restart-codex"}
              className="button button--primary integration-restart__button"
              disabled={pending !== null || processBlocked}
              onClick={onRestartCodex}
              type="button"
            >
              {pending === "restart-codex" ? <ActivityIndicator /> : null}
              {pending === "restart-codex"
                ? t("renderer:integration.restartingCodex")
                : t("renderer:integration.restartCodex")}
            </button>
          </div>
        ) : connected ? null : (
          <label className="integration-consent">
            <input
              checked={consent}
              disabled={pending !== null}
              onChange={(event) => setConsent(event.target.checked)}
              type="checkbox"
            />
            <span>
              {t(
                canConnect && fileStoreSetupAvailable
                  ? "renderer:integration.mode.windowsFileStoreConsent"
                  : "renderer:integration.consent",
              )}
            </span>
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
          onAssessHistory={onAssessHistory}
        />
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
              aria-busy={pending === "connect"}
              className="button button--primary"
              disabled={isInitialConnectDisabled(
                consent,
                pending !== null || processBlocked || status.operationInProgress === true,
                historyLoading,
              )}
              onClick={onConnect}
              type="button"
            >
              {pending === "connect" ? <ActivityIndicator /> : null}
              {pending === "connect"
                ? t("renderer:integration.connecting")
                : t(
                    fileStoreSetupAvailable
                      ? "renderer:integration.mode.windowsFileStoreConnect"
                      : "renderer:integration.connect",
                  )}
            </button>
          ) : null}
          {connected || (needsRepair && canDisconnect) ? (
            <button
              aria-busy={pending === "disconnect"}
              className="button"
              disabled={pending !== null || (!connected && !consent)}
              onClick={onDisconnect}
              type="button"
            >
              {pending === "disconnect" ? <ActivityIndicator /> : null}
              {pending === "disconnect"
                ? t("renderer:integration.restoring")
                : t("renderer:integration.disconnect")}
            </button>
          ) : null}
          {needsRepair ? (
            <button
              aria-busy={pending === "repair"}
              className="button button--danger"
              disabled={!consent || pending !== null || status.operationInProgress === true}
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
    </section>
  );
}

export function IntegrationScreen() {
  const { t, locale } = useAppLocalization();
  const [status, setStatus] = useState<IntegrationStatusResponse | null>(null);
  const [platform, setPlatform] = useState<AppStatusResponse["platform"] | null>(null);
  const [history, setHistory] = useState<SessionHistoryStatusResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [checkedHistory, setCheckedHistory] = useState<{
    direction: "forward" | "reverse";
    threadId?: string;
  } | null>(null);
  const [chatLink, setChatLink] = useState("");
  const requestedThread =
    /^(?:codex:\/\/threads\/)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu
      .exec(chatLink.trim())?.[1]
      ?.toLowerCase();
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
  const actionInProgress = useRef(false);
  const historyRevision = useRef(0);
  const historyPreviewRevision = useRef(0);
  const historyAssessmentRunning = useRef(false);
  const [routing, setRouting] = useState<RoutingStatusResponse | null>(null);
  const [draftMode, setDraftMode] = useState<IntegrationModeStatusResponse["mode"] | null>(
    requestedModeFromHash,
  );
  const nativeNow = useQuotaClock();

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
    if (actionInProgress.current) return null;
    const revision = ++summaryRevision.current;
    try {
      const [nextStatus, nextMode] = await withTimeout(
        Promise.all([
          window.codexSwitcher.getIntegrationStatus(true),
          window.codexSwitcher.getIntegrationMode(),
        ]),
        HISTORY_STATUS_TIMEOUT_MS,
      );
      if (!mounted.current || actionInProgress.current || revision !== summaryRevision.current)
        return null;
      setStatus(nextStatus);
      setMode(nextMode);
      if (nextMode.errorCode !== "native-profile-changed") {
        // A slow account or routing read must not hide the process blocker or a recovery action.
        const publish = <T,>(read: Promise<T>, apply: (value: T) => void) => {
          void read
            .then((value) => {
              if (mounted.current && revision === summaryRevision.current) apply(value);
            })
            .catch(() => undefined);
        };
        publish(window.codexSwitcher.getAppStatus(), (app) => setPlatform(app.platform));
        publish(window.codexSwitcher.listAccounts(), (result) => setAccounts(result.accounts));
        publish(window.codexSwitcher.getRoutingStatus(), setRouting);
      }
      return { status: nextStatus, mode: nextMode };
    } catch {
      if (mounted.current && revision === summaryRevision.current) {
        setError(t("renderer:integration.loadError"));
      }
      return null;
    }
  }, [t]);

  const refreshHistory = useCallback(
    async (
      assessRecovery?: true,
      direction?: "forward" | "reverse",
      threadId?: string,
    ): Promise<SessionHistoryStatusResponse | null> => {
      if (historyAssessmentRunning.current) return null;
      if (assessRecovery) historyAssessmentRunning.current = true;
      const revision = ++historyRevision.current;
      const previewRevision = historyPreviewRevision.current;
      setHistoryLoading(true);
      setHistoryError(null);
      try {
        // Assessing the actual backup can take minutes. Keep the known incident visible while waiting.
        const nextHistory = await (assessRecovery
          ? window.codexSwitcher.getSessionHistoryStatus(
              true,
              ...(threadId === undefined ? [] : ([threadId] as const)),
            )
          : withTimeout(window.codexSwitcher.getSessionHistoryStatus(), HISTORY_STATUS_TIMEOUT_MS));
        if (!mounted.current || revision !== historyRevision.current) return null;
        setHistory(nextHistory);
        setCheckedHistory(
          previewRevision === historyPreviewRevision.current && direction !== undefined
            ? { direction, ...(threadId === undefined ? {} : { threadId }) }
            : null,
        );
        return nextHistory;
      } catch {
        if (mounted.current && revision === historyRevision.current) {
          setHistoryError(t("renderer:integration.historyLoadError"));
        }
        return null;
      } finally {
        if (assessRecovery) historyAssessmentRunning.current = false;
        if (mounted.current && revision === historyRevision.current) setHistoryLoading(false);
      }
    },
    [t],
  );

  const refreshAll = async () => {
    const revision = summaryRevision.current + 1;
    const next = await refreshSummary();
    if (
      next !== null &&
      mounted.current &&
      !actionInProgress.current &&
      revision === summaryRevision.current &&
      next.status.operationInProgress === false &&
      next.mode.available &&
      next.mode.errorCode === null &&
      (recoveryFailure?.supportCode.split(":").includes("busy") === true ||
        (next.status.stoppedActionPreflight === "ready" &&
          recoveryFailure?.supportCode.split(":").includes("codex-cli-running") === true))
    ) {
      clearRecoveryFailure();
      setError(null);
    }
  };

  useEffect(() => {
    mounted.current = true;
    void Promise.resolve().then(refreshSummary);
    void Promise.resolve().then(() => refreshHistory());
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
    actionInProgress.current = true;
    summaryRevision.current += 1;
    setPending(key);
    setError(null);
    setMessage(null);
    try {
      const result = await operation();
      setStatus(result.status);
      const failure = actionError(result.errorCode, t);
      if (failure.length > 0) {
        const desktopOutcome =
          result.desktopOutcome === undefined
            ? null
            : restartOutcomeMessage(result.desktopOutcome, t);
        const failureMessage =
          result.failureCause === "insufficient-storage"
            ? t("renderer:integration.historyDiskFull")
            : key === "open-without-switcher" && result.changed && desktopOutcome?.kind === "error"
              ? desktopOutcome.message
              : desktopOutcome?.kind === "error"
                ? `${failure} ${desktopOutcome.message}`
                : failure;
        rememberRecoveryFailure(failureMessage, [
          result.errorCode,
          result.desktopOutcome,
          result.failureStage,
          result.failureCause,
          result.failurePhase,
        ]);
      } else {
        clearRecoveryFailure();
        setMessage(successMessage);
      }
      if (key !== "open-without-switcher") void refreshHistory();
    } catch {
      rememberRecoveryFailure(t("renderer:integration.loadError"), ["renderer-ipc", key]);
    } finally {
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  const restartCodex = async (migrateChats: boolean, threadId?: string) => {
    actionInProgress.current = true;
    summaryRevision.current += 1;
    setPending("restart-codex");
    setError(null);
    setMessage(null);
    try {
      const result = await window.codexSwitcher.restartCodex(
        migrateChats,
        ...(threadId === undefined ? [] : ([threadId] as const)),
      );
      const outcome = restartOutcomeMessage(result.outcome, t);
      if (
        outcome.kind === "success" &&
        result.errorCode == null &&
        result.historyOutcome !== "failed" &&
        result.historyOutcome !== "repair-required"
      ) {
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
          result.failureCause === "insufficient-storage"
            ? t("renderer:integration.historyDiskFull")
            : result.errorCode != null
              ? modeActionError(result.errorCode, t)
              : result.historyOutcome === "failed" || result.historyOutcome === "repair-required"
                ? t("renderer:integration.migrationFailed")
                : outcome.message,
          [
            "restart",
            result.outcome,
            result.historyOutcome,
            result.failureStage,
            result.failureCause,
            result.errorCode,
            result.failurePhase,
          ],
        );
      }
    } catch {
      rememberRecoveryFailure(t("renderer:integration.restartCheckFailed"), [
        "renderer-ipc",
        "restart",
      ]);
    } finally {
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  const restoreHistory = async () => {
    if (!window.confirm(t("renderer:integration.historyExactRestoreWarning"))) return;
    actionInProgress.current = true;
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
          result.failureCause === "insufficient-storage"
            ? t("renderer:integration.historyDiskFull")
            : result.historyOutcome === "failed" || result.historyOutcome === "repair-required"
              ? t("renderer:integration.historyRestoreFailed")
              : outcome.message,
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
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  const adoptHistory = async () => {
    actionInProgress.current = true;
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
          result.outcome === "codex-cli-running"
            ? outcome.message
            : t("renderer:integration.historyRestoreFailed"),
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
      actionInProgress.current = false;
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
    actionInProgress.current = true;
    summaryRevision.current += 1;
    historyPreviewRevision.current += 1;
    setCheckedHistory(null);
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
      } else {
        const desktopFailure =
          result.outcome !== null &&
          result.outcome !== "stopped-action-failed" &&
          result.outcome !== "started" &&
          result.outcome !== "restarted" &&
          (result.errorCode === "operation-failed" || result.outcome === "codex-cli-running")
            ? restartOutcomeMessage(result.outcome, t)
            : null;
        const failureMessage =
          desktopFailure !== null ? desktopFailure.message : modeActionError(result.errorCode, t);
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
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  const changeRoutingStrategy = async (strategy: RoutingStatusResponse["automaticStrategy"]) => {
    actionInProgress.current = true;
    summaryRevision.current += 1;
    setPending("routing-strategy");
    setError(null);
    setMessage(null);
    try {
      setRouting(await window.codexSwitcher.setAutomaticRoutingStrategy(strategy));
      setMessage(t("renderer:integration.routing.strategyChanged"));
    } catch {
      setError(t("renderer:integration.routing.strategyError"));
    } finally {
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  const changeRoutingPreferences = async (preferences: AutomaticRoutingPreferences) => {
    actionInProgress.current = true;
    summaryRevision.current += 1;
    setPending("routing-preferences");
    setError(null);
    setMessage(null);
    try {
      setRouting(await window.codexSwitcher.setAutomaticRoutingPreferences(preferences));
      setMessage(t("renderer:integration.routing.strategyChanged"));
    } catch {
      setError(t("renderer:integration.routing.strategyError"));
    } finally {
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  const recoverNativeIntegration = async () => {
    actionInProgress.current = true;
    summaryRevision.current += 1;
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
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  const importNativeAccount = async () => {
    actionInProgress.current = true;
    summaryRevision.current += 1;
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
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  const resolveNativeConflict = async (choice: "codex" | "saved") => {
    const conflict = mode?.credentialConflict;
    if (conflict === null || conflict === undefined) return;
    actionInProgress.current = true;
    summaryRevision.current += 1;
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
      actionInProgress.current = false;
      await refreshSummary();
      setPending(null);
    }
  };

  if (status !== null && mode?.errorCode === "native-profile-changed") {
    const canDetach = status.emergencyDetachAvailable === true;
    const canAdopt = mode.profileAdoptionAvailable === true;
    return (
      <section className="integration-panel">
        <div className="notice notice--warning integration-native-recovery" role="alert">
          <strong>
            {t(
              canAdopt
                ? "renderer:integration.mode.profileAdoptionTitle"
                : "renderer:integration.mode.profileBlockedTitle",
            )}
          </strong>
          <span>
            {t(
              canAdopt
                ? "renderer:integration.mode.profileAdoptionDescription"
                : canDetach
                  ? "renderer:integration.mode.profileDetachDescription"
                  : "renderer:integration.mode.profileBlockedDescription",
            )}
          </span>
          {canAdopt ? (
            <button
              aria-busy={pending === "adopt-native-profile"}
              className="button button--primary"
              disabled={pending !== null || status.operationInProgress === true}
              onClick={() =>
                void mutate(
                  "adopt-native-profile",
                  () => window.codexSwitcher.repairIntegration("adopt-native-profile"),
                  t("renderer:integration.mode.profileAdoptionSucceeded"),
                )
              }
              type="button"
            >
              {pending === "adopt-native-profile" ? <ActivityIndicator /> : null}
              {t("renderer:integration.mode.profileAdoptionAction")}
            </button>
          ) : canDetach ? (
            <button
              aria-busy={pending === "open-without-switcher"}
              className="button button--primary"
              disabled={pending !== null || status.operationInProgress === true}
              onClick={() =>
                void mutate(
                  "open-without-switcher",
                  () => window.codexSwitcher.repairIntegration("open-without-switcher"),
                  t("renderer:integration.mode.profileDetachSucceeded"),
                )
              }
              type="button"
            >
              {pending === "open-without-switcher" ? <ActivityIndicator /> : null}
              {t("renderer:integration.mode.profileDetachAction")}
            </button>
          ) : null}
          {canAdopt ? null : (
            <a href="#/diagnostics">{t("renderer:integration.recoveryDiagnostics")}</a>
          )}
        </div>
        <ModeTransitionErrorNotice
          failure={
            recoveryFailure?.supportCode.includes("native-profile-changed") ? null : recoveryFailure
          }
          message={
            recoveryFailure?.supportCode.includes("native-profile-changed")
              ? null
              : (recoveryFailure?.message ?? error)
          }
        />
        {message === null ? null : (
          <div className="notice notice--success" role="status">
            {message}
          </div>
        )}
      </section>
    );
  }

  if (status === null || mode === null) {
    return (
      <section className="integration-panel integration-panel--loading">
        {error === null ? (
          <LoadingState>{t("renderer:integration.loading")}</LoadingState>
        ) : (
          <ModeTransitionErrorNotice
            failure={null}
            message={error}
            onRefresh={() => void refreshAll()}
          />
        )}
      </section>
    );
  }

  const selectedMode = draftMode ?? mode.mode;
  const automaticModeChangePending =
    mode.mode === "native-manual" && selectedMode === "automatic-router";
  const processBlocked = status.stoppedActionPreflight === "codex-cli-running";
  const moveDirection =
    mode.mode === "native-manual" &&
    status.code === "not-connected" &&
    status.chatHistoryTarget === "openai"
      ? "reverse"
      : mode.mode === "automatic-router" &&
          status.code === "connected-and-healthy" &&
          status.chatHistoryTarget === "codex-switcher"
        ? "forward"
        : null;
  const historyPreview =
    moveDirection !== null &&
    checkedHistory?.direction === moveDirection &&
    (moveDirection === "reverse" || checkedHistory.threadId === requestedThread) &&
    history?.repairRequired === false
      ? history[moveDirection]
      : null;
  const returnNativeChats = () =>
    void mutate(
      "return-native-chats",
      () => window.codexSwitcher.disconnectIntegration(true),
      t("renderer:integration.restored"),
    );
  const historyRecovery = (
    <HistoryRecoveryCard
      history={history}
      historyLoading={historyLoading}
      historyError={historyError}
      pending={pending}
      onRetryHistory={() => void refreshHistory()}
      onAssessHistory={() => void refreshHistory(true)}
      onAdoptHistory={() => void adoptHistory()}
      onRestoreHistory={() => void restoreHistory()}
    />
  );
  const requiredBytes = historyPreview?.requiredFreeBytes;
  const historyHelp =
    history?.repairRequired === true ? null : (
      <details className="integration-history integration-history--help">
        <summary>
          {t(
            moveDirection === "forward"
              ? "renderer:integration.historyRoutingTitle"
              : "renderer:integration.historyTitle",
          )}
        </summary>
        <p>
          {t(
            moveDirection === "forward"
              ? "renderer:integration.historyRoutingHelp"
              : "renderer:integration.historyVisibility",
          )}
        </p>
        {moveDirection === null ? null : (
          <>
            {moveDirection === "forward" ? (
              <label className="integration-history__chat-link">
                {t("renderer:integration.historyChatLink")}
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={chatLink}
                  disabled={pending !== null || historyLoading}
                  onChange={(event) => {
                    historyPreviewRevision.current += 1;
                    setCheckedHistory(null);
                    setHistoryError(null);
                    setChatLink(event.target.value);
                  }}
                />
              </label>
            ) : null}
            {historyLoading ? (
              <LoadingState compact>{t("renderer:integration.historyLoading")}</LoadingState>
            ) : null}
            {historyError === null ? null : <p>{historyError}</p>}
            {historyPreview !== null && requiredBytes === 0 ? (
              <p>{t("renderer:integration.historyNoMatches")}</p>
            ) : null}
            {requiredBytes !== undefined &&
            requiredBytes > 0 &&
            !historyLoading &&
            historyError === null ? (
              <>
                <p>
                  {t("renderer:integration.historySpaceRequired", {
                    space: new Intl.NumberFormat(locale.formatLocale, {
                      style: "unit",
                      unit: "gigabyte",
                      maximumFractionDigits: 2,
                    }).format(Math.ceil(requiredBytes / 10_000_000) / 100),
                  })}
                </p>
                <p>{t("renderer:integration.mode.chatVisibilityPreservedHelp")}</p>
                {status.desktopState !== "not-running" ? (
                  <p className="integration-restart__warning">
                    {t("renderer:integration.restartWarning")}
                  </p>
                ) : null}
                <button
                  className="button"
                  type="button"
                  disabled={
                    pending !== null || processBlocked || status.operationInProgress === true
                  }
                  onClick={() =>
                    moveDirection === "reverse"
                      ? returnNativeChats()
                      : void restartCodex(true, checkedHistory?.threadId)
                  }
                >
                  {t(
                    moveDirection === "reverse"
                      ? "renderer:integration.restoreChats"
                      : checkedHistory?.threadId === undefined
                        ? "renderer:integration.migrateHistory"
                        : "renderer:integration.historyMoveChat",
                  )}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="button"
                disabled={
                  historyLoading ||
                  pending !== null ||
                  (moveDirection === "forward" &&
                    chatLink.trim() !== "" &&
                    requestedThread === undefined)
                }
                onClick={() =>
                  void refreshHistory(
                    true,
                    moveDirection,
                    moveDirection === "forward" ? requestedThread : undefined,
                  )
                }
              >
                {t(
                  moveDirection === "forward" && chatLink.trim() !== ""
                    ? "renderer:integration.historyCheckChat"
                    : "renderer:integration.checkHistory",
                )}
              </button>
            )}
          </>
        )}
      </details>
    );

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
          disabled={pending !== null || status.operationInProgress === true}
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
          disabled={pending !== null || status.operationInProgress === true}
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
      {status.operationInProgress === true && pending === null ? (
        <div className="notice integration-mode__state" role="status">
          <span>{t("renderer:integration.mode.switching")}</span>
          <button className="button" type="button" onClick={() => void refreshAll()}>
            {t("renderer:integration.refreshStatus")}
          </button>
        </div>
      ) : null}
      {status.desktopState === undefined ? null : (
        <div className="notice integration-mode__state" role="note">
          {t(
            status.desktopState === "not-running"
              ? "renderer:integration.desktopStopped"
              : status.desktopState === "running"
                ? "renderer:integration.desktopRunning"
                : "renderer:integration.desktopUnknown",
          )}
          {status.desktopState === "not-running" ? (
            <button
              className="button"
              type="button"
              disabled={
                pending !== null ||
                status.operationInProgress === true ||
                (processBlocked && mode.mode === "automatic-router")
              }
              onClick={() => void restartCodex(false)}
            >
              {t("renderer:integration.startCodex")}
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
  const nativeStatusNotice =
    mode.errorCode === "native-auth-drift" ||
    (mode.errorCode === "native-auth-missing" &&
      !(
        platform === "win32" &&
        status.code === "not-connected" &&
        selectedMode === "automatic-router"
      )) ? (
      <div className="notice notice--warning" role="alert">
        {t(
          mode.errorCode === "native-auth-drift"
            ? "renderer:integration.mode.nativeAuthDrift"
            : "renderer:integration.mode.nativeAuthMissing",
        )}
        <button
          className="button"
          type="button"
          disabled={pending !== null}
          onClick={() => void refreshAll()}
        >
          {t("renderer:integration.refreshStatus")}
        </button>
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
          message={recoveryFailure?.message ?? error}
          onRefresh={() => void refreshAll()}
          processBlocked={processBlocked}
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

          <div className="integration-mode-transition__actions">
            <button
              aria-busy={pending === "automatic-mode"}
              className="button button--primary"
              disabled={
                pending !== null ||
                status.operationInProgress === true ||
                processBlocked ||
                !mode.available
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
        {historyRecovery}
      </section>
    );
  }

  if (selectedMode === "native-manual") {
    const leavingAutomaticMode = mode.mode === "automatic-router";
    const unmanagedNativeAccount =
      mode.mode === "native-manual" && mode.observedAccount?.state === "unmanaged"
        ? mode.observedAccount
        : null;
    return (
      <section className="integration-panel">
        {modeChooser}
        {nativeRecoveryNotice}
        {nativeStatusNotice}
        <ModeTransitionErrorNotice
          failure={recoveryFailure}
          message={recoveryFailure?.message ?? error}
          onRefresh={() => void refreshAll()}
          processBlocked={processBlocked}
        />
        {platform === "win32" &&
        !mode.available &&
        mode.errorCode === "credential-store-unsupported" ? (
          <div className="notice notice--warning" role="alert">
            {t(
              mode.fileStoreSetupAvailable === true
                ? "renderer:integration.mode.windowsFileStoreConnectFirst"
                : "renderer:integration.mode.windowsFileCredentialStoreRequired",
            )}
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
          <a className="button native-account-overview" href="#/dashboard">
            {t("common:actions.openDashboard")}
          </a>
          <ul
            className="native-account-list"
            aria-label={t("renderer:integration.mode.chooseAccount")}
          >
            {accounts.map((account) => {
              const active = mode.mode === "native-manual" && mode.activeAccountId === account.id;
              return (
                <li
                  className={`native-account${active ? " native-account--active" : ""}`}
                  key={account.id}
                  data-account-id={account.id}
                >
                  <AccountSelectionSummary account={account} now={nativeNow} />
                  <button
                    aria-busy={pending === account.id}
                    className="button"
                    disabled={
                      active ||
                      pending !== null ||
                      status.operationInProgress === true ||
                      processBlocked ||
                      !mode.available ||
                      !isNativeAccountSelectable(account)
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
                      : active
                        ? t("renderer:integration.mode.inUse")
                        : t("renderer:integration.mode.useAndRestart")}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
        {historyRecovery}
        {historyHelp}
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
        {mode.mode === "automatic-router" && routing !== null ? (
          <AutomaticRoutingSettings
            accounts={accounts}
            busy={pending !== null}
            connected={status.code === "connected-and-healthy" && status.managed && status.bound}
            onStrategy={(strategy) => void changeRoutingStrategy(strategy)}
            onPreferences={(preferences) => void changeRoutingPreferences(preferences)}
            routing={routing}
            saving={pending === "routing-strategy" || pending === "routing-preferences"}
          />
        ) : null}
        <IntegrationPanel
          key={mode.fileStoreSetupAvailable === true ? "file-store-setup" : "standard-connect"}
          error={error}
          fileStoreSetupAvailable={mode.fileStoreSetupAvailable === true}
          recoveryFailure={recoveryFailure}
          history={history}
          historyError={historyError}
          historyLoading={historyLoading}
          message={message}
          onConnect={() =>
            void mutate(
              "connect",
              () =>
                mode.fileStoreSetupAvailable === true
                  ? window.codexSwitcher.connectIntegration(true, true)
                  : window.codexSwitcher.connectIntegration(true),
              t("renderer:integration.connected"),
            )
          }
          onDisconnect={() => {
            // Exiting auto uses the stopped-Codex account transition, not history restoration.
            setError(null);
            setMessage(null);
            setDraftMode("native-manual");
          }}
          onRepair={(strategy) =>
            void mutate(
              "repair",
              () => window.codexSwitcher.repairIntegration(strategy),
              t("renderer:integration.repaired"),
            )
          }
          onRetryHistory={() => void refreshHistory()}
          onAssessHistory={() => void refreshHistory(true)}
          onRefresh={() => void refreshAll()}
          onAdoptHistory={() => void adoptHistory()}
          onRestoreHistory={() => void restoreHistory()}
          onRestartCodex={() => void restartCodex(false)}
          pending={pending}
          status={status}
        />
        {historyHelp}
      </div>
    </>
  );
}
