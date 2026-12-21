import { useState } from "react";

import type { ManualUpgradeStatusResponse } from "@codex-switcher/shared-ipc";

import { useAppLocalization } from "../localization.js";

export function UpdateAvailableDialog({
  status,
  onClose,
  onDownload,
  onPreferences,
}: {
  readonly status: ManualUpgradeStatusResponse;
  readonly onClose: () => void;
  readonly onDownload: (skipVersion: boolean, disableUpdates: boolean) => Promise<void>;
  readonly onPreferences: (skipVersion: boolean, disableUpdates: boolean) => Promise<void>;
}) {
  const { t } = useAppLocalization();
  const [skipVersion, setSkipVersion] = useState(false);
  const [disableUpdates, setDisableUpdates] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const savePreferences = async () => {
    if (!status.latestVersion) return;
    setBusy(true);
    try {
      await onPreferences(skipVersion, disableUpdates);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (!status.latestVersion || status.downloadUrl === null) return;
    setBusy(true);
    try {
      await onDownload(skipVersion, disableUpdates);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const copyHomebrewCommand = async () => {
    if (status.homebrewUpgradeCommand === null || status.homebrewUpgradeCommand === undefined)
      return;
    if (navigator.clipboard?.writeText === undefined) return;
    try {
      await navigator.clipboard.writeText(status.homebrewUpgradeCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      // Clipboard access is best-effort; the command remains visible for manual copying.
    }
  };

  return (
    <div className="update-dialog-backdrop" role="presentation">
      <section
        aria-labelledby="update-dialog-title"
        aria-modal="true"
        className="update-dialog"
        role="dialog"
      >
        <p className="section-kicker">{t("renderer:updates.kicker")}</p>
        <h2 id="update-dialog-title">
          {t("renderer:updates.title", { version: status.latestVersion ?? "" })}
        </h2>
        <p>{t("renderer:updates.description")}</p>
        {status.homebrewUpgradeCommand === null ||
        status.homebrewUpgradeCommand === undefined ? null : (
          <div className="update-dialog__homebrew">
            <span>{t("renderer:updates.homebrewTitle")}</span>
            <div className="update-dialog__homebrew-command">
              <code>{status.homebrewUpgradeCommand}</code>
              <button
                className="button"
                disabled={busy}
                onClick={() => void copyHomebrewCommand()}
                type="button"
              >
                {copied ? t("renderer:updates.homebrewCopied") : t("renderer:updates.homebrewCopy")}
              </button>
            </div>
          </div>
        )}
        <div className="update-dialog__options">
          <label>
            <input
              checked={skipVersion}
              disabled={busy}
              onChange={(event) => setSkipVersion(event.target.checked)}
              type="checkbox"
            />
            <span>{t("renderer:updates.skipVersion")}</span>
          </label>
          <label>
            <input
              checked={disableUpdates}
              disabled={busy}
              onChange={(event) => setDisableUpdates(event.target.checked)}
              type="checkbox"
            />
            <span>{t("renderer:updates.disableUpdates")}</span>
          </label>
        </div>
        <div className="update-dialog__actions">
          <button
            className="button"
            disabled={busy}
            onClick={() => void savePreferences()}
            type="button"
          >
            {t("renderer:updates.close")}
          </button>
          <button
            className="button button--primary"
            disabled={busy || status.downloadUrl === null}
            onClick={() => void download()}
            type="button"
          >
            {t("renderer:updates.download")}
          </button>
        </div>
      </section>
    </div>
  );
}
