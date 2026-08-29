import { useCallback, useEffect, useState } from "react";

import type { CodexVersionsResponse } from "@codex-switcher/shared-ipc";

import { ActivityIndicator, LoadingState } from "../../components/activity-indicator.js";
import { useAppLocalization } from "../../localization.js";

function formatBytes(bytes: number | null, locale: string, fallback: string): string {
  if (bytes === null) return fallback;
  const mebibytes = bytes / (1024 * 1024);
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(mebibytes)} MiB`;
}

export function CodexVersionsScreen() {
  const { locale, t } = useAppLocalization();
  const [snapshot, setSnapshot] = useState<CodexVersionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [openingVersion, setOpeningVersion] = useState<string | null>(null);
  const [failure, setFailure] = useState<"load" | "download" | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setFailure(null);
    try {
      setSnapshot(await window.codexSwitcher.listCodexVersions(true));
    } catch {
      setFailure("load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void window.codexSwitcher
      .listCodexVersions(true)
      .then((response) => {
        if (active) setSnapshot(response);
      })
      .catch(() => {
        if (active) setFailure("load");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const openDownload = async (version: string) => {
    setOpeningVersion(version);
    setFailure(null);
    try {
      await window.codexSwitcher.openCodexVersionDownload(version);
    } catch {
      setFailure("download");
    } finally {
      setOpeningVersion(null);
    }
  };

  if (snapshot === null && loading) {
    return (
      <section className="codex-versions-panel codex-versions-panel--loading">
        <LoadingState>{t("renderer:codexVersions.loading")}</LoadingState>
      </section>
    );
  }

  return (
    <section className="codex-versions-panel" aria-labelledby="codex-versions-title">
      <header className="codex-versions-intro">
        <div>
          <p className="section-kicker">{t("renderer:codexVersions.kicker")}</p>
          <h2 id="codex-versions-title">{t("renderer:codexVersions.title")}</h2>
          <p>{t("renderer:codexVersions.description")}</p>
        </div>
        <button
          aria-busy={loading}
          className="button"
          disabled={loading || openingVersion !== null}
          onClick={() => void refresh()}
          type="button"
        >
          {loading ? <ActivityIndicator /> : null}
          {t("renderer:codexVersions.refresh")}
        </button>
      </header>

      {failure === "load" ? (
        <div className="notice notice--error" role="alert">
          <span>{t("renderer:codexVersions.loadError")}</span>
          <button className="button" onClick={() => void refresh()} type="button">
            {t("renderer:codexVersions.retry")}
          </button>
        </div>
      ) : null}
      {failure === "download" ? (
        <div className="notice notice--error" role="alert">
          {t("renderer:codexVersions.downloadError")}
        </div>
      ) : null}

      {snapshot === null ? null : (
        <>
          <div className="codex-versions-summary">
            <article>
              <span>{t("renderer:codexVersions.installed")}</span>
              <strong>
                {snapshot.installedVersion ?? t("renderer:codexVersions.notDetected")}
              </strong>
            </article>
            <article>
              <span>{t("renderer:codexVersions.latest")}</span>
              <strong>{snapshot.latestVersion ?? t("renderer:codexVersions.notDetected")}</strong>
            </article>
            <article>
              <span>{t("renderer:codexVersions.checkedAt")}</span>
              <strong>
                {new Intl.DateTimeFormat(locale.formatLocale, {
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(new Date(snapshot.checkedAt))}
              </strong>
            </article>
          </div>

          {snapshot.fromCache ? (
            <div className="notice notice--warning" role="status">
              {t("renderer:codexVersions.cachedNotice")}
            </div>
          ) : null}

          <section className="codex-versions-list" aria-labelledby="codex-versions-list-title">
            <div className="codex-versions-list__heading">
              <div>
                <h3 id="codex-versions-list-title">{t("renderer:codexVersions.releasesTitle")}</h3>
                <p>
                  {snapshot.platform === "darwin"
                    ? t("renderer:codexVersions.historyDescription")
                    : snapshot.platform === "win32"
                      ? t("renderer:codexVersions.currentOnlyDescription")
                      : t("renderer:codexVersions.unsupportedDescription")}
                </p>
              </div>
            </div>

            <ul className="codex-version-rows">
              {snapshot.releases.map((release) => (
                <li key={release.version}>
                  <div className="codex-version-row__identity">
                    <strong>{release.version}</strong>
                    {release.latest ? (
                      <span className="codex-version-row__latest">
                        {t("renderer:codexVersions.latestBadge")}
                      </span>
                    ) : null}
                  </div>
                  <span>
                    {release.publishedAt === null
                      ? t("renderer:codexVersions.unknownDate")
                      : t("renderer:codexVersions.publishedAt", {
                          date: new Intl.DateTimeFormat(locale.formatLocale, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }).format(new Date(release.publishedAt)),
                        })}
                  </span>
                  <span>
                    {t("renderer:codexVersions.size", {
                      size: formatBytes(
                        release.sizeBytes,
                        locale.formatLocale,
                        t("renderer:codexVersions.unknownSize"),
                      ),
                    })}
                  </span>
                  <button
                    aria-busy={openingVersion === release.version}
                    className="button button--primary"
                    disabled={!release.downloadAvailable || openingVersion !== null}
                    onClick={() => void openDownload(release.version)}
                    type="button"
                  >
                    {openingVersion === release.version ? <ActivityIndicator /> : null}
                    {openingVersion === release.version
                      ? t("renderer:codexVersions.opening")
                      : t("renderer:codexVersions.download")}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </section>
  );
}
