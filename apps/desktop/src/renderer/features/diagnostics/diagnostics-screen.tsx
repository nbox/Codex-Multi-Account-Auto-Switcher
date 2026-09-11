import { useEffect, useState } from "react";

import type {
  AppStatusResponse,
  IntegrationStatusResponse,
  DiagnosticPreviewResponse,
  SearchLogsResponse,
  SystemPreferencesResponse,
} from "@codex-switcher/shared-ipc";
import type { TranslationKey } from "@codex-switcher/localization";
import { ActivityIndicator, LoadingState } from "../../components/activity-indicator.js";
import { useAppLocalization } from "../../localization.js";

function statusText(
  status: AppStatusResponse | null,
  translate: (key: TranslationKey) => string,
): string {
  if (status === null) return translate("common:status.notChecked");
  return status.router.state === "running"
    ? translate("common:status.healthy")
    : translate("common:status.unavailable");
}

function integrationText(
  status: IntegrationStatusResponse | null,
  translate: (key: TranslationKey) => string,
): string {
  if (status === null) return translate("common:status.notChecked");
  if (status.code === "connected-and-healthy") return translate("common:status.healthy");
  if (status.code === "not-connected") return translate("common:status.notConnected");
  return translate("common:status.needsAttention");
}

export interface DiagnosticsPanelProps {
  readonly appStatus: AppStatusResponse | null;
  readonly integrationStatus: IntegrationStatusResponse | null;
  readonly compatibility?: SystemPreferencesResponse["compatibility"] | null;
  readonly error: string | null;
  readonly loading?: boolean;
  readonly logs?: SearchLogsResponse["entries"];
  readonly logQuery?: string;
  readonly onLogQueryChange?: (query: string) => void;
  readonly preview?: DiagnosticPreviewResponse | null;
  readonly previewPending?: boolean;
  readonly exportPending?: boolean;
  readonly onPreview?: () => void;
  readonly onExport?: () => void;
  readonly exportResult?: "saved" | "cancelled" | null;
}

