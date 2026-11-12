import { useCallback, useEffect, useMemo, useState } from "react";

import type {
  StorageCleanupPreviewResponse,
  StorageInventoryResponse,
} from "@codex-switcher/shared-ipc";

import { ActivityIndicator, LoadingState } from "../../components/activity-indicator.js";
import { useAppLocalization } from "../../localization.js";
import { buildStorageWorkspaceTrees, type StorageThread } from "./storage-tree.js";

type CleanupPreset = "subagents" | "archived" | "subagents-and-archived";

function formatBytes(bytes: number, locale: string): string {
  if (bytes < 1024) return `${new Intl.NumberFormat(locale).format(bytes)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index]!;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: value >= 10 ? 1 : 2 }).format(value)} ${unit}`;
}

function agentPathLabel(agentPath: string | null, locale: string): string | null {
  const segment = agentPath?.split("/").filter(Boolean).at(-1)?.trim();
  if (segment === undefined || segment.length === 0) return null;
  const words = segment.replace(/[_-]+/gu, " ");
  return `${words.slice(0, 1).toLocaleUpperCase(locale)}${words.slice(1)}`;
}

function threadLabel(
  thread: StorageThread,
  locale: string,
  fallback: (subagentType: StorageThread["subagentType"]) => string,
  noTitle: string,
): string {
  return (
    thread.name?.trim() ||
    agentPathLabel(thread.agentPath, locale) ||
    thread.agentRole?.trim() ||
    thread.agentNickname?.trim() ||
    fallback(thread.subagentType) ||
    noTitle
  );
}

function isDeletable(thread: StorageThread): boolean {
  return !thread.protected && thread.kind !== "unknown";
}

