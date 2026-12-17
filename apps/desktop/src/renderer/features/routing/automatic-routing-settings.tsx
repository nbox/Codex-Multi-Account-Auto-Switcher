import type {
  AccountDto,
  AutomaticRoutingPreferences,
  RoutingStatusResponse,
} from "@codex-switcher/shared-ipc";
import type { TranslationKey } from "@codex-switcher/localization";
import {
  DEFAULT_RECOVERY_TIMEOUT_MS,
  DEFAULT_RETRY_INTERVAL_MS,
  DEFAULT_POOL_RETRY_INTERVAL_MS,
  MAX_RECOVERY_TIMEOUT_MS,
  MAX_RETRY_ATTEMPTS,
} from "@codex-switcher/core";

import { LoadingState } from "../../components/activity-indicator.js";
import { useAppLocalization } from "../../localization.js";

const RECOVERY_TIMEOUT_OPTIONS = [
  [90_000, "90s"],
  [180_000, "3m"],
  [300_000, "5m"],
  [600_000, "10m"],
  [900_000, "15m"],
  [1_800_000, "30m"],
  [DEFAULT_RECOVERY_TIMEOUT_MS, "8h"],
  [MAX_RECOVERY_TIMEOUT_MS, "12h"],
] as const;
const RETRY_INTERVAL_OPTIONS = [
  [1_000, "1s"],
  [2_000, "2s"],
  [3_000, "3s"],
  [5_000, "5s"],
  [7_000, "7s"],
  [10_000, "10s"],
  [15_000, "15s"],
] as const;
const POOL_RETRY_INTERVAL_OPTIONS = [
  [20_000, "20s"],
  [30_000, "30s"],
  [45_000, "45s"],
  [60_000, "1m"],
  [90_000, "1m 30s"],
  [120_000, "2m"],
  [180_000, "3m"],
  [300_000, "5m"],
] as const;

