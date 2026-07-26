import { useCallback, useEffect, useState } from "react";

import type { AccountDto, IntegrationModeStatusResponse } from "@codex-switcher/shared-ipc";

import { formatCompactAccountId } from "./format-account-id.js";
import { QuotaCard } from "../quota/quota-card.js";
import { useAppLocalization } from "../../localization.js";
import { notifyAppSummaryChanged } from "../../app-summary-events.js";

type Notice = {
  readonly kind: "success" | "error";
  readonly text: string;
};

type ActionResult = {
  readonly message: string;
  readonly success: boolean;
};

type AuthorizationState = {
  readonly flowId: string;
  readonly authorizationUrl: string;
  readonly browser: "opened" | "manual-required";
  readonly targetAccountId?: string;
};

export function AccountsScreen() {
  const { t } = useAppLocalization();
  const [accounts, setAccounts] = useState<readonly AccountDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [authorization, setAuthorization] = useState<AuthorizationState | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [integrationMode, setIntegrationMode] = useState<IntegrationModeStatusResponse | null>(
    null,
  );

  const load = useCallback(async () => {
    const response = await window.codexSwitcher.listAccounts();
    setAccounts(response.accounts);
  }, []);

  useEffect(() => {
    let active = true;
    void window.codexSwitcher
      .listAccounts()
      .then((response) => {
        if (active) setAccounts(response.accounts);
      })
      .catch(() => {
        if (active) setNotice({ kind: "error", text: t("renderer:accounts.loadError") });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    void window.codexSwitcher
      .getIntegrationMode()
      .then((response) => {
        if (active) setIntegrationMode(response);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [t]);

  const run = async (key: string, operation: () => Promise<ActionResult | undefined>) => {
    setPending(key);
    setNotice(null);
    try {
      const result = await operation();
      await load();
      notifyAppSummaryChanged();
      if (result !== undefined) {
        setNotice({
          kind: result.success ? "success" : "error",
          text: result.message,
        });
      }
    } catch {
      setNotice({ kind: "error", text: t("renderer:accounts.loadError") });
    } finally {
      setPending(null);
    }
  };

  const beginAuthorization = async (targetAccountId?: string) => {
    setPending("authorization:start");
    setNotice(null);
    try {
      const result = await window.codexSwitcher.startAuthorization(targetAccountId);
      setAuthorization({
        flowId: result.flowId,
        authorizationUrl: result.authorizationUrl,
        browser: result.browser,
        ...(targetAccountId === undefined ? {} : { targetAccountId }),
      });
    } catch {
      setNotice({ kind: "error", text: t("renderer:accounts.authorizationFailed") });
    } finally {
      setPending(null);
    }
  };

  useEffect(() => {
    if (authorization === null) return;
    let active = true;
    const poll = async () => {
      try {
        const status = await window.codexSwitcher.getAuthorizationStatus(authorization.flowId);
        if (!active || status.state === "pending") return;
        await load();
        notifyAppSummaryChanged();
        if (status.state === "completed") {
          const kind = status.result?.kind;
          setNotice({
            kind: "success",
            text:
              kind === "updated"
                ? t("renderer:accounts.authorizationUpdated")
                : t("renderer:accounts.added"),
          });
        } else if (status.state === "cancelled") {
          setNotice({ kind: "success", text: t("renderer:accounts.authorizationCancelled") });
        } else {
          setNotice({ kind: "error", text: t("renderer:accounts.authorizationFailed") });
        }
        setAuthorization(null);
      } catch {
        // A transient IPC failure must not cancel a browser flow. The next poll retries.
      }
    };
    void poll();
    const interval = window.setInterval(() => void poll(), 650);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [authorization, load, t]);

  const copyAuthorizationUrl = async () => {
    if (authorization === null) return;
    try {
      await window.codexSwitcher.copyAuthorizationUrl(authorization.flowId);
      setNotice({ kind: "success", text: t("renderer:accounts.authorizationUrlCopied") });
    } catch {
      setNotice({ kind: "error", text: t("renderer:accounts.authorizationCopyFailed") });
    }
  };

  const cancelAuthorization = async () => {
    if (authorization === null) return;
    const flowId = authorization.flowId;
    try {
      await window.codexSwitcher.cancelAuthorization(flowId);
      setAuthorization(null);
      setNotice({ kind: "success", text: t("renderer:accounts.authorizationCancelled") });
    } catch {
      setNotice({ kind: "error", text: t("renderer:accounts.authorizationCancelFailed") });
    }
  };

  const busy = pending !== null || authorization !== null;
  const hasEnabledAccounts = accounts.some((account) => account.enabled);

  if (loading) {
    return (
      <section className="accounts-panel accounts-panel--loading">
        {t("renderer:accounts.loading")}
      </section>
    );
  }

  return (
    <section className="accounts-panel" aria-labelledby="accounts-list-title">
      <div className="accounts-toolbar">
        <div>
          <p className="section-kicker">{t("renderer:accounts.pool")}</p>
          <h2 id="accounts-list-title">{t("renderer:accounts.title")}</h2>
          <p>{t("renderer:accounts.privacy")}</p>
        </div>
        <div className="accounts-toolbar__actions">
          <button
            className="button"
            disabled={busy || !hasEnabledAccounts}
            onClick={() =>
              void run("quota:all", async () => {
                const result = await window.codexSwitcher.refreshAllQuotas();
                return result.failed === 0
                  ? {
                      message: t("renderer:accounts.quotaRefreshAllSummary", {
                        refreshed: result.refreshed,
                        total: result.eligible,
                      }),
                      success: true,
                    }
                  : {
                      message: t("renderer:accounts.quotaRefreshAllPartial", {
                        failed: result.failed,
                        refreshed: result.refreshed,
                        total: result.eligible,
                      }),
                      success: false,
                    };
              })
            }
            type="button"
          >
            {pending === "quota:all"
              ? t("renderer:accounts.refreshingAllQuotas")
              : t("renderer:accounts.refreshAllQuotas")}
          </button>
          <button
            className="button button--primary"
            disabled={busy}
            onClick={() => void beginAuthorization()}
            type="button"
          >
            {pending === "authorization:start"
              ? t("renderer:accounts.startingAuthorization")
              : t("common:actions.addAccount")}
          </button>
        </div>
      </div>

      {authorization === null ? null : (
        <section className="authorization-panel" aria-labelledby="authorization-title">
          <div>
            <p className="section-kicker">{t("renderer:accounts.authorizationKicker")}</p>
            <h3 id="authorization-title">{t("renderer:accounts.authorizationTitle")}</h3>
            <p>
              {authorization.browser === "manual-required"
                ? t("renderer:accounts.authorizationManualBrowser")
                : t("renderer:accounts.authorizationDescription")}
            </p>
          </div>
          <label className="authorization-url">
            <span>{t("renderer:accounts.authorizationUrlLabel")}</span>
            <input readOnly value={authorization.authorizationUrl} />
          </label>
          <div className="authorization-actions">
            <button className="button" onClick={() => void copyAuthorizationUrl()} type="button">
              {t("renderer:accounts.copyAuthorizationUrl")}
            </button>
            <button
              className="button button--danger"
              onClick={() => void cancelAuthorization()}
              type="button"
            >
              {t("common:actions.cancel")}
            </button>
          </div>
        </section>
      )}

      {notice === null ? null : (
        <div
          className={`notice notice--${notice.kind}`}
          role={notice.kind === "error" ? "alert" : "status"}
        >
          {notice.text}
        </div>
      )}

      {accounts.length === 0 ? (
        <div className="accounts-empty">
          <span className="accounts-empty__icon" aria-hidden="true">
            +
          </span>
          <h3>{t("renderer:accounts.emptyTitle")}</h3>
          <p>{t("renderer:accounts.emptyDescription")}</p>
          <button
            className="button button--primary"
            disabled={busy}
            onClick={() => void beginAuthorization()}
            type="button"
          >
            {t("common:actions.addFirstAccount")}
          </button>
        </div>
      ) : (
        <ul className="account-list">
          {accounts.map((account) => {
            const actionBusy = pending?.endsWith(account.id) ?? false;
            const nativeActive =
              integrationMode?.mode === "native-manual" &&
              integrationMode.activeAccountId === account.id;
            return (
              <li className="account-card" key={account.id}>
                <div className="account-card__identity">
                  <span className="account-avatar" aria-hidden="true">
                    {account.email.slice(0, 1).toUpperCase()}
                  </span>
                  <div>
                    <h3>{account.displayName ?? account.email}</h3>
                    {account.displayName === undefined ? null : <p>{account.email}</p>}
                    <code title={account.id}>{formatCompactAccountId(account.id)}</code>
                  </div>
                </div>
                <div className="account-card__meta">
                  <span className={`account-status account-status--${account.status}`}>
                    {t(`renderer:accounts.status.${account.status}`)}
                  </span>
                  <span>
                    {account.workspaceName ??
                      account.plan ??
                      t("renderer:accounts.workspaceUnknown")}
                  </span>
                </div>
                <div className="account-card__quota">
                  <QuotaCard compact quota={account.quota} />
                </div>
                <div className="account-card__actions">
                  {integrationMode?.mode === "native-manual" ? (
                    <button
                      className={`button${nativeActive ? " button--primary" : ""}`}
                      disabled={
                        nativeActive ||
                        actionBusy ||
                        busy ||
                        !account.enabled ||
                        !integrationMode.available
                      }
                      onClick={() =>
                        void run(`native:${account.id}`, async () => {
                          const result = await window.codexSwitcher.activateNativeAccount(
                            account.id,
                            false,
                          );
                          setIntegrationMode(result.status);
                          return {
                            message:
                              result.errorCode === null
                                ? t("renderer:integration.mode.changed")
                                : t("renderer:integration.mode.operationFailed"),
                            success: result.errorCode === null,
                          };
                        })
                      }
                      type="button"
                    >
                      {pending === `native:${account.id}`
                        ? t("renderer:integration.mode.switching")
                        : t(
                            nativeActive
                              ? "renderer:integration.mode.inUse"
                              : "renderer:integration.mode.useAndRestart",
                          )}
                    </button>
                  ) : null}
                  {account.quota?.resetCredits?.availableCount &&
                  account.quota.resetCredits.availableCount > 0 ? (
                    <button
                      className="button button--reset"
                      disabled={actionBusy || busy}
                      onClick={() => {
                        if (
                          !window.confirm(
                            t("renderer:accounts.resetQuotaConfirm", {
                              email: account.email,
                            }),
                          )
                        )
                          return;
                        void run(`reset:${account.id}`, async () => {
                          const result = await window.codexSwitcher.consumeQuotaReset(account.id);
                          if (result.outcome === "reset" || result.outcome === "already-redeemed") {
                            return {
                              message: t("renderer:accounts.quotaResetApplied"),
                              success: true,
                            };
                          }
                          return {
                            message: t("renderer:accounts.quotaResetUnavailable"),
                            success: false,
                          };
                        });
                      }}
                      type="button"
                    >
                      {t("common:actions.useQuotaReset")}
                    </button>
                  ) : null}
                  <button
                    className="button"
                    disabled={actionBusy || busy || !account.enabled}
                    onClick={() =>
                      void run(`quota:${account.id}`, async () => {
                        const result = await window.codexSwitcher.refreshQuota(account.id);
                        return result.result === "refreshed"
                          ? { message: t("renderer:accounts.quotaRefreshed"), success: true }
                          : { message: t("renderer:accounts.quotaRefreshFailed"), success: false };
                      })
                    }
                    type="button"
                  >
                    {pending === `quota:${account.id}`
                      ? t("common:actions.refreshingQuota")
                      : t("common:actions.refreshQuota")}
                  </button>
                  <button
                    className="button"
                    disabled={actionBusy || busy}
                    onClick={() =>
                      void run(`test:${account.id}`, async () => {
                        const result = await window.codexSwitcher.testAccount(account.id);
                        return result.result === "refreshed"
                          ? { message: t("renderer:accounts.testPassed"), success: true }
                          : { message: t("renderer:accounts.testFailed"), success: false };
                      })
                    }
                    type="button"
                  >
                    {t("common:actions.test")}
                  </button>
                  <button
                    className="button"
                    disabled={actionBusy || busy}
                    onClick={() => void beginAuthorization(account.id)}
                    type="button"
                  >
                    {t("common:actions.reauthenticate")}
                  </button>
                  <button
                    className="button"
                    disabled={actionBusy || busy}
                    onClick={() =>
                      void run(`toggle:${account.id}`, async () => {
                        await window.codexSwitcher.setAccountEnabled(account.id, !account.enabled);
                        return {
                          message: account.enabled
                            ? t("renderer:accounts.disabled")
                            : t("renderer:accounts.enabled"),
                          success: true,
                        };
                      })
                    }
                    type="button"
                  >
                    {account.enabled ? t("common:actions.disable") : t("common:actions.enable")}
                  </button>
                  <button
                    className="button button--danger"
                    disabled={actionBusy || busy}
                    onClick={() => {
                      if (
                        !window.confirm(
                          t("renderer:accounts.removeConfirm", { email: account.email }),
                        )
                      )
                        return;
                      void run(`remove:${account.id}`, async () => {
                        await window.codexSwitcher.removeAccount(account.id);
                        return { message: t("renderer:accounts.removed"), success: true };
                      });
                    }}
                    type="button"
                  >
                    {t("common:actions.remove")}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