export function DiagnosticsPanel({
  appStatus,
  integrationStatus,
  compatibility = null,
  error,
  loading = false,
  logs = [],
  logQuery = "",
  onLogQueryChange,
  preview = null,
  previewPending = false,
  exportPending = false,
  onPreview,
  onExport,
  exportResult = null,
}: DiagnosticsPanelProps) {
  const { locale, t } = useAppLocalization();
  if (loading) {
    return (
      <section className="diagnostics-panel">
        <LoadingState>{t("renderer:diagnostics.loading")}</LoadingState>
      </section>
    );
  }
  return (
    <section className="diagnostics-panel" aria-labelledby="diagnostics-title">
      <div className="diagnostics-intro">
        <div>
          <p className="section-kicker">{t("renderer:diagnostics.support")}</p>
          <h2 id="diagnostics-title">{t("renderer:diagnostics.title")}</h2>
          <p>{t("renderer:diagnostics.description")}</p>
        </div>
        <span className="privacy-badge">{t("renderer:diagnostics.redacted")}</span>
      </div>

      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      <div className="diagnostics-grid">
        <article className="diagnostic-card">
          <span>{t("renderer:diagnostics.localRouter")}</span>
          <strong
            className={`status-value status-value--${appStatus?.router.state === "running" ? "ready" : "warning"}`}
          >
            {statusText(appStatus, t)}
          </strong>
          <small>
            {appStatus?.router.port === null
              ? t("renderer:diagnostics.noListener")
              : t("renderer:diagnostics.loopbackAddress", {
                  host: appStatus?.router.host ?? "127.0.0.1",
                  port: appStatus?.router.port ?? "—",
                })}
          </small>
        </article>
        <article className="diagnostic-card">
          <span>{t("renderer:diagnostics.integration")}</span>
          <strong
            className={`status-value status-value--${integrationStatus?.code === "connected-and-healthy" ? "ready" : "idle"}`}
          >
            {integrationText(integrationStatus, t)}
          </strong>
          <small>
            {integrationStatus?.managed
              ? t("renderer:diagnostics.managed")
              : t("renderer:diagnostics.unmanaged")}
          </small>
        </article>
        <article className="diagnostic-card">
          <span>{t("renderer:diagnostics.protocolMode")}</span>
          <strong
            className={`status-value status-value--${compatibility?.activeMode === "compatibility" ? "warning" : "ready"}`}
          >
            {compatibility === null
              ? t("common:status.notChecked")
              : compatibility.activeMode === "compatibility"
                ? t("common:status.compatibility")
                : t("common:status.standard")}
          </strong>
          <small>
            {compatibility === null
              ? t("renderer:diagnostics.featuresUnavailable")
              : compatibility.restartRequired
                ? t("renderer:diagnostics.restartMode", {
                    mode: t(`common:status.${compatibility.selectedMode}`),
                  })
                : compatibility.activeFeatures.webSocketResponses
                  ? t("renderer:diagnostics.fullProtocol")
                  : t("renderer:diagnostics.httpOnly")}
          </small>
        </article>
        <article className="diagnostic-card">
          <span>{t("renderer:diagnostics.dataBoundary")}</span>
          <strong className="status-value status-value--ready">
            {t("common:status.localOnly")}
          </strong>
          <small>{t("renderer:diagnostics.dataDescription")}</small>
        </article>
      </div>

      <section className="diagnostics-actions" aria-labelledby="diagnostics-actions-title">
        <p className="section-kicker">{t("renderer:diagnostics.nextAction")}</p>
        <h2 id="diagnostics-actions-title">{t("renderer:diagnostics.resolveTitle")}</h2>
        <p>{t("renderer:diagnostics.resolveDescription")}</p>
        <div className="integration-action-row">
          <a className="button button--primary" href="#/integration">
            {t("common:actions.openIntegration")}
          </a>
          <a className="button" href="#/dashboard">
            {t("common:actions.openDashboard")}
          </a>
          <button
            aria-busy={previewPending}
            className="button"
            disabled={onPreview === undefined || previewPending}
            onClick={onPreview}
            type="button"
          >
            {previewPending ? <ActivityIndicator /> : null}
            {previewPending
              ? t("renderer:diagnostics.preparing")
              : t("renderer:diagnostics.preview")}
          </button>
          <button
            aria-busy={exportPending}
            className="button"
            disabled={onExport === undefined || exportPending}
            onClick={onExport}
            type="button"
          >
            {exportPending ? <ActivityIndicator /> : null}
            {exportPending ? t("renderer:diagnostics.saving") : t("renderer:diagnostics.save")}
          </button>
        </div>
        {exportResult === "saved" ? (
          <div className="notice" role="status">
            {t("renderer:diagnostics.saved")}
          </div>
        ) : null}
      </section>

      {preview === null ? null : (
        <details className="diagnostic-preview" open>
          <summary>
            {t("renderer:diagnostics.previewSummary", { bytes: preview.byteLength })}
          </summary>
          <pre>{preview.json}</pre>
        </details>
      )}

      <section className="diagnostic-logs" aria-labelledby="diagnostic-logs-title">
        <div className="diagnostic-logs__header">
          <div>
            <p className="section-kicker">{t("renderer:diagnostics.events")}</p>
            <h2 id="diagnostic-logs-title">{t("renderer:diagnostics.logsTitle")}</h2>
          </div>
          <label className="diagnostic-log-search">
            <span>{t("renderer:diagnostics.search")}</span>
            <input
              disabled={onLogQueryChange === undefined}
              maxLength={256}
              onChange={(event) => onLogQueryChange?.(event.target.value)}
              placeholder={t("renderer:diagnostics.searchPlaceholder")}
              type="search"
              value={logQuery}
            />
          </label>
        </div>
        {logs.length === 0 ? (
          <div className="usage-empty">{t("renderer:diagnostics.noEvents")}</div>
        ) : (
          <ol className="diagnostic-log-list">
            {logs.map((entry) => (
              <li key={`${entry.timestamp}-${entry.eventCode}`}>
                <div>
                  <span className={`diagnostic-log-level diagnostic-log-level--${entry.level}`}>
                    {entry.level}
                  </span>
                  <strong>{entry.eventCode}</strong>
                  {entry.repeatCount === undefined ? null : <span>×{entry.repeatCount}</span>}
                  <time dateTime={entry.timestamp}>
                    {new Intl.DateTimeFormat(locale.formatLocale, {
                      dateStyle: "short",
                      timeStyle: "medium",
                    }).format(new Date(entry.timestamp))}
                  </time>
                </div>
                <p>{entry.message}</p>
                {entry.details === undefined ? null : (
                  <details className="diagnostic-log-details">
                    <summary>{t("renderer:diagnostics.logDetails")}</summary>
                    <pre>{JSON.stringify(entry.details, null, 2)}</pre>
                  </details>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}

export function DiagnosticsScreen() {
  const { t } = useAppLocalization();
  const [appStatus, setAppStatus] = useState<AppStatusResponse | null>(null);
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatusResponse | null>(
    null,
  );
  const [compatibility, setCompatibility] = useState<
    SystemPreferencesResponse["compatibility"] | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<SearchLogsResponse["entries"]>([]);
  const [logQuery, setLogQuery] = useState("");
  const [preview, setPreview] = useState<DiagnosticPreviewResponse | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [exportPending, setExportPending] = useState(false);
  const [exportResult, setExportResult] = useState<"saved" | "cancelled" | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      window.codexSwitcher.getAppStatus(),
      window.codexSwitcher.getIntegrationStatus(),
      window.codexSwitcher.getSystemPreferences(),
    ])
      .then(([nextAppStatus, nextIntegrationStatus, preferences]) => {
        if (!active) return;
        setAppStatus(nextAppStatus);
        setIntegrationStatus(nextIntegrationStatus);
        setCompatibility(preferences.compatibility);
      })
      .catch(() => {
        if (active) setError(t("renderer:diagnostics.loadError"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void window.codexSwitcher
        .searchLogs(logQuery)
        .then((response) => {
          if (active) setLogs(response.entries);
        })
        .catch(() => {
          if (active) setError(t("renderer:diagnostics.logsError"));
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [logQuery, t]);

  const loadPreview = () => {
    setPreviewPending(true);
    void window.codexSwitcher
      .getDiagnosticPreview()
      .then(setPreview)
      .catch(() => setError(t("renderer:diagnostics.previewError")))
      .finally(() => setPreviewPending(false));
  };

  const saveBundle = () => {
    setExportPending(true);
    setExportResult(null);
    void window.codexSwitcher
      .exportDiagnosticBundle()
      .then((response) => setExportResult(response.result))
      .catch(() => setError(t("renderer:diagnostics.saveError")))
      .finally(() => setExportPending(false));
  };

  return (
    <DiagnosticsPanel
      appStatus={appStatus}
      compatibility={compatibility}
      error={error}
      exportPending={exportPending}
      exportResult={exportResult}
      integrationStatus={integrationStatus}
      loading={loading}
      logQuery={logQuery}
      logs={logs}
      onExport={saveBundle}
      onLogQueryChange={setLogQuery}
      onPreview={loadPreview}
      preview={preview}
      previewPending={previewPending}
    />
  );
}
