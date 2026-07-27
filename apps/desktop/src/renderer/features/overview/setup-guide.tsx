import { useState } from "react";

import { useAppLocalization } from "../../localization.js";

const STORAGE_KEY = "codex-switcher:setup-guide-collapsed:v1";

export function readSetupGuideExpanded(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "true";
  } catch {
    return true;
  }
}

function writeSetupGuideExpanded(expanded: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(!expanded));
  } catch {
    // The guide remains usable for this session when renderer storage is unavailable.
  }
}

export function SetupGuide({ onShowAccounts }: { readonly onShowAccounts: () => void }) {
  const { t } = useAppLocalization();
  const [expanded, setExpanded] = useState(readSetupGuideExpanded);

  const updateExpanded = (next: boolean) => {
    setExpanded(next);
    writeSetupGuideExpanded(next);
  };

  return (
    <section className="setup-guide" aria-labelledby="setup-guide-title">
      <div className="setup-guide__header">
        <button
          aria-controls="setup-guide-content"
          aria-expanded={expanded}
          className={`setup-guide__trigger${expanded ? " setup-guide__trigger--closable" : ""}`}
          onClick={() => updateExpanded(!expanded)}
          type="button"
        >
          <span>
            <span className="section-kicker">{t("renderer:onboarding.kicker")}</span>
            <strong id="setup-guide-title">{t("renderer:onboarding.title")}</strong>
            {expanded ? null : <small>{t("renderer:onboarding.collapsedDescription")}</small>}
          </span>
          <span className="setup-guide__chevron" aria-hidden="true" />
        </button>
        {expanded ? (
          <button
            aria-label={t("renderer:onboarding.collapse")}
            className="setup-guide__close"
            onClick={() => updateExpanded(false)}
            title={t("renderer:onboarding.collapse")}
            type="button"
          >
            ×
          </button>
        ) : null}
      </div>

      <div className="setup-guide__content" hidden={!expanded} id="setup-guide-content">
        <p>{t("renderer:onboarding.description")}</p>
        <ol className="setup-guide__steps">
          <li>
            <span aria-hidden="true">1</span>
            <div>
              <strong>{t("renderer:onboarding.accountTitle")}</strong>
              <small>{t("renderer:onboarding.accountDescription")}</small>
              <button className="setup-guide__link" onClick={onShowAccounts} type="button">
                {t("renderer:onboarding.accountAction")}
              </button>
            </div>
          </li>
          <li>
            <span aria-hidden="true">2</span>
            <div>
              <strong>{t("renderer:onboarding.modeTitle")}</strong>
              <small>{t("renderer:onboarding.modeDescription")}</small>
              <a href="#/integration">{t("renderer:onboarding.modeAction")}</a>
            </div>
          </li>
          <li>
            <span aria-hidden="true">3</span>
            <div>
              <strong>{t("renderer:onboarding.historyTitle")}</strong>
              <small>{t("renderer:onboarding.historyDescription")}</small>
              <a href="#/integration">{t("renderer:onboarding.historyAction")}</a>
            </div>
          </li>
          <li>
            <span aria-hidden="true">4</span>
            <div>
              <strong>{t("renderer:onboarding.toolsTitle")}</strong>
              <small>{t("renderer:onboarding.toolsDescription")}</small>
              <span className="setup-guide__links">
                <a href="#/usage">{t("renderer:onboarding.usageAction")}</a>
                <a href="#/storage">{t("renderer:onboarding.storageAction")}</a>
              </span>
            </div>
          </li>
        </ol>
      </div>
    </section>
  );
}