export interface AutomaticRoutingSettingsProps {
  readonly connected: boolean;
  readonly busy: boolean;
  readonly saving: boolean;
  readonly routing: RoutingStatusResponse;
  readonly accounts: readonly AccountDto[];
  readonly onStrategy: (strategy: RoutingStatusResponse["automaticStrategy"]) => void;
  readonly onPreferences: (preferences: AutomaticRoutingPreferences) => void;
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
  accounts,
  onStrategy,
  onPreferences,
}: AutomaticRoutingSettingsProps) {
  const { t } = useAppLocalization();
  const pinned = routing.globalPinAccountId !== null;
  const state = !connected ? "saved" : pinned ? "pinned" : "active";
  const disabled = !connected || busy;
  const preferences = (patch: Partial<AutomaticRoutingPreferences>) =>
    onPreferences({
      accountPoolMode: routing.accountPoolMode,
      customAccountIds: routing.customAccountIds,
      requireModelCompatibility: routing.requireModelCompatibility,
      retryTransientErrors: routing.retryTransientErrors,
      retryCapacityErrors: routing.retryCapacityErrors,
      maxRetryAttempts: routing.maxRetryAttempts,
      maxRetryAttemptsPerAccount: routing.maxRetryAttemptsPerAccount ?? 3,
      recoveryTimeoutMs: routing.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS,
      retryIntervalMs: routing.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS,
      poolRetryIntervalMs: routing.poolRetryIntervalMs ?? DEFAULT_POOL_RETRY_INTERVAL_MS,
      ...patch,
    });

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

      <fieldset className="routing-policy-fieldset" disabled={disabled}>
        <legend>{t("renderer:integration.routing.poolLegend")}</legend>
        <p>{t("renderer:integration.routing.poolDescription")}</p>
        <div className="routing-pool-options">
          {(["compatible", "paid", "free", "free-first", "custom"] as const).map((mode) => (
            <label key={mode} className="routing-policy-control">
              <input
                checked={routing.accountPoolMode === mode}
                name="automatic-account-pool"
                onChange={() => preferences({ accountPoolMode: mode })}
                type="radio"
              />
              <span>
                <strong>{t(`renderer:integration.routing.pool.${mode}`)}</strong>
                <small>{t(`renderer:integration.routing.poolHint.${mode}`)}</small>
              </span>
            </label>
          ))}
        </div>
        {routing.accountPoolMode === "custom" ? (
          <div className="routing-custom-accounts">
            {accounts.map((account) => {
              const checked = routing.customAccountIds.includes(account.id);
              return (
                <label className="routing-policy-control" key={account.id}>
                  <input
                    checked={checked}
                    onChange={() =>
                      preferences({
                        customAccountIds: checked
                          ? routing.customAccountIds.filter((id) => id !== account.id)
                          : [...routing.customAccountIds, account.id],
                      })
                    }
                    type="checkbox"
                  />
                  <span>{account.displayName ?? account.email}</span>
                </label>
              );
            })}
          </div>
        ) : null}
        <label className="routing-policy-control routing-policy-control--safety">
          <input
            checked={routing.requireModelCompatibility}
            onChange={(event) =>
              preferences({ requireModelCompatibility: event.currentTarget.checked })
            }
            type="checkbox"
          />
          <span>
            <strong>{t("renderer:integration.routing.compatibilityTitle")}</strong>
            <small>{t("renderer:integration.routing.compatibilityDescription")}</small>
          </span>
        </label>
      </fieldset>

      <fieldset className="routing-policy-fieldset" disabled={disabled}>
        <legend>{t("renderer:integration.routing.reliabilityLegend")}</legend>
        <label className="routing-policy-control">
          <input
            checked={routing.retryTransientErrors}
            onChange={(event) => preferences({ retryTransientErrors: event.currentTarget.checked })}
            type="checkbox"
          />
          <span>{t("renderer:integration.routing.retryTransient")}</span>
        </label>
        <label className="routing-policy-control">
          <input
            checked={routing.retryCapacityErrors}
            onChange={(event) => preferences({ retryCapacityErrors: event.currentTarget.checked })}
            type="checkbox"
          />
          <span>{t("renderer:integration.routing.retryCapacity")}</span>
        </label>
        <label className="routing-attempt-limit">
          <span>{t("renderer:integration.routing.maxAttempts")}</span>
          <select
            onChange={(event) =>
              preferences({ maxRetryAttempts: Number(event.currentTarget.value) })
            }
            value={routing.maxRetryAttempts}
          >
            {[1, 2, 3, 4, 5, 10, 15, 20, 30, 40, 50].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
            {[100, 150, 200, 500, 1000, 2000, 3000, 5000, 7500, MAX_RETRY_ATTEMPTS].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </select>
        </label>
        <label className="routing-attempt-limit">
          <span>{t("renderer:integration.routing.maxAttemptsPerAccount")}</span>
          <select
            onChange={(event) =>
              preferences({ maxRetryAttemptsPerAccount: Number(event.currentTarget.value) })
            }
            value={routing.maxRetryAttemptsPerAccount ?? 3}
          >
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </select>
        </label>
        <label className="routing-attempt-limit">
          <span>{t("renderer:integration.routing.recoveryTimeout")}</span>
          <select
            onChange={(event) =>
              preferences({ recoveryTimeoutMs: Number(event.currentTarget.value) })
            }
            value={routing.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS}
          >
            {RECOVERY_TIMEOUT_OPTIONS.map(([milliseconds, label]) => (
              <option key={milliseconds} value={milliseconds}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="routing-attempt-limit">
          <span>{t("renderer:integration.routing.baseRetryInterval")}</span>
          <select
            onChange={(event) =>
              preferences({ retryIntervalMs: Number(event.currentTarget.value) })
            }
            value={routing.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS}
          >
            {RETRY_INTERVAL_OPTIONS.map(([milliseconds, label]) => (
              <option key={milliseconds} value={milliseconds}>
                {label}
              </option>
            ))}
          </select>
          <small>{t("renderer:integration.routing.baseRetryIntervalHint")}</small>
        </label>
        <label className="routing-attempt-limit">
          <span>{t("renderer:integration.routing.poolRetryInterval")}</span>
          <select
            onChange={(event) =>
              preferences({ poolRetryIntervalMs: Number(event.currentTarget.value) })
            }
            value={routing.poolRetryIntervalMs ?? DEFAULT_POOL_RETRY_INTERVAL_MS}
          >
            {POOL_RETRY_INTERVAL_OPTIONS.map(([milliseconds, label]) => (
              <option key={milliseconds} value={milliseconds}>
                {label}
              </option>
            ))}
          </select>
          <small>
            {t("renderer:integration.routing.poolRetryIntervalHint")}{" "}
            {t("renderer:integration.routing.providerCooldownHint")}
          </small>
        </label>
      </fieldset>

      {saving ? (
        <LoadingState className="automatic-routing-settings__saving" compact>
          {t("renderer:integration.routing.saving")}
        </LoadingState>
      ) : null}
    </section>
  );
}
