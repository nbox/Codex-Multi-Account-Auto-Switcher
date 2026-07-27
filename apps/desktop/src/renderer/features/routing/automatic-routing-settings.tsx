import type { RoutingStatusResponse } from "@codex-switcher/shared-ipc";
import type { TranslationKey } from "@codex-switcher/localization";

import { LoadingState } from "../../components/activity-indicator.js";
import { useAppLocalization } from "../../localization.js";

export interface AutomaticRoutingSettingsProps {
  readonly connected: boolean;
  readonly busy: boolean;
  readonly saving: boolean;
  readonly routing: RoutingStatusResponse;
  readonly onStrategy: (strategy: RoutingStatusResponse["automaticStrategy"]) => void;
}

const ADVANCED_STRATEGIES = ["quota-aware", "round-robin"] as const;
export const ROUTING_STRATEGY_TITLE_KEYS: Readonly<
  Record<RoutingStatusResponse["automaticStrategy"], TranslationKey>
> = {
  "active-first": "renderer:routing.strategy.activeFirst",
  "quota-aware": "renderer:routing.strategy.quotaAware",
  "round-robin": "renderer:routing.strategy.roundRobin",
};

export function AutomaticRoutingSettings({
  connected,
  busy,
  saving,
  routing,
  onStrategy,
}: AutomaticRoutingSettingsProps) {
  const { t } = useAppLocalization();
  const pinned = routing.globalPinAccountId !== null;
  const state = !connected ? "saved" : pinned ? "pinned" : "active";
  const disabled = !connected || busy;

  const option = (strategy: RoutingStatusResponse["automaticStrategy"], recommended = false) => (
    <label
      className={`routing-strategy-option${
        routing.automaticStrategy === strategy ? " routing-strategy-option--selected" : ""
      }`}
      key={strategy}
    >
      <input
        checked={routing.automaticStrategy === strategy}
        disabled={disabled}
        name="automatic-routing-strategy"
        onChange={() => onStrategy(strategy)}
        type="radio"
        value={strategy}
      />
      <span>
        <strong>{t(ROUTING_STRATEGY_TITLE_KEYS[strategy])}</strong>
        {recommended ? (
          <small className="routing-strategy-option__recommended">
            {t("renderer:integration.routing.recommended")}
          </small>
        ) : null}
        <small>{t(`renderer:routing.strategyDescription.${strategy}`)}</small>
      </span>
    </label>
  );

  return (
    <section className="automatic-routing-settings" aria-labelledby="automatic-routing-title">
      <div className="automatic-routing-settings__header">
        <div>
          <p className="section-kicker">{t("renderer:integration.routing.kicker")}</p>
          <h2 id="automatic-routing-title">{t("renderer:integration.routing.title")}</h2>
          <p>{t("renderer:integration.routing.description")}</p>
        </div>
        <span className={`automatic-routing-state automatic-routing-state--${state}`} role="status">
          {t(`renderer:integration.routing.status.${state}`)}
        </span>
      </div>

      <p className={`automatic-routing-state-detail automatic-routing-state-detail--${state}`}>
        {t(`renderer:integration.routing.statusDetail.${state}`)}
        {pinned ? (
          <>
            {" "}
            <a href="#/dashboard">{t("renderer:integration.routing.managePin")}</a>
          </>
        ) : null}
      </p>

      <fieldset className="routing-strategy-fieldset" disabled={disabled}>
        <legend>{t("renderer:integration.routing.strategyLegend")}</legend>
        {option("active-first", true)}
        <details open={routing.automaticStrategy !== "active-first"}>
          <summary>{t("renderer:integration.routing.otherStrategies")}</summary>
          <div className="routing-strategy-options">
            {ADVANCED_STRATEGIES.map((strategy) => option(strategy))}
          </div>
        </details>
      </fieldset>

      {saving ? (
        <LoadingState className="automatic-routing-settings__saving" compact>
          {t("renderer:integration.routing.saving")}
        </LoadingState>
      ) : null}
    </section>
  );
}
