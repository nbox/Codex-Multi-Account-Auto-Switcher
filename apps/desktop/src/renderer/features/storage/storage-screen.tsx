import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  StorageCleanupPreviewResponse,
  StorageCleanupProgressResponse,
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
  const [backupMode, setBackupMode] = useState<"recovery-snapshot" | "none">("none");
  const [backupDirectoryToken, setBackupDirectoryToken] = useState<string | null>(null);
  const [backupDirectoryPath, setBackupDirectoryPath] = useState<string | null>(null);
  const [cleanCache, setCleanCache] = useState(true);
  const selectionInitialized = useRef(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const cleanupButtonRef = useRef<HTMLButtonElement | null>(null);
  const [backupsExpanded, setBackupsExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<StorageCleanupProgressResponse["progress"]>(null);
  const busy = pendingAction !== null;
  const activePlan = pendingAction === "execute" ? preview?.planId : undefined;
  useEffect(() => {
    if (activePlan === undefined) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const { progress: next } = await window.codexSwitcher.getStorageCleanupProgress(activePlan);
        if (!stopped && next !== null) setProgress(next);
      } catch {
        /* The cleanup can continue even if the progress read fails. */
      }
      if (!stopped) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [activePlan]);
  const hasCache = (inventory?.cleanableCache?.bytes ?? 0) > 0;

  const acceptInventory = useCallback((response: StorageInventoryResponse) => {
    const first = !selectionInitialized.current;
    selectionInitialized.current = true;
    setInventory(response);
    setSelected((current) => {
      const allowed = new Set(response.threads.filter(isDeletable).map((thread) => thread.id));
      const initial = response.recommendedThreadIds ?? [];
      return new Set([...(first ? initial : current)].filter((id) => allowed.has(id)));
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
  const dialogOpen = preview !== null;
  useEffect(() => {
    if (!dialogOpen) return;
    const previouslyFocusedTrigger = cleanupButtonRef.current;
    dialogRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => previouslyFocusedTrigger?.focus();
  }, [dialogOpen]);

  const selectedBytes =
    (inventory?.threads ?? [])
      .filter((thread) => selected.has(thread.id))
      .reduce((total, thread) => total + thread.sizeBytes, 0) +
    (cleanCache ? (inventory?.cleanableCache?.bytes ?? 0) : 0);

  const selectPreset = (preset: CleanupPreset) => {
    if (inventory === null) return;
    const recommended = new Set(inventory.recommendedThreadIds ?? []);
    setSelected(
      new Set(
        inventory.threads
          .filter(
            (thread) =>
              isDeletable(thread) &&
              ((preset === "subagents" && recommended.has(thread.id)) ||
                (preset === "archived" && thread.archived) ||
                (preset === "subagents-and-archived" &&
                  (recommended.has(thread.id) || thread.archived))),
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

  const review = async (
    mode: "recovery-snapshot" | "none" = "none",
    directoryToken: string | null = null,
    directoryPath: string | null = null,
  ) => {
    if (selected.size === 0 && !(hasCache && cleanCache)) return;
    setPendingAction("review");
    setError(null);
    setNotice(null);
    try {
      const next = await window.codexSwitcher.previewStorageCleanup({
        threadIds: [...selected],
        backupMode: mode,
        ...(hasCache ? { cleanCache } : {}),
        ...(directoryToken === null ? {} : { backupDirectoryToken: directoryToken }),
      });
      setBackupMode(mode);
      setBackupDirectoryToken(directoryToken);
      setBackupDirectoryPath(directoryPath);
      setPreview(next);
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
        await review("recovery-snapshot", response.selectionToken, response.displayPath);
      }
    } catch {
      setError(t("renderer:storage.directoryError"));
    } finally {
      setPendingAction(null);
    }
  };

  const execute = async () => {
    if (preview === null || (preview.itemCount === 0 && (preview.cleanCacheBytes ?? 0) === 0))
      return;
    setPendingAction("execute");
    setProgress(null);
    setError(null);
    setNotice(null);
    try {
      const response = await window.codexSwitcher.executeStorageCleanup({
        threadIds: [...preview.selectedThreadIds],
        backupMode,
        ...(hasCache ? { cleanCache } : {}),
        ...(preview.planId === undefined ? {} : { planId: preview.planId }),
        ...(backupMode === "none" || backupDirectoryToken === null ? {} : { backupDirectoryToken }),
        ...(backupMode === "none" ? { confirmedWithoutBackup: true as const } : {}),
      });
      if (response.result === null) {
        setError(t("renderer:storage.operationError"));
        return;
      }
      if (
        response.result.failedThreadIds.length > 0 ||
        (response.result.cacheFailedCount ?? 0) > 0
      ) {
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
          t(
            response.result.backupId === null
              ? "renderer:storage.successNoBackup"
              : "renderer:storage.successWithBackup",
            {
              count: response.result.deletedCount,
              size: formatBytes(
                response.result.deletedBytes + (response.result.cacheDeletedBytes ?? 0),
                locale.formatLocale,
              ),
            },
          ),
        );
      }
      if (response.result.freeBytesAfter !== undefined) {
        const free = t("renderer:storage.freeDiskAfter", {
          size: formatBytes(response.result.freeBytesAfter, locale.formatLocale),
        });
        setNotice((current) => `${current ?? ""} ${free}`.trim());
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

  const moveBackup = async (backupId: string) => {
    if (!window.confirm(t("renderer:storage.moveBackupConfirm"))) return;
    setPendingAction(`move:${backupId}`);
    setError(null);
    try {
      const directory = await window.codexSwitcher.selectStorageBackupDirectory();
      if (directory.selectionToken === null) return;
      const response = await window.codexSwitcher.moveStorageBackup({
        backupId,
        backupDirectoryToken: directory.selectionToken,
      });
      setNotice(
        t(
          response.sourceRemoved === false
            ? "renderer:storage.moveBackupSourceKept"
            : "renderer:storage.moveBackupSuccess",
        ),
      );
      await refresh();
    } catch {
      setError(t("renderer:storage.moveBackupError"));
    } finally {
      setPendingAction(null);
    }
  };

  const locateBackup = async () => {
    setPendingAction("locate");
    setError(null);
    try {
      const directory = await window.codexSwitcher.selectStorageBackupDirectory();
      if (directory.selectionToken === null) return;
      await window.codexSwitcher.locateStorageBackup(directory.selectionToken);
      setNotice(t("renderer:storage.locateBackupSuccess"));
      await refresh();
    } catch {
      setError(t("renderer:storage.locateBackupError"));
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

  const backupRows = (backups: StorageInventoryResponse["backups"]) => (
    <ul className="storage-backup-list">
      {backups.map((backup) => (
        <li key={backup.id}>
          <div>
            <strong>{t(`renderer:storage.backupKind.${backup.kind}`)}</strong>
            {backup.available ? (
              <small>
                {new Intl.DateTimeFormat(locale.formatLocale, { dateStyle: "medium" }).format(
                  new Date(backup.createdAt),
                )}{" "}
                · {formatBytes(backup.bytes, locale.formatLocale)}
              </small>
            ) : backup.kind === "provider-retag" ? (
              <small>
                {formatBytes(backup.bytes, locale.formatLocale)} · {t("renderer:storage.unknown")}
              </small>
            ) : null}
            <details>
              <summary>{backup.locationPath.split(/[\\/]/u).filter(Boolean).at(-1)}</summary>
              <code>{backup.locationPath}</code>
            </details>
            {!backup.available && backup.kind === "cleanup-recovery" ? (
              <small>{t("renderer:storage.externalUnavailable")}</small>
            ) : null}
          </div>
          <div className="storage-backup-actions">
            {backup.restorable && backup.available ? (
              <button
                className="button"
                disabled={busy}
                onClick={() => void restoreBackup(backup.id)}
                type="button"
              >
                {pendingAction === `restore:${backup.id}` ? <ActivityIndicator /> : null}
                {t("renderer:storage.restore")}
              </button>
            ) : null}
            {backup.kind === "cleanup-recovery" && backup.available && backup.deletable ? (
              <button
                className="button"
                disabled={busy}
                onClick={() => void moveBackup(backup.id)}
                type="button"
              >
                {pendingAction === `move:${backup.id}` ? <ActivityIndicator /> : null}
                {t("renderer:storage.moveBackup")}
              </button>
            ) : null}
            {backup.kind !== "cleanup-recovery" ? (
              <a className="button" href="#/integration">
                {t("common:actions.openIntegration")}
              </a>
            ) : null}
            {backup.deletable ? (
              <button
                className="button button--danger"
                disabled={busy}
                onClick={() => void deleteBackup(backup.id)}
                type="button"
              >
                {pendingAction === `delete:${backup.id}` ? <ActivityIndicator /> : null}
                {t("renderer:storage.deleteBackup")}
              </button>
            ) : backup.available ? (
              <span>
                {backup.deleteBlockedReason === "active-operation"
                  ? t("renderer:storage.backupDeleteUnavailable")
                  : t("renderer:storage.managedElsewhere")}
              </span>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );

  if (loading && inventory === null) {
    return (
      <section className="storage-panel storage-panel--loading">
        <LoadingState>{t("renderer:storage.loading")}</LoadingState>
      </section>
    );
  }

  return (
    <div className="storage-panel">
      {error === null || preview !== null ? null : (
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
        <div className="storage-panel" inert={dialogOpen}>
          <section className="storage-summary" aria-label={t("renderer:storage.summaryLabel")}>
            {[
              {
                key: "history",
                label: inventory.diskUsage
                  ? t("renderer:storage.totalProfile")
                  : t("renderer:storage.summary.history"),
                value: inventory.diskUsage?.totalBytes ?? inventory.historyBytes,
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
                value: selectedBytes,
              },
              ...(inventory.diskUsage
                ? [
                    {
                      key: "free",
                      label: t("renderer:storage.freeDisk"),
                      value: inventory.diskUsage.freeBytes,
                    },
                  ]
                : []),
            ].map(({ key, label, value }) => (
              <article className="storage-summary__card" key={key}>
                <span>{label}</span>
                <strong>{formatBytes(value, locale.formatLocale)}</strong>
              </article>
            ))}
          </section>

          {inventory.diskUsage ? (
            <details className="storage-composition">
              <summary>{t("renderer:storage.composition")}</summary>
              <table>
                <thead>
                  <tr>
                    <td />
                    <th scope="col">{t("renderer:storage.onDisk")}</th>
                    <th scope="col">{t("renderer:storage.summary.reclaimable")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    {
                      label: t("renderer:storage.summary.history"),
                      bytes: inventory.diskUsage.historyBytes,
                      cleanable: inventory.reclaimableBytes,
                    },
                    {
                      label: t("renderer:storage.database"),
                      bytes: inventory.diskUsage.databaseBytes,
                    },
                    {
                      label: t("renderer:storage.diskCache"),
                      bytes: inventory.diskUsage.cacheBytes,
                      cleanable: inventory.cleanableCache?.bytes ?? 0,
                    },
                    {
                      label: t("renderer:storage.worktrees"),
                      bytes: inventory.diskUsage.worktreeBytes,
                    },
                    { label: t("renderer:storage.other"), bytes: inventory.diskUsage.otherBytes },
                  ].map(({ label, bytes, cleanable }) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      <td>{formatBytes(bytes, locale.formatLocale)}</td>
                      <td>
                        {cleanable === undefined
                          ? "—"
                          : formatBytes(cleanable, locale.formatLocale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ) : null}

          <section className="storage-cleanup">
            <div className="storage-section-heading">
              <div>
                <p className="section-kicker">{t("renderer:storage.cleanupKicker")}</p>
                <h2>{t("renderer:storage.cleanupAction")}</h2>
                <p>{t("renderer:storage.cleanupHint")}</p>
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

            {inventory.chatIndexUnavailable ? (
              <p role="alert">{t("renderer:storage.chatIndexUnavailable")}</p>
            ) : null}

            <div className="storage-review-actions">
              <button
                ref={cleanupButtonRef}
                aria-busy={pendingAction === "review"}
                className="button button--primary"
                disabled={busy || loading || (selected.size === 0 && !(hasCache && cleanCache))}
                onClick={() => {
                  setBackupDirectoryToken(null);
                  setBackupDirectoryPath(null);
                  void review();
                }}
                type="button"
              >
                {pendingAction === "review" ? <ActivityIndicator /> : null}
                {t("renderer:storage.cleanupAction")}
              </button>
              {selected.size === 0 && !(hasCache && cleanCache) ? (
                <span>{t("renderer:storage.noSelection")}</span>
              ) : null}
            </div>

            <div className="storage-selection">
              {hasCache ? (
                <label className="storage-cache-option">
                  <input
                    type="checkbox"
                    checked={cleanCache}
                    disabled={busy}
                    onChange={(event) => {
                      setCleanCache(event.currentTarget.checked);
                      setPreview(null);
                    }}
                  />
                  {t("renderer:storage.cache")} ·{" "}
                  {formatBytes(inventory.cleanableCache!.bytes, locale.formatLocale)}
                </label>
              ) : null}
              <div className="storage-presets">
                <button
                  className="button"
                  disabled={
                    busy ||
                    inventory.chatIndexUnavailable ||
                    (inventory.recommendedThreadIds?.length ?? 0) === 0
                  }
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
                    busy ||
                    ((inventory.recommendedThreadIds?.length ?? 0) === 0 &&
                      inventory.archived.count === 0)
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
            </div>
          </section>

          <section className="storage-backups">
            <div className="storage-section-heading">
              <div>
                <p className="section-kicker">{t("renderer:storage.backupsKicker")}</p>
                <h2>{t("renderer:storage.backupsTitle")}</h2>
                <p>{t("renderer:storage.backupsDescription")}</p>
              </div>
              <button
                className="button"
                disabled={busy}
                onClick={() => void locateBackup()}
                type="button"
              >
                {pendingAction === "locate" ? <ActivityIndicator /> : null}
                {t("renderer:storage.locateBackup")}
              </button>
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
                  <>
                    {backupRows(
                      inventory.backups.filter((backup) => backup.kind === "cleanup-recovery"),
                    )}
                    {inventory.backups.some((backup) => backup.kind !== "cleanup-recovery") ? (
                      <details>
                        <summary>{t("renderer:storage.integrationBackups")}</summary>
                        {backupRows(
                          inventory.backups.filter((backup) => backup.kind !== "cleanup-recovery"),
                        )}
                      </details>
                    ) : null}
                  </>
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
                <details key={workspace.name}>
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
                                  {t(
                                    thread.protectionReason === "unfinished"
                                      ? "renderer:storage.protectedUnfinished"
                                      : thread.protectionReason === "related-chat"
                                        ? "renderer:storage.protectedRelated"
                                        : thread.protectionReason === "main-chat" ||
                                            (thread.protectionReason === undefined &&
                                              thread.kind === "root")
                                          ? "renderer:storage.protectedHint"
                                          : "renderer:storage.protectedUnverified",
                                  )}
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
        </div>
      )}
      {preview === null ? null : (
        <div className="modal-backdrop" role="presentation">
          <section
            ref={dialogRef}
            aria-labelledby="storage-cleanup-confirm-title"
            aria-modal="true"
            className="confirmation-dialog"
            role="dialog"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !busy) {
                event.preventDefault();
                setPreview(null);
              }
              if (event.key !== "Tab") return;
              const buttons = Array.from(
                dialogRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ??
                  [],
              );
              const first = buttons[0],
                last = buttons.at(-1);
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
              }
            }}
          >
            <div>
              <p className="section-kicker">{t("renderer:storage.cleanupKicker")}</p>
              <h2 id="storage-cleanup-confirm-title">{t("renderer:storage.confirmTitle")}</h2>
              <p>{t("renderer:storage.cleanupHint")}</p>
            </div>
            {error === null ? null : <p role="alert">{error}</p>}
            {pendingAction === "execute" ? (
              <div className="storage-progress" role="status">
                <span>
                  {progress?.stage === "deleting"
                    ? t("renderer:storage.progressDeleting", {
                        done: progress.processed,
                        total: progress.total,
                      })
                    : t(
                        progress?.stage === "snapshot"
                          ? "renderer:storage.progressSnapshot"
                          : progress?.stage === "verifying"
                            ? "renderer:storage.progressVerifying"
                            : progress?.stage === "cache"
                              ? "renderer:storage.progressCache"
                              : progress?.stage === "reopening"
                                ? "renderer:storage.progressReopening"
                                : progress?.stage === "checking"
                                  ? "renderer:storage.progressChecking"
                                  : "renderer:storage.progressClosing",
                      )}
                </span>
                {progress?.stage === "deleting" && progress.total > 0 ? (
                  <progress
                    aria-label={t("renderer:storage.cleaning")}
                    max={progress.total}
                    value={progress.processed}
                  />
                ) : null}
              </div>
            ) : null}
            <div className="storage-preview">
              <div>
                <strong>
                  {t("renderer:storage.previewDelete", {
                    count: preview.itemCount,
                    size: formatBytes(preview.bytes, locale.formatLocale),
                  })}
                </strong>
                {(preview.cleanCacheBytes ?? 0) > 0 ? (
                  <span>
                    {t("renderer:storage.cache")} ·{" "}
                    {formatBytes(preview.cleanCacheBytes!, locale.formatLocale)}
                  </span>
                ) : null}
                <span>
                  {t("renderer:storage.previewImmediate", {
                    size: formatBytes(preview.immediateReclaimBytes, locale.formatLocale),
                  })}
                </span>
                {preview.sourceFreeBytes === undefined ? null : (
                  <span>
                    {t("renderer:storage.freeDisk")} ·{" "}
                    {formatBytes(preview.sourceFreeBytes, locale.formatLocale)}
                  </span>
                )}
                {backupMode === "none" ? (
                  <span>{t("renderer:storage.noBackupDescription")}</span>
                ) : (
                  <>
                    <span>
                      {t("renderer:storage.snapshotChosen", {
                        path: backupDirectoryPath ?? inventory?.defaultBackupLocationPath ?? "",
                      })}
                    </span>
                    {preview.backupOnDifferentVolume === false ? (
                      <span>{t("renderer:storage.snapshotSameVolume")}</span>
                    ) : null}
                    {preview.backupSpaceSufficient === false ? (
                      <span role="alert">{t("renderer:storage.backupSpaceInsufficient")}</span>
                    ) : null}
                    {(preview.snapshotUnsupportedCount ?? 0) > 0 ? (
                      <span role="alert">{t("renderer:storage.snapshotFormatUnsupported")}</span>
                    ) : null}
                  </>
                )}
              </div>
            </div>
            <div className="confirmation-dialog__actions">
              <button
                className="button"
                disabled={busy}
                onClick={() => setPreview(null)}
                type="button"
              >
                {t("common:actions.cancel")}
              </button>
              {preview.itemCount > 0 ? (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    backupMode === "none" ? void chooseBackupDirectory() : void review("none", null)
                  }
                  type="button"
                >
                  {pendingAction === "choose-directory" || pendingAction === "review" ? (
                    <ActivityIndicator />
                  ) : null}
                  {backupMode === "none"
                    ? t("renderer:storage.confirmWithBackup")
                    : t("renderer:storage.noBackupTitle")}
                </button>
              ) : null}
              {backupMode === "recovery-snapshot" &&
              preview.backupSpaceSufficient === false &&
              (preview.snapshotUnsupportedCount ?? 0) === 0 ? (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => void chooseBackupDirectory()}
                  type="button"
                >
                  {t("renderer:storage.confirmWithBackup")}
                </button>
              ) : null}
              <button
                className="button button--danger"
                disabled={
                  busy ||
                  preview.backupSpaceSufficient === false ||
                  (preview.snapshotUnsupportedCount ?? 0) > 0 ||
                  (preview.itemCount === 0 && (preview.cleanCacheBytes ?? 0) === 0)
                }
                onClick={() => void execute()}
                type="button"
              >
                {pendingAction === "execute" ? <ActivityIndicator /> : null}
                {pendingAction === "execute"
                  ? t("renderer:storage.cleaning")
                  : backupMode === "none"
                    ? t("renderer:storage.confirmNoBackup")
                    : t("renderer:storage.execute")}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