export function StorageScreen() {
  const { locale, t } = useAppLocalization();
  const [inventory, setInventory] = useState<StorageInventoryResponse | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<StorageCleanupPreviewResponse | null>(null);
  const [backupMode, setBackupMode] = useState<"recovery-snapshot" | "none">("recovery-snapshot");
  const [backupDirectoryToken, setBackupDirectoryToken] = useState<string | null>(null);
  const [backupDirectoryPath, setBackupDirectoryPath] = useState<string | null>(null);
  const [withoutBackupConfirmed, setWithoutBackupConfirmed] = useState(false);
  const [backupsExpanded, setBackupsExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = pendingAction !== null;

  const acceptInventory = useCallback((response: StorageInventoryResponse) => {
    setInventory(response);
    setSelected((current) => {
      const allowed = new Set(response.threads.filter(isDeletable).map((thread) => thread.id));
      return new Set([...current].filter((id) => allowed.has(id)));
    });
    setPreview(null);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await window.codexSwitcher.getStorageInventory();
      acceptInventory(response);
    } catch {
      setError(t("renderer:storage.loadError"));
    } finally {
      setLoading(false);
    }
  }, [acceptInventory, t]);

  useEffect(() => {
    let active = true;
    void window.codexSwitcher
      .getStorageInventory()
      .then((response) => {
        if (active) acceptInventory(response);
      })
      .catch(() => {
        if (active) setError(t("renderer:storage.loadError"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [acceptInventory, t]);

  const workspaces = useMemo(
    () => buildStorageWorkspaceTrees(inventory?.threads ?? [], locale.formatLocale),
    [inventory, locale.formatLocale],
  );

  const selectPreset = (preset: CleanupPreset) => {
    if (inventory === null) return;
    setSelected(
      new Set(
        inventory.threads
          .filter(
            (thread) =>
              isDeletable(thread) &&
              ((preset === "subagents" && thread.kind === "subagent") ||
                (preset === "archived" && thread.archived) ||
                (preset === "subagents-and-archived" &&
                  (thread.kind === "subagent" || thread.archived))),
          )
          .map((thread) => thread.id),
      ),
    );
    setPreview(null);
    setNotice(null);
  };

  const toggleThread = (thread: StorageThread) => {
    if (!isDeletable(thread) || busy) return;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(thread.id)) next.delete(thread.id);
      else next.add(thread.id);
      return next;
    });
    setPreview(null);
  };

  const review = async () => {
    if (selected.size === 0) return;
    setPendingAction("review");
    setError(null);
    setNotice(null);
    try {
      setPreview(
        await window.codexSwitcher.previewStorageCleanup({
          threadIds: [...selected],
          backupMode,
          ...(backupDirectoryToken === null ? {} : { backupDirectoryToken }),
        }),
      );
    } catch {
      setError(t("renderer:storage.previewError"));
    } finally {
      setPendingAction(null);
    }
  };

  const chooseBackupDirectory = async () => {
    setPendingAction("choose-directory");
    setError(null);
    try {
      const response = await window.codexSwitcher.selectStorageBackupDirectory();
      if (response.selectionToken !== null) {
        setBackupDirectoryToken(response.selectionToken);
        setBackupDirectoryPath(response.displayPath);
        setPreview(null);
      }
    } catch {
      setError(t("renderer:storage.directoryError"));
    } finally {
      setPendingAction(null);
    }
  };

  const execute = async () => {
    if (preview === null || preview.itemCount === 0) return;
    setPendingAction("execute");
    setError(null);
    setNotice(null);
    try {
      const response = await window.codexSwitcher.executeStorageCleanup({
        threadIds: [...selected],
        backupMode,
        ...(backupDirectoryToken === null ? {} : { backupDirectoryToken }),
        ...(backupMode === "none" && withoutBackupConfirmed
          ? { confirmedWithoutBackup: true as const }
          : {}),
      });
      if (response.result === null) {
        setError(t("renderer:storage.operationError"));
        return;
      }
      if (response.result.failedThreadIds.length > 0) {
        const partial = t("renderer:storage.partialSuccess", {
          count: response.result.deletedCount,
        });
        setNotice(
          response.result.backupId === null
            ? partial
            : `${partial} ${t("renderer:storage.partialSnapshotKept")}`,
        );
      } else {
        setNotice(
          t("renderer:storage.success", {
            count: response.result.deletedCount,
            size: formatBytes(response.result.deletedBytes, locale.formatLocale),
          }),
        );
      }
      setSelected(new Set());
      setPreview(null);
      setBackupDirectoryToken(null);
      setBackupDirectoryPath(null);
      await refresh();
      if (response.outcome === "launch-failed" || response.outcome === "launch-timeout") {
        setError(t("renderer:storage.reopenUnconfirmed"));
      }
    } catch {
      setError(t("renderer:storage.operationError"));
    } finally {
      setPendingAction(null);
    }
  };

  const restoreBackup = async (backupId: string) => {
    if (!window.confirm(t("renderer:storage.restoreConfirm"))) return;
    setPendingAction(`restore:${backupId}`);
    setError(null);
    try {
      const response = await window.codexSwitcher.restoreStorageBackup(backupId);
      if (response.result === null) {
        setError(t("renderer:storage.restoreError"));
        return;
      }
      setNotice(
        t("renderer:storage.restoreSuccess", {
          count: response.result.restoredCount,
        }),
      );
      await refresh();
      if (response.outcome === "launch-failed" || response.outcome === "launch-timeout") {
        setError(t("renderer:storage.reopenUnconfirmed"));
      }
    } catch {
      setError(t("renderer:storage.restoreError"));
    } finally {
      setPendingAction(null);
    }
  };

  const deleteBackup = async (backupId: string) => {
    if (!window.confirm(t("renderer:storage.deleteBackupConfirm"))) return;
    setPendingAction(`delete:${backupId}`);
    setError(null);
    try {
      await window.codexSwitcher.deleteStorageBackup(backupId);
      setNotice(t("renderer:storage.backupDeleted"));
      await refresh();
    } catch {
      setError(t("renderer:storage.deleteBackupError"));
    } finally {
      setPendingAction(null);
    }
  };

  const deleteAllBackups = async () => {
    if (!window.confirm(t("renderer:storage.deleteAllBackupsConfirm"))) return;
    setPendingAction("delete-all");
    setError(null);
    setNotice(null);
    try {
      const response = await window.codexSwitcher.deleteAllStorageBackups();
      if (response.failedBackupIds.length > 0) {
        setNotice(
          t("renderer:storage.backupsPartiallyDeleted", {
            deleted: response.deletedCount,
            failed: response.failedBackupIds.length,
          }),
        );
      } else {
        setNotice(
          t("renderer:storage.backupsDeleted", {
            count: response.deletedCount,
          }),
        );
      }
      await refresh();
    } catch {
      setError(t("renderer:storage.deleteAllBackupsError"));
    } finally {
      setPendingAction(null);
    }
  };

  if (loading && inventory === null) {
    return (
      <section className="storage-panel storage-panel--loading">
        <LoadingState>{t("renderer:storage.loading")}</LoadingState>
      </section>
    );
  }

  return (
    <div className="storage-panel">
      {error === null ? null : (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}
      {notice === null ? null : (
        <div className="notice notice--success" role="status">
          {notice}
        </div>
      )}

      {inventory === null ? (
        <button
          aria-busy={loading}
          className="button"
          disabled={loading}
          onClick={() => void refresh()}
          type="button"
        >
          {loading ? <ActivityIndicator /> : null}
          {t("renderer:storage.refresh")}
        </button>
      ) : (
        <>
          <section className="storage-summary" aria-label={t("renderer:storage.summaryLabel")}>
            {[
              {
                key: "history",
                label: t("renderer:storage.summary.history"),
                value: inventory.historyBytes,
              },
              {
                key: "roots",
                label: t("renderer:storage.summary.roots"),
                value: inventory.activeRoots.bytes,
              },
              {
                key: "subagents",
                label: t("renderer:storage.summary.subagents"),
                value: inventory.subagents.bytes,
              },
              {
                key: "archived",
                label: t("renderer:storage.summary.archived"),
                value: inventory.archived.bytes,
              },
              {
                key: "backups",
                label: t("renderer:storage.summary.backups"),
                value: inventory.backupBytes,
              },
              {
                key: "reclaimable",
                label: t("renderer:storage.summary.reclaimable"),
                value: inventory.reclaimableBytes,
              },
            ].map(({ key, label, value }) => (
              <article className="storage-summary__card" key={key}>
                <span>{label}</span>
                <strong>{formatBytes(value, locale.formatLocale)}</strong>
              </article>
            ))}
          </section>

          <section className="storage-cleanup">
            <div className="storage-section-heading">
              <div>
                <p className="section-kicker">{t("renderer:storage.cleanupKicker")}</p>
                <h2>{t("renderer:storage.cleanupTitle")}</h2>
                <p>{t("renderer:storage.cleanupDescription")}</p>
              </div>
              <button
                aria-busy={loading}
                className="button"
                disabled={busy || loading}
                onClick={() => void refresh()}
                type="button"
              >
                {loading ? <ActivityIndicator /> : null}
                {t("renderer:storage.refresh")}
              </button>
            </div>

            <div className="storage-presets">
              <button
                className="button"
                disabled={busy || inventory.subagents.count === 0}
                onClick={() => selectPreset("subagents")}
                type="button"
              >
                {t("renderer:storage.presetSubagents")}
              </button>
              <button
                className="button"
                disabled={busy || inventory.archived.count === 0}
                onClick={() => selectPreset("archived")}
                type="button"
              >
                {t("renderer:storage.presetArchived")}
              </button>
              <button
                className="button"
                disabled={
                  busy || (inventory.subagents.count === 0 && inventory.archived.count === 0)
                }
                onClick={() => selectPreset("subagents-and-archived")}
                type="button"
              >
                {t("renderer:storage.presetBoth")}
              </button>
              <span>
                {t("renderer:storage.selected", {
                  count: selected.size,
                })}
              </span>
            </div>

            <div className="storage-backup-policy">
              <label>
                <input
                  checked={backupMode === "recovery-snapshot"}
                  disabled={busy}
                  name="storage-backup-mode"
                  onChange={() => {
                    setBackupMode("recovery-snapshot");
                    setPreview(null);
                  }}
                  type="radio"
                />
                <span>
                  <strong>{t("renderer:storage.snapshotTitle")}</strong>
                  <small>{t("renderer:storage.snapshotDescription")}</small>
                </span>
              </label>
              <div className="storage-backup-location">
                <code>{backupDirectoryPath ?? inventory.defaultBackupLocationPath}</code>
                <button
                  aria-busy={pendingAction === "choose-directory"}
                  className="button"
                  disabled={busy || backupMode !== "recovery-snapshot"}
                  onClick={() => void chooseBackupDirectory()}
                  type="button"
                >
                  {pendingAction === "choose-directory" ? <ActivityIndicator /> : null}
                  {t("renderer:storage.chooseLocation")}
                </button>
              </div>
              <label className="storage-danger-option">
                <input
                  checked={backupMode === "none"}
                  disabled={busy}
                  name="storage-backup-mode"
                  onChange={() => {
                    setBackupMode("none");
                    setWithoutBackupConfirmed(false);
                    setPreview(null);
                  }}
                  type="radio"
                />
                <span>
                  <strong>{t("renderer:storage.noBackupTitle")}</strong>
                  <small>{t("renderer:storage.noBackupDescription")}</small>
                </span>
              </label>
              {backupMode === "none" ? (
                <label className="storage-explicit-confirmation">
                  <input
                    checked={withoutBackupConfirmed}
                    disabled={busy}
                    onChange={(event) => setWithoutBackupConfirmed(event.currentTarget.checked)}
                    type="checkbox"
                  />
                  <span>{t("renderer:storage.noBackupConfirmation")}</span>
                </label>
              ) : null}
            </div>

            <div className="storage-review-actions">
              <button
                aria-busy={pendingAction === "review"}
                className="button button--primary"
                disabled={
                  busy || selected.size === 0 || (backupMode === "none" && !withoutBackupConfirmed)
                }
                onClick={() => void review()}
                type="button"
              >
                {pendingAction === "review" ? <ActivityIndicator /> : null}
                {t("renderer:storage.review")}
              </button>
            </div>

            {preview === null ? null : (
              <div className="storage-preview">
                <div>
                  <strong>{t("renderer:storage.previewTitle")}</strong>
                  <span>
                    {t("renderer:storage.previewDelete", {
                      count: preview.itemCount,
                      size: formatBytes(preview.bytes, locale.formatLocale),
                    })}
                  </span>
                  <span>
                    {t("renderer:storage.previewBackup", {
                      size: formatBytes(preview.backupBytes, locale.formatLocale),
                    })}
                  </span>
                  <span>
                    {t("renderer:storage.previewImmediate", {
                      size: formatBytes(preview.immediateReclaimBytes, locale.formatLocale),
                    })}
                  </span>
                </div>
                <button
                  aria-busy={pendingAction === "execute"}
                  className="button button--danger"
                  disabled={busy}
                  onClick={() => void execute()}
                  type="button"
                >
                  {pendingAction === "execute" ? <ActivityIndicator /> : null}
                  {pendingAction === "execute"
                    ? t("renderer:storage.cleaning")
                    : t("renderer:storage.execute")}
                </button>
              </div>
            )}
          </section>

          <section className="storage-backups">
            <div className="storage-section-heading">
              <div>
                <p className="section-kicker">{t("renderer:storage.backupsKicker")}</p>
                <h2>{t("renderer:storage.backupsTitle")}</h2>
                <p>{t("renderer:storage.backupsDescription")}</p>
              </div>
            </div>
            <div className="storage-backups-accordion">
              <div className="storage-backups-accordion__header">
                <button
                  aria-controls="storage-backup-list"
                  aria-expanded={backupsExpanded}
                  className="storage-backups-accordion__trigger"
                  onClick={() => setBackupsExpanded((expanded) => !expanded)}
                  type="button"
                >
                  <span>
                    <strong>{t("renderer:storage.allBackups")}</strong>
                    <small>
                      {t("renderer:storage.backupCountAndSize", {
                        count: inventory.backups.length,
                        size: formatBytes(inventory.backupBytes, locale.formatLocale),
                      })}
                    </small>
                  </span>
                  <span className="storage-backups-accordion__chevron" aria-hidden="true" />
                </button>
                <button
                  aria-busy={pendingAction === "delete-all"}
                  className="button button--danger"
                  disabled={busy || !inventory.backups.some((backup) => backup.deletable)}
                  onClick={() => void deleteAllBackups()}
                  type="button"
                >
                  {pendingAction === "delete-all" ? <ActivityIndicator /> : null}
                  {t("renderer:storage.deleteAllBackups")}
                </button>
              </div>
              <div hidden={!backupsExpanded} id="storage-backup-list">
                {inventory.backups.length === 0 ? (
                  <p className="storage-empty">{t("renderer:storage.noBackups")}</p>
                ) : (
                  <ul className="storage-backup-list">
                    {inventory.backups.map((backup) => (
                      <li key={backup.id}>
                        <div>
                          <strong>{t(`renderer:storage.backupKind.${backup.kind}`)}</strong>
                          <small>{formatBytes(backup.bytes, locale.formatLocale)}</small>
                          <code>{backup.locationPath}</code>
                        </div>
                        <div className="storage-backup-actions">
                          {backup.restorable ? (
                            <button
                              aria-busy={pendingAction === `restore:${backup.id}`}
                              className="button"
                              disabled={busy}
                              onClick={() => void restoreBackup(backup.id)}
                              type="button"
                            >
                              {pendingAction === `restore:${backup.id}` ? (
                                <ActivityIndicator />
                              ) : null}
                              {t("renderer:storage.restore")}
                            </button>
                          ) : null}
                          {backup.deletable ? (
                            <button
                              aria-busy={pendingAction === `delete:${backup.id}`}
                              className="button button--danger"
                              disabled={busy}
                              onClick={() => void deleteBackup(backup.id)}
                              type="button"
                            >
                              {pendingAction === `delete:${backup.id}` ? (
                                <ActivityIndicator />
                              ) : null}
                              {t("renderer:storage.deleteBackup")}
                            </button>
                          ) : (
                            <span>
                              {backup.deleteBlockedReason === "active-operation"
                                ? t("renderer:storage.backupDeleteUnavailable")
                                : t("renderer:storage.managedElsewhere")}
                              {backup.deleteBlockedReason === "active-operation" ? (
                                <a className="button" href="#/integration">
                                  {t("common:actions.openIntegration")}
                                </a>
                              ) : null}
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>

          <section className="storage-history">
            <div className="storage-section-heading">
              <div>
                <p className="section-kicker">{t("renderer:storage.historyKicker")}</p>
                <h2>{t("renderer:storage.historyTitle")}</h2>
                <p>{t("renderer:storage.historyDescription")}</p>
              </div>
            </div>
            <div className="storage-workspaces">
              {workspaces.map((workspace) => (
                <details key={workspace.name} open>
                  <summary>
                    <strong>{workspace.name}</strong>
                    <span>
                      {t("renderer:storage.chatCount", {
                        count: workspace.rows.length,
                      })}
                    </span>
                  </summary>
                  <ul>
                    {workspace.rows.map(({ thread, depth }) => (
                      <li
                        className={`storage-thread-row storage-thread-row--depth-${String(depth)}`}
                        key={thread.id}
                      >
                        <label>
                          <input
                            checked={selected.has(thread.id)}
                            disabled={busy || !isDeletable(thread)}
                            onChange={() => toggleThread(thread)}
                            type="checkbox"
                          />
                          <span className="storage-thread-main">
                            <strong>
                              {threadLabel(
                                thread,
                                locale.formatLocale,
                                (subagentType) =>
                                  subagentType === null
                                    ? ""
                                    : t(`renderer:storage.subagentKind.${subagentType}`),
                                t("renderer:storage.untitled"),
                              )}
                            </strong>
                            <small>
                              {formatBytes(thread.sizeBytes, locale.formatLocale)}
                              {thread.descendantCount > 0
                                ? ` · ${t("renderer:storage.descendants", {
                                    count: thread.descendantCount,
                                    size: formatBytes(thread.descendantBytes, locale.formatLocale),
                                  })}`
                                : ""}
                            </small>
                          </span>
                          <span className="storage-thread-badges">
                            {thread.protected ? (
                              <span className="storage-tooltip">
                                <em
                                  aria-describedby={`storage-protected-${thread.id}`}
                                  tabIndex={0}
                                >
                                  {t("renderer:storage.protected")}
                                </em>
                                <span id={`storage-protected-${thread.id}`} role="tooltip">
                                  {t("renderer:storage.protectedHint")}
                                </span>
                              </span>
                            ) : null}
                            {thread.kind === "subagent" ? (
                              <em>{t("renderer:storage.subagent")}</em>
                            ) : null}
                            {thread.archived ? (
                              <em>{t("renderer:storage.archivedBadge")}</em>
                            ) : null}
                            {thread.kind === "unknown" ? (
                              <em>{t("renderer:storage.unknown")}</em>
                            ) : null}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
