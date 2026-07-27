import { useAppLocalization } from "../../localization.js";

const SEEN_STORAGE_KEY = "codex-switcher:setup-guide-seen:v1";
const LEGACY_COLLAPSED_STORAGE_KEY = "codex-switcher:setup-guide-collapsed:v1";

export function readSetupGuideFirstLaunch(): boolean {
  try {
    if (window.localStorage.getItem(SEEN_STORAGE_KEY) === "true") return false;
    return window.localStorage.getItem(LEGACY_COLLAPSED_STORAGE_KEY) === null;
  } catch {
    return true;
  }
}

export function markSetupGuideSeen(): void {
  try {
    window.localStorage.setItem(SEEN_STORAGE_KEY, "true");
  } catch {
    // The guide stays available when renderer storage is unavailable.
  }
}

export function SetupGuide({
  expanded,
  onExpandedChange,
  onShowAccounts,
}: {
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly onShowAccounts: () => void;
}) {
  const { t } = useAppLocalization();

  return (
    <section className="setup-guide" aria-labelledby="setup-guide-title">
      <div className="setup-guide__header">
        <button
          aria-controls="setup-guide-content"
          aria-expanded={expanded}
          className="setup-guide__trigger"
          onClick={() => onExpandedChange(!expanded)}
          type="button"
        >
          <span>
            <span className="section-kicker">{t("renderer:onboarding.kicker")}</span>
            <strong id="setup-guide-title">{t("renderer:onboarding.title")}</strong>
            {expanded ? null : <small>{t("renderer:onboarding.collapsedDescription")}</small>}
          </span>
          <span className="setup-guide__chevron" aria-hidden="true" />
        </button>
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
