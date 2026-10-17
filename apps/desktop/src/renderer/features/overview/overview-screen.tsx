import { useCallback, useEffect, useRef, useState } from "react";

import { effectiveQuotaRemainingPercent } from "@codex-switcher/core";
import type {
  AccountDto,
  AppStatusResponse,
  IntegrationModeStatusResponse,
  IntegrationStatusResponse,
  RoutingStatusResponse,
} from "@codex-switcher/shared-ipc";

import { ActivityIndicator, LoadingState } from "../../components/activity-indicator.js";
import { NativeAccountImportBanner } from "../../components/native-account-import-banner.js";
import { NativeCredentialConflictBanner } from "../../components/native-credential-conflict-banner.js";
import { notifyAppSummaryChanged } from "../../app-summary-events.js";
import { useAppLocalization } from "../../localization.js";
import { ROUTING_STRATEGY_TITLE_KEYS } from "../routing/automatic-routing-settings.js";
import { useQuotaClock } from "../quota/use-quota-clock.js";
import {
  hasBlockingAccountIssue,
  isImportedCredentialAccount,
  OverviewAccountRow,
  planLabel,
} from "./account-row.js";
import {
  DEFAULT_OVERVIEW_ACCOUNT_SORT,
  isOverviewAccountSort,
  nextOverviewAccountSort,
  overviewAccountSortColumn,
  overviewAccountSortDirection,
  sortOverviewAccounts,
  type OverviewAccountSort,
  type OverviewAccountSortColumn,
} from "./account-sort.js";
import { SetupGuide } from "./setup-guide.js";

const OVERVIEW_ACCOUNT_SORT_STORAGE_KEY = "codex-switcher.overview-account-sort";

function storedAccountSort(): OverviewAccountSort {
  try {
    const stored = window.localStorage.getItem(OVERVIEW_ACCOUNT_SORT_STORAGE_KEY);
    return isOverviewAccountSort(stored) ? stored : DEFAULT_OVERVIEW_ACCOUNT_SORT;
  } catch {
    return DEFAULT_OVERVIEW_ACCOUNT_SORT;
  }
}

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

type ActiveAccountRemovalState = {
  readonly accountId: string;
  readonly replacementAccountId: string | null;
  readonly automaticSelectionError: "unavailable" | "failed" | null;
};

export function OverviewScreen({
  setupGuideFirstLaunch = false,
  setupGuideExpanded,
  onSetupGuideExpandedChange,
}: {
  readonly setupGuideFirstLaunch?: boolean;
  readonly setupGuideExpanded?: boolean;
  readonly onSetupGuideExpandedChange?: (expanded: boolean) => void;
} = {}) {
  const { locale, t } = useAppLocalization();
  const now = useQuotaClock();
  const [localSetupGuideExpanded, setLocalSetupGuideExpanded] = useState(setupGuideFirstLaunch);
  const [accounts, setAccounts] = useState<readonly AccountDto[]>([]);
  const [appStatus, setAppStatus] = useState<AppStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [authorization, setAuthorization] = useState<AuthorizationState | null>(null);
  const [activeAccountRemoval, setActiveAccountRemoval] =
    useState<ActiveAccountRemovalState | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [integrationMode, setIntegrationMode] = useState<IntegrationModeStatusResponse | null>(
    null,
  );
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatusResponse | null>(
    null,
  );
  const [routing, setRouting] = useState<RoutingStatusResponse | null>(null);
  const [accountSort, setAccountSort] = useState<OverviewAccountSort>(storedAccountSort);
  const routingReadRevision = useRef(0);
  // Account lists and individual quota replies share one local ordering fence.
  // IPC DTOs have no repository revision, so an older response must not replace
  // a newer observation (especially a newly confirmed Attention state).
  const accountsReadRevision = useRef(0);
  const scheduleAccountsRefresh = useRef<() => void>(() => undefined);

  const loadAccounts = useCallback(async () => {
    const revision = ++accountsReadRevision.current;
    const response = await window.codexSwitcher.listAccounts();
    if (revision === accountsReadRevision.current) setAccounts(response.accounts);
  }, []);

  useEffect(() => {
    let active = true;
    const accountRevision = ++accountsReadRevision.current;
    void window.codexSwitcher
      .listAccounts()
      .then((response) => {
        if (active && accountRevision === accountsReadRevision.current)
          setAccounts(response.accounts);
      })
      .catch(() => {
        if (active) setNotice({ kind: "error", text: t("renderer:accounts.loadError") });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    const routingRevision = ++routingReadRevision.current;
    void Promise.all([
      window.codexSwitcher.getAppStatus(),
      window.codexSwitcher.getIntegrationMode(),
      window.codexSwitcher.getIntegrationStatus(),
      window.codexSwitcher.getRoutingStatus(),
    ])
      .then(([statusResponse, modeResponse, integrationResponse, routingResponse]) => {
        if (!active) return;
        setAppStatus(statusResponse);
        setIntegrationMode(modeResponse);
        setIntegrationStatus(integrationResponse);
        if (routingRevision === routingReadRevision.current) setRouting(routingResponse);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setSummaryLoading(false);
      });
    return () => {
      active = false;
      accountsReadRevision.current += 1;
    };
  }, [t]);

  useEffect(() => {
    let active = true;
    let refreshInFlight = false;
    let summaryTimer: ReturnType<typeof setTimeout> | null = null;
    const attemptedAt = new Map<string, number>();
    const scheduleSummaryChanged = () => {
      if (!active || summaryTimer !== null) return;
      summaryTimer = setTimeout(() => {
        summaryTimer = null;
        if (active) notifyAppSummaryChanged();
      }, 100);
    };
    const refreshObservedNativeAccount = async () => {
      if (refreshInFlight) return;
      refreshInFlight = true;
      try {
        // Reading native mode first synchronizes a token rotated by Codex back
        // into the encrypted vault before a quota probe uses it.
        const routingRevision = ++routingReadRevision.current;
        void window.codexSwitcher
          .getRoutingStatus()
          .then((response) => {
            if (active && routingRevision === routingReadRevision.current) setRouting(response);
          })
          .catch(() => undefined);
        const accountRevision = ++accountsReadRevision.current;
        const modeRead = window.codexSwitcher.getIntegrationMode();
        const accountRead = window.codexSwitcher.listAccounts().then((response) => {
          // Show the cached list immediately; only provider probes must wait
          // for native credential reconciliation to finish.
          if (active && accountRevision === accountsReadRevision.current) {
            setAccounts(response.accounts);
          }
          return response;
        });
        const [modeResult, accountResult] = await Promise.allSettled([modeRead, accountRead]);
        if (!active) return;
        if (accountRevision !== accountsReadRevision.current) return;
        // Native credential reconciliation is necessary for a safe probe, but
        // routing diagnostics are not. A failed mode read keeps cached data.
        if (modeResult.status !== "fulfilled" || accountResult.status !== "fulfilled") return;
        setIntegrationMode(modeResult.value);

        const isStaleEligible = (account: AccountDto) => {
          const previousAttempt = attemptedAt.get(account.id) ?? Number.NEGATIVE_INFINITY;
          return (
            account.enabled &&
            !hasBlockingAccountIssue(account) &&
            account.quota?.assessment !== "fresh" &&
            Date.now() - previousAttempt >= 60_000
          );
        };
        let candidates = accountResult.value.accounts;
        let candidatesRevision = accountRevision;
        const visited = new Set<string>();
        const batchLimit = candidates.length;
        let reconciliationBudget = batchLimit;
        const reconcileCandidates = async () => {
          // Concurrent observations may supersede a list while it is in flight.
          // Reconcile at most once per original account across this whole batch,
          // so continuous invalidations cannot produce an unbounded read loop.
          while (active && reconciliationBudget > 0) {
            reconciliationBudget -= 1;
            const revision = ++accountsReadRevision.current;
            try {
              const latest = await window.codexSwitcher.listAccounts();
              if (!active) return false;
              if (revision !== accountsReadRevision.current) continue;
              candidates = latest.accounts;
              candidatesRevision = revision;
              setAccounts(latest.accounts);
              return true;
            } catch {
              return false;
            }
          }
          return false;
        };
        // Submit one account at a time instead of flooding the bounded main
        // process queue. Each account is visited at most once per focus batch,
        // even when a refused/cancelled attempt does not warrant a cooldown.
        for (let index = 0; index < batchLimit; index += 1) {
          if (!active) return;
          if (
            candidatesRevision !== accountsReadRevision.current &&
            !(await reconcileCandidates())
          ) {
            scheduleAccountsRefresh.current();
            return;
          }
          const account = candidates.find(
            (entry) => !visited.has(entry.id) && isStaleEligible(entry),
          );
          if (account === undefined) return;
          visited.add(account.id);
          try {
            const quotaRevision = accountsReadRevision.current;
            const response = await window.codexSwitcher.refreshQuota(account.id, "window-focus");
            if (!active) return;
            if (response.result !== "queue-full" && response.result !== "cancelled") {
              attemptedAt.set(account.id, Date.now());
            }
            if (quotaRevision !== accountsReadRevision.current) {
              // A later list/read may already contain a newer quota or a new
              // authentication failure. Reconcile rather than merging this row.
              if (!(await reconcileCandidates())) {
                scheduleAccountsRefresh.current();
                return;
              }
              continue;
            }
            accountsReadRevision.current += 1;
            candidatesRevision = accountsReadRevision.current;
            setAccounts((current) =>
              current.map((entry) => (entry.id === response.account.id ? response.account : entry)),
            );
            scheduleSummaryChanged();
          } catch {
            // An IPC failure does not establish that a probe was admitted.
            // Keep other accounts progressing and allow a later focus to retry.
          }
        }
      } catch {
        // Cached account data remains visible when background revalidation fails.
      } finally {
        refreshInFlight = false;
      }
    };
    const onFocus = () => void refreshObservedNativeAccount();
    void refreshObservedNativeAccount();
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      if (summaryTimer !== null) clearTimeout(summaryTimer);
    };
  }, []);

  useEffect(() => {
    let active = true;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const refreshRoutingReadModel = async () => {
      const routingRevision = ++routingReadRevision.current;
      void window.codexSwitcher
        .getRoutingStatus()
        .then((response) => {
          if (active && routingRevision === routingReadRevision.current) setRouting(response);
        })
        .catch(() => undefined);
      try {
        // A routed quota observation is published immediately before the
        // selector commits its accepted account. Debouncing keeps both reads
        // on the same post-commit snapshot and coalesces streaming updates.
        const accountRevision = ++accountsReadRevision.current;
        const accountResponse = await window.codexSwitcher.listAccounts();
        if (!active || accountRevision !== accountsReadRevision.current) return;
        setAccounts(accountResponse.accounts);
      } catch {
        // The existing read model remains valid until the next invalidation or focus refresh.
      }
    };

    const scheduleRefresh = () => {
      if (!active || refreshTimer !== null) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshRoutingReadModel();
      }, 100);
    };

    scheduleAccountsRefresh.current = scheduleRefresh;
    const unsubscribeUsage = window.codexSwitcher.onUsageChanged(scheduleRefresh);
    return () => {
      active = false;
      routingReadRevision.current += 1;
      accountsReadRevision.current += 1;
      scheduleAccountsRefresh.current = () => undefined;
      unsubscribeUsage();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
    };
  }, []);

  const run = async (
    key: string,
    operation: () => Promise<ActionResult | undefined>,
    reloadAccounts = true,
  ) => {
    setPending(key);
    setNotice(null);
    try {
      const result = await operation();
      if (reloadAccounts) {
        await loadAccounts();
        notifyAppSummaryChanged();
      }
      if (result !== undefined) {
        setNotice({
          kind: result.success ? "success" : "error",
          text: result.message,
        });
      }
    } catch {
      if (/^(?:native|rotate|test|toggle|remove):/u.test(key)) {
        const guard = await window.codexSwitcher.getNativeSwitchGuardStatus().catch(() => null);
        const guardMessage =
          guard?.state === "refresh-draining"
            ? t("renderer:app.nativeSwitchGuard.refreshDraining")
            : guard?.state === "switching"
              ? t("renderer:app.nativeSwitchGuard.switching")
              : guard?.state === "ownership-unverified"
                ? t("renderer:app.nativeSwitchGuard.ownershipUnverified")
                : guard?.state === "interface-account-unset"
                  ? t("renderer:app.nativeSwitchGuard.interfaceAccountUnset")
                  : null;
        setNotice({ kind: "error", text: guardMessage ?? t("renderer:accounts.loadError") });
      } else {
        setNotice({ kind: "error", text: t("renderer:accounts.loadError") });
      }
    } finally {
      setPending(null);
    }
  };

  const beginAuthorization = async (targetAccountId?: string) => {
    setPending(
      targetAccountId === undefined ? "authorization:start" : `authorization:${targetAccountId}`,
    );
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
        await loadAccounts();
        notifyAppSummaryChanged();
        if (status.state === "completed") {
          setNotice({
            kind: "success",
            text:
              status.result?.kind === "updated"
                ? t("renderer:accounts.authorizationUpdated")
                : t("renderer:accounts.added"),
          });
        } else if (status.state === "cancelled") {
          setNotice({ kind: "success", text: t("renderer:accounts.authorizationCancelled") });
        } else {
          setNotice({
            kind: "error",
            text:
              status.errorCode === "AUTHORIZATION_NATIVE_SYNC_FAILED"
                ? t("renderer:accounts.authorizationNativeSyncFailed")
                : t("renderer:accounts.authorizationFailed"),
          });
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
  }, [authorization, loadAccounts, t]);

  const copyAuthorizationUrl = async () => {
    if (authorization === null) return;
    setPending("authorization:copy");
    try {
      await window.codexSwitcher.copyAuthorizationUrl(authorization.flowId);
      setNotice({ kind: "success", text: t("renderer:accounts.authorizationUrlCopied") });
    } catch {
      setNotice({ kind: "error", text: t("renderer:accounts.authorizationCopyFailed") });
    } finally {
      setPending(null);
    }
  };

  const cancelAuthorization = async () => {
    if (authorization === null) return;
    setPending("authorization:cancel");
    try {
      await window.codexSwitcher.cancelAuthorization(authorization.flowId);
      setAuthorization(null);
      setNotice({ kind: "success", text: t("renderer:accounts.authorizationCancelled") });
    } catch {
      setNotice({ kind: "error", text: t("renderer:accounts.authorizationCancelFailed") });
    } finally {
      setPending(null);
    }
  };

  const importNativeAccount = async () => {
    setPending("import-native-account");
    setNotice(null);
    try {
      const result = await window.codexSwitcher.importNativeAccount();
      setIntegrationMode(result.status);
      await loadAccounts();
      notifyAppSummaryChanged();
      setNotice({
        kind: result.errorCode === null ? "success" : "error",
        text:
          result.errorCode === null
            ? t("renderer:integration.mode.importSucceeded")
            : t("renderer:integration.mode.importFailed"),
      });
    } catch {
      setNotice({ kind: "error", text: t("renderer:integration.mode.importFailed") });
    } finally {
      setPending(null);
    }
  };

  const resolveNativeConflict = async (choice: "codex" | "saved") => {
    const conflict = integrationMode?.credentialConflict;
    if (conflict === null || conflict === undefined) return;
    setPending(`native-conflict:${choice}`);
    setNotice(null);
    try {
      const result = await window.codexSwitcher.resolveNativeCredentialConflict({
        accountId: conflict.accountId,
        observedAuthSha256: conflict.observedAuthSha256,
        savedCredentialSha256: conflict.savedCredentialSha256,
        choice,
      });
      setIntegrationMode(result.status);
      await loadAccounts();
      notifyAppSummaryChanged();
      setNotice({
        kind: result.errorCode === null ? "success" : "error",
        text: t(
          result.errorCode === null
            ? "renderer:integration.mode.credentialConflictResolved"
            : "renderer:integration.mode.credentialConflictFailed",
        ),
      });
    } catch {
      setNotice({ kind: "error", text: t("renderer:integration.mode.credentialConflictFailed") });
    } finally {
      setPending(null);
    }
  };

  const importCredentialFile = async () => {
    setPending("credential-import");
    setNotice(null);
    try {
      const result = await window.codexSwitcher.importCredentialFile();
      if (result.result === "cancelled") return;
      await loadAccounts();
      notifyAppSummaryChanged();
      setNotice({
        kind:
          result.result === "failed" ||
          (result.blockedNative ?? 0) > 0 ||
          (result.blockedNativeUnavailable ?? 0) > 0
            ? "error"
            : "success",
        text:
          (result.blockedNativeUnavailable ?? 0) > 0
            ? t("renderer:accounts.credentialImportNativeStatusBlocked", {
                blocked: result.blockedNativeUnavailable,
                failed: result.failed,
                imported: result.imported + result.updated,
              })
            : (result.blockedNative ?? 0) > 0
              ? t("renderer:accounts.credentialImportNativeBlocked", {
                  blocked: result.blockedNative,
                  failed: result.failed,
                  imported: result.imported + result.updated,
                })
              : result.result === "conflict"
                ? t("renderer:accounts.credentialImportConflict", { count: result.conflicts })
                : result.result === "failed"
                  ? t("renderer:accounts.credentialImportFailed")
                  : result.result === "partial"
                    ? t("renderer:accounts.credentialImportPartial", { failed: result.failed })
                    : t("renderer:accounts.credentialImportSucceeded", {
                        count: result.imported + result.updated,
                      }),
      });
    } catch {
      setNotice({ kind: "error", text: t("renderer:accounts.credentialImportFailed") });
    } finally {
      setPending(null);
    }
  };

  const restartAutomaticCodex = () =>
    void run(
      "restart-automatic-codex",
      async () => {
        const result = await window.codexSwitcher.restartCodex(false);
        const [statusResponse, modeResponse, integrationResponse] = await Promise.all([
          window.codexSwitcher.getAppStatus(),
          window.codexSwitcher.getIntegrationMode(),
          window.codexSwitcher.getIntegrationStatus(),
        ]);
        setAppStatus(statusResponse);
        setIntegrationMode(modeResponse);
        setIntegrationStatus(integrationResponse);
        if (result.outcome === "restarted" || result.outcome === "started") {
          return {
            message: t("renderer:integration.restartSucceeded"),
            success: true,
          };
        }
        const message =
          result.outcome === "switcher-dependent"
            ? t("renderer:integration.restartDependent")
            : result.outcome === "not-found"
              ? t("renderer:integration.restartNotFound")
              : result.outcome === "ambiguous"
                ? t("renderer:integration.restartAmbiguous")
                : result.outcome === "unsupported"
                  ? t("renderer:integration.restartUnavailable")
                  : result.outcome === "busy"
                    ? t("renderer:integration.restartBusy")
                    : result.outcome === "quit-failed" || result.outcome === "quit-timeout"
                      ? t("renderer:integration.restartQuitFailed")
                      : result.outcome === "codex-cli-running"
                        ? t("renderer:integration.restartCliRunning")
                        : result.outcome === "stopped-action-failed"
                          ? t("renderer:integration.restartStoppedActionFailed")
                          : result.outcome === "launch-failed" ||
                              result.outcome === "launch-timeout"
                            ? t("renderer:integration.restartLaunchFailed")
                            : t("renderer:integration.restartCheckFailed");
        return { message, success: false };
      },
      false,
    );

  const busy = pending !== null || authorization !== null;
  const enabledCount = accounts.filter((account) => account.enabled).length;
  const attentionAccounts = sortOverviewAccounts(
    accounts.filter(
      (account) => !isImportedCredentialAccount(account) && hasBlockingAccountIssue(account),
    ),
    accountSort,
    locale.formatLocale,
  );
  const availableAccounts = sortOverviewAccounts(
    accounts.filter(
      (account) => !isImportedCredentialAccount(account) && !hasBlockingAccountIssue(account),
    ),
    accountSort,
    locale.formatLocale,
  );
  const importedAccounts = sortOverviewAccounts(
    accounts.filter(isImportedCredentialAccount),
    accountSort,
    locale.formatLocale,
  );
  const hasEnabledAccounts = enabledCount > 0;
  const automaticMode = integrationMode?.mode === "automatic-router";
  const automaticConnected =
    automaticMode &&
    integrationStatus?.code === "connected-and-healthy" &&
    integrationStatus.managed &&
    integrationStatus.bound &&
    integrationStatus.router === "healthy";
  const pinnedAccount = accounts.find((account) => account.id === routing?.globalPinAccountId);
  const activeRoutingAccount = accounts.find((account) => account.id === routing?.activeAccountId);
  const routerOnline = appStatus?.router.state === "running";
  const integrationHealthy =
    integrationMode?.mode === "native-manual"
      ? integrationMode.available &&
        integrationMode.errorCode === null &&
        integrationMode.activeAccountId !== null
      : integrationStatus?.code === "connected-and-healthy";
  const unmanagedNativeAccount =
    integrationMode?.mode === "native-manual" &&
    integrationMode.observedAccount?.state === "unmanaged"
      ? integrationMode.observedAccount
      : null;
  const activeAccountRemovalAccount =
    activeAccountRemoval === null
      ? null
      : (accounts.find((account) => account.id === activeAccountRemoval.accountId) ?? null);
  const replacementAccounts =
    activeAccountRemoval === null
      ? []
      : accounts
          .filter(
            (account) =>
              account.id !== activeAccountRemoval.accountId &&
              account.enabled &&
              !hasBlockingAccountIssue(account),
          )
          .sort(
            (left, right) =>
              (effectiveQuotaRemainingPercent(right.quota?.windows) ?? -1) -
              (effectiveQuotaRemainingPercent(left.quota?.windows) ?? -1),
          );
  const beginActiveAccountRemoval = (accountId: string) => {
    const replacement = accounts
      .filter(
        (account) =>
          account.id !== accountId && account.enabled && !hasBlockingAccountIssue(account),
      )
      .sort(
        (left, right) =>
          (effectiveQuotaRemainingPercent(right.quota?.windows) ?? -1) -
          (effectiveQuotaRemainingPercent(left.quota?.windows) ?? -1),
      )[0];
    setActiveAccountRemoval({
      accountId,
      replacementAccountId: replacement?.id ?? null,
      automaticSelectionError: null,
    });
  };
  const chooseAccountReplacementAutomatically = async () => {
    if (activeAccountRemoval === null || busy) return;
    const removalAccountId = activeAccountRemoval.accountId;
    setActiveAccountRemoval((current) =>
      current?.accountId === removalAccountId
        ? { ...current, automaticSelectionError: null }
        : current,
    );
    await run(
      `replacement:${removalAccountId}`,
      async () => {
        try {
          const result =
            await window.codexSwitcher.suggestActiveAccountReplacement(removalAccountId);
          const available = replacementAccounts.some(
            (account) => account.id === result.replacementAccountId,
          );
          setActiveAccountRemoval((current) =>
            current?.accountId === removalAccountId
              ? {
                  ...current,
                  replacementAccountId: available
                    ? result.replacementAccountId
                    : current.replacementAccountId,
                  automaticSelectionError: available ? null : "unavailable",
                }
              : current,
          );
        } catch {
          setActiveAccountRemoval((current) =>
            current?.accountId === removalAccountId
              ? { ...current, automaticSelectionError: "failed" }
              : current,
          );
        }
        return undefined;
      },
      false,
    );
  };
  const guideExpanded = setupGuideExpanded ?? localSetupGuideExpanded;
  const updateGuideExpanded = onSetupGuideExpandedChange ?? setLocalSetupGuideExpanded;
  const setupGuide = (
    <SetupGuide
      expanded={guideExpanded}
      onExpandedChange={updateGuideExpanded}
      onShowAccounts={() =>
        document
          .getElementById("overview-accounts")
          ?.scrollIntoView({ behavior: "smooth", block: "start" })
      }
    />
  );
  const updateAccountSort = (column: OverviewAccountSortColumn) => {
    const value = nextOverviewAccountSort(accountSort, column);
    setAccountSort(value);
    try {
      window.localStorage.setItem(OVERVIEW_ACCOUNT_SORT_STORAGE_KEY, value);
    } catch {
      // Sorting remains available for this session when renderer storage is unavailable.
    }
  };
  const activeSortColumn = overviewAccountSortColumn(accountSort);
  const activeSortDirection = overviewAccountSortDirection(accountSort);
  const sortableColumns = [
    ["name", t("renderer:accounts.table.column.account")],
    ["subscription", t("renderer:accounts.table.column.subscription")],
    ["quota", t("renderer:accounts.table.column.quota")],
    ["reset", t("renderer:accounts.table.column.reset")],
    ["added", t("renderer:accounts.table.column.added")],
  ] as const;
  const accountTableHead = (
    <div className="overview-account-table__head">
      {sortableColumns.map(([column, label]) => {
        const active = activeSortColumn === column;
        return (
          <div
            aria-sort={
              active ? (activeSortDirection === "asc" ? "ascending" : "descending") : "none"
            }
            key={column}
            role="columnheader"
          >
            <button
              aria-label={t("renderer:accounts.table.sortBy", { column: label })}
              className={`account-table-sort${active ? " account-table-sort--active" : ""}`}
              onClick={() => updateAccountSort(column)}
              type="button"
            >
              <span>{label}</span>
              <span aria-hidden="true" className="account-table-sort__indicator">
                {active ? (activeSortDirection === "asc" ? "↑" : "↓") : "↕"}
              </span>
            </button>
          </div>
        );
      })}
      <span className="overview-account-table__actions-heading">
        {t("renderer:accounts.table.column.actions")}
      </span>
    </div>
  );
  const renderAccountRow = (account: AccountDto) => (
    <OverviewAccountRow
      now={now}
      account={account}
      automaticConnected={automaticConnected}
      automaticMode={automaticMode}
      busy={busy}
      integrationMode={integrationMode}
      key={account.id}
      pending={pending}
      routing={routing}
      onCopyEmail={() =>
        void run(
          `copy-email:${account.id}`,
          async () => {
            await window.codexSwitcher.copyAccountEmail(account.id);
            return {
              message: t("renderer:accounts.emailCopied"),
              success: true,
            };
          },
          false,
        )
      }
      onLoadInsights={() => window.codexSwitcher.getAccountInsights(account.id)}
      onPin={() =>
        void run(`routing:${account.id}`, async () => {
          setRouting(await window.codexSwitcher.setGlobalPin(account.id));
          return {
            message: t("renderer:accounts.routing.accountPinned"),
            success: true,
          };
        })
      }
      onPriority={(routingPriority) =>
        void run(`priority:${account.id}`, async () => {
          await window.codexSwitcher.setAccountRoutingPriority(account.id, routingPriority);
          return {
            message: t("renderer:accounts.priority.updated"),
            success: true,
          };
        })
      }
      onUseNative={() =>
        void run(`native:${account.id}`, async () => {
          const result = await window.codexSwitcher.activateNativeAccount(account.id);
          setIntegrationMode(result.status);
          return {
            message:
              result.errorCode === null
                ? t("renderer:integration.mode.changed")
                : result.errorCode === "background-work-timeout"
                  ? t("renderer:integration.mode.backgroundWorkTimeout")
                  : t("renderer:integration.mode.operationFailed"),
            success: result.errorCode === null,
          };
        })
      }
      onResetQuota={() =>
        void run(`reset:${account.id}`, async () => {
          const result = await window.codexSwitcher.consumeQuotaReset(account.id);
          if (result.outcome === "reset" || result.outcome === "already-redeemed") {
            // The reset endpoint and the quota read model can settle independently.
            // Keep the reset action pending until a follow-up read has completed so
            // the next account-list render does not reuse the pre-reset snapshot.
            await window.codexSwitcher.refreshQuota(account.id);
            return {
              message: t("renderer:accounts.quotaResetApplied"),
              success: true,
            };
          }
          return {
            message: t("renderer:accounts.quotaResetUnavailable"),
            success: false,
          };
        })
      }
      onRefreshQuota={() =>
        void run(`quota:${account.id}`, async () => {
          const result = await window.codexSwitcher.refreshQuota(account.id);
          return result.result === "refreshed"
            ? { message: t("renderer:accounts.quotaRefreshed"), success: true }
            : {
                message: t("renderer:accounts.quotaRefreshFailed"),
                success: false,
              };
        })
      }
      {...(account.credentialSource === undefined
        ? {}
        : {
            onRotateTokens: () =>
              void run(`rotate:${account.id}`, async () => {
                const result = await window.codexSwitcher.rotateAccountTokens(account.id);
                return result.result === "rotated"
                  ? { message: t("renderer:accounts.tokenRotationSucceeded"), success: true }
                  : result.result === "reauth-required"
                    ? { message: t("renderer:accounts.tokenRotationReauth"), success: false }
                    : { message: t("renderer:accounts.tokenRotationFailed"), success: false };
              }),
          })}
      onTest={() =>
        void run(`test:${account.id}`, async () => {
          const result = await window.codexSwitcher.testAccount(account.id);
          return result.result === "refreshed"
            ? { message: t("renderer:accounts.testPassed"), success: true }
            : { message: t("renderer:accounts.testFailed"), success: false };
        })
      }
      onReauthenticate={() => void beginAuthorization(account.id)}
      onToggle={() =>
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
      onRemove={() =>
        void run(`remove:${account.id}`, async () => {
          await window.codexSwitcher.removeAccount(account.id);
          return { message: t("renderer:accounts.removed"), success: true };
        })
      }
      onRemoveActive={() => beginActiveAccountRemoval(account.id)}
    />
  );

  return (
    <div className="overview-panel">
      {setupGuideFirstLaunch ? setupGuide : null}

      <section
        className="summary-grid overview-summary"
        aria-label={t("renderer:dashboard.currentStatus")}
      >
        <article aria-busy={loading} className="summary-card">
          <span className="summary-card__label">{t("renderer:dashboard.accounts")}</span>
          <strong>{loading ? <ActivityIndicator size="medium" /> : accounts.length}</strong>
          <span className="summary-card__detail">
            {accounts.length === 0
              ? t("renderer:dashboard.noneConnected")
              : t("renderer:dashboard.enabledCount", { count: enabledCount })}
          </span>
        </article>
        <article aria-busy={summaryLoading} className="summary-card">
          <span className="summary-card__label">{t("renderer:dashboard.integrationMode")}</span>
          <strong className={`status-value status-value--${integrationHealthy ? "ready" : "idle"}`}>
            {summaryLoading ? (
              <ActivityIndicator size="medium" />
            ) : integrationMode === null ? (
              t("common:status.unavailable")
            ) : (
              t(`renderer:app.integrationMode.${integrationMode.mode}`)
            )}
          </strong>
          <span className="summary-card__detail">
            {integrationMode === null
              ? t("common:status.notChecked")
              : integrationHealthy
                ? t("common:status.healthy")
                : t("common:status.notConnected")}
          </span>
        </article>
        <article aria-busy={summaryLoading} className="summary-card">
          <span className="summary-card__label">{t("renderer:dashboard.localRouter")}</span>
          <strong className={`status-value status-value--${routerOnline ? "ready" : "idle"}`}>
            {summaryLoading ? (
              <ActivityIndicator size="medium" />
            ) : appStatus === null ? (
              t("common:status.unavailable")
            ) : routerOnline ? (
              t("common:status.online")
            ) : (
              t("common:status.offline")
            )}
          </strong>
          <span className="summary-card__detail">
            {appStatus === null
              ? t("common:status.notChecked")
              : routerOnline
                ? t("renderer:dashboard.loopbackReady")
                : t("renderer:dashboard.waitingToStart")}
          </span>
        </article>
      </section>

      <section
        className={`accounts-panel${loading ? " accounts-panel--loading" : ""}`}
        id="overview-accounts"
        aria-labelledby="accounts-list-title"
      >
        {loading ? (
          <LoadingState>{t("renderer:accounts.loading")}</LoadingState>
        ) : (
          <>
            <div className="accounts-toolbar">
              <div>
                <p className="section-kicker">{t("renderer:accounts.pool")}</p>
                <h2 id="accounts-list-title">{t("renderer:accounts.title")}</h2>
                <p>{t("renderer:accounts.privacy")}</p>
              </div>
              <div className="accounts-toolbar__actions">
                <button
                  aria-busy={pending === "authorization:start"}
                  className="button button--primary"
                  disabled={busy}
                  onClick={() => void beginAuthorization()}
                  type="button"
                >
                  {pending === "authorization:start" ? <ActivityIndicator /> : null}
                  {pending === "authorization:start"
                    ? t("renderer:accounts.startingAuthorization")
                    : t("common:actions.addAccount")}
                </button>
                <button
                  aria-busy={pending === "credential-import"}
                  className="button"
                  disabled={busy}
                  onClick={() => void importCredentialFile()}
                  type="button"
                >
                  {pending === "credential-import" ? <ActivityIndicator /> : null}
                  {t("renderer:accounts.credentialImportButton")}
                </button>
                <button
                  aria-busy={pending === "quota:all"}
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
                  {pending === "quota:all" ? <ActivityIndicator /> : null}
                  {pending === "quota:all"
                    ? t("renderer:accounts.refreshingAllQuotas")
                    : t("renderer:accounts.refreshAllQuotas")}
                </button>
              </div>
            </div>

            {unmanagedNativeAccount === null ? null : (
              <NativeAccountImportBanner
                account={unmanagedNativeAccount}
                disabled={busy}
                importing={pending === "import-native-account"}
                onImport={() => void importNativeAccount()}
              />
            )}
            {integrationMode?.credentialConflict === null ||
            integrationMode?.credentialConflict === undefined ? null : (
              <NativeCredentialConflictBanner
                conflict={integrationMode.credentialConflict}
                disabled={busy}
                pending={
                  pending === "native-conflict:codex"
                    ? "codex"
                    : pending === "native-conflict:saved"
                      ? "saved"
                      : null
                }
                onResolve={(choice) => void resolveNativeConflict(choice)}
              />
            )}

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
                  <LoadingState compact>{t("renderer:accounts.authorizationWaiting")}</LoadingState>
                </div>
                <label className="authorization-url">
                  <span>{t("renderer:accounts.authorizationUrlLabel")}</span>
                  <input readOnly value={authorization.authorizationUrl} />
                </label>
                <div className="authorization-actions">
                  <button
                    aria-busy={pending === "authorization:copy"}
                    className="button"
                    disabled={pending !== null}
                    onClick={() => void copyAuthorizationUrl()}
                    type="button"
                  >
                    {pending === "authorization:copy" ? <ActivityIndicator /> : null}
                    {t("renderer:accounts.copyAuthorizationUrl")}
                  </button>
                  <button
                    aria-busy={pending === "authorization:cancel"}
                    className="button button--danger"
                    disabled={pending !== null}
                    onClick={() => void cancelAuthorization()}
                    type="button"
                  >
                    {pending === "authorization:cancel" ? <ActivityIndicator /> : null}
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

            {!automaticMode ||
            accounts.length === 0 ||
            routing === null ||
            integrationStatus === null ? null : (
              <section
                className={`accounts-routing-state${
                  automaticConnected
                    ? routing.globalPinAccountId === null
                      ? " accounts-routing-state--active"
                      : " accounts-routing-state--pinned"
                    : " accounts-routing-state--inactive"
                }`}
                aria-labelledby="accounts-routing-title"
              >
                <div>
                  <p className="section-kicker">{t("renderer:accounts.routing.kicker")}</p>
                  <h3 id="accounts-routing-title">
                    {!automaticConnected
                      ? t("renderer:accounts.routing.disconnectedTitle")
                      : routing.globalPinAccountId !== null
                        ? t("renderer:accounts.routing.pinnedTitle", {
                            account:
                              pinnedAccount?.displayName ??
                              pinnedAccount?.email ??
                              t("renderer:accounts.routing.unknownAccount"),
                          })
                        : t("renderer:accounts.routing.automaticTitle")}
                  </h3>
                  <p>
                    {!automaticConnected
                      ? t("renderer:accounts.routing.disconnectedDescription")
                      : routing.globalPinAccountId !== null
                        ? t("renderer:accounts.routing.pinnedDescription")
                        : t("renderer:accounts.routing.automaticDescription", {
                            strategy: t(ROUTING_STRATEGY_TITLE_KEYS[routing.automaticStrategy]),
                            account:
                              activeRoutingAccount?.displayName ??
                              activeRoutingAccount?.email ??
                              t("renderer:accounts.routing.awaitingFirstRequest"),
                          })}
                  </p>
                  {automaticConnected ? (
                    <small className="accounts-routing-state__profile-hint">
                      {t("renderer:accounts.routing.nativeProfileHint")}
                    </small>
                  ) : null}
                  {automaticMode ? (
                    <small className="accounts-routing-state__profile-hint">
                      {t("renderer:integration.restartWarning")}
                    </small>
                  ) : null}
                </div>
                {automaticMode ? (
                  <div className="accounts-routing-state__actions">
                    <button
                      aria-busy={pending === "restart-automatic-codex"}
                      className="button button--primary"
                      disabled={busy || appStatus?.router.state !== "running"}
                      onClick={restartAutomaticCodex}
                      type="button"
                    >
                      {pending === "restart-automatic-codex" ? <ActivityIndicator /> : null}
                      {pending === "restart-automatic-codex"
                        ? t("renderer:integration.restartingCodex")
                        : t("renderer:integration.restartCodex")}
                    </button>
                    {!automaticConnected ? (
                      <>
                        <a className="button" href="#/integration?mode=automatic-router">
                          {t("renderer:accounts.routing.restoreAutomatic")}
                        </a>
                        <a className="button" href="#/integration?mode=native-manual">
                          {t("renderer:accounts.routing.openNativeManual")}
                        </a>
                      </>
                    ) : routing.globalPinAccountId !== null ? (
                      <button
                        aria-busy={pending === "routing:clear"}
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void run("routing:clear", async () => {
                            setRouting(await window.codexSwitcher.clearGlobalPin());
                            return {
                              message: t("renderer:accounts.routing.automaticRestored"),
                              success: true,
                            };
                          })
                        }
                        type="button"
                      >
                        {pending === "routing:clear" ? <ActivityIndicator /> : null}
                        {pending === "routing:clear"
                          ? t("renderer:accounts.routing.restoringAutomatic")
                          : t("renderer:accounts.routing.restoreAutomatic")}
                      </button>
                    ) : (
                      <a className="button" href="#/integration">
                        {t("renderer:accounts.routing.configureStrategy")}
                      </a>
                    )}
                  </div>
                ) : !automaticConnected ? (
                  <div className="accounts-routing-state__actions">
                    <a
                      className="button button--primary"
                      href="#/integration?mode=automatic-router"
                    >
                      {t("renderer:accounts.routing.restoreAutomatic")}
                    </a>
                    <a className="button" href="#/integration?mode=native-manual">
                      {t("renderer:accounts.routing.openNativeManual")}
                    </a>
                  </div>
                ) : null}
              </section>
            )}

            {accounts.length === 0 ? (
              <div className="accounts-empty">
                <span className="accounts-empty__icon" aria-hidden="true">
                  +
                </span>
                <h3>{t("renderer:accounts.emptyTitle")}</h3>
                <p>{t("renderer:accounts.emptyDescription")}</p>
                <button
                  aria-busy={pending === "authorization:start"}
                  className="button button--primary"
                  disabled={busy}
                  onClick={() => void beginAuthorization()}
                  type="button"
                >
                  {pending === "authorization:start" ? <ActivityIndicator /> : null}
                  {t("common:actions.addFirstAccount")}
                </button>
              </div>
            ) : (
              <div className="overview-account-groups">
                {attentionAccounts.length === 0 ? null : (
                  <section
                    aria-labelledby="accounts-attention-title"
                    className="overview-account-attention"
                  >
                    <div className="overview-account-attention__heading">
                      <h3 id="accounts-attention-title">
                        {t("renderer:accounts.table.attentionTitle")}
                      </h3>
                      <span>{attentionAccounts.length}</span>
                    </div>
                    <ul className="account-list account-list--attention">
                      {attentionAccounts.map(renderAccountRow)}
                    </ul>
                  </section>
                )}
                {importedAccounts.length === 0 ? null : (
                  <section
                    aria-labelledby="imported-accounts-title"
                    className="imported-accounts-panel"
                  >
                    <div className="imported-accounts-panel__heading">
                      <div>
                        <p className="section-kicker">{t("renderer:accounts.imported.kicker")}</p>
                        <h3 id="imported-accounts-title">
                          {t("renderer:accounts.imported.title")}
                        </h3>
                        <p>{t("renderer:accounts.imported.description")}</p>
                      </div>
                      <span>{importedAccounts.length}</span>
                    </div>
                    {accountTableHead}
                    <ul className="account-list account-list--imported">
                      {importedAccounts.map(renderAccountRow)}
                    </ul>
                  </section>
                )}
                {availableAccounts.length === 0 ? null : (
                  <div aria-label={t("renderer:accounts.title")} className="overview-account-table">
                    {accountTableHead}
                    <ul className="account-list">{availableAccounts.map(renderAccountRow)}</ul>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
      {activeAccountRemovalAccount === null || activeAccountRemoval === null ? null : (
        <div className="modal-backdrop" role="presentation">
          <section
            aria-labelledby="remove-active-account-title"
            aria-modal="true"
            className="confirmation-dialog"
            role="dialog"
          >
            <div>
              <p className="section-kicker">{t("renderer:accounts.removeActiveKicker")}</p>
              <h2 id="remove-active-account-title">
                {t("renderer:accounts.removeActiveTitle", {
                  account:
                    activeAccountRemovalAccount.displayName ?? activeAccountRemovalAccount.email,
                })}
              </h2>
              <p>
                {t(
                  integrationMode?.mode === "automatic-router"
                    ? "renderer:accounts.removeInterfaceDescription"
                    : "renderer:accounts.removeActiveDescription",
                )}
              </p>
            </div>
            <div className="confirmation-dialog__automatic-selection">
              <button
                className="button"
                disabled={busy}
                onClick={() => void chooseAccountReplacementAutomatically()}
                type="button"
                aria-busy={pending === `replacement:${activeAccountRemoval.accountId}`}
              >
                {pending === `replacement:${activeAccountRemoval.accountId}` ? (
                  <ActivityIndicator />
                ) : null}
                {t(
                  pending === `replacement:${activeAccountRemoval.accountId}`
                    ? "renderer:accounts.removeActiveAutomaticWorking"
                    : "renderer:accounts.removeActiveChooseAutomatically",
                )}
              </button>
              <p>{t("renderer:accounts.removeActiveAutomaticDescription")}</p>
              {activeAccountRemoval.automaticSelectionError === null ? null : (
                <p className="confirmation-dialog__selection-error" role="alert">
                  {t(
                    activeAccountRemoval.automaticSelectionError === "unavailable"
                      ? "renderer:accounts.removeActiveAutomaticUnavailable"
                      : "renderer:accounts.removeActiveAutomaticFailed",
                  )}
                </p>
              )}
            </div>
            <fieldset className="confirmation-dialog__choices">
              <legend>{t("renderer:accounts.removeActiveChoiceLegend")}</legend>
              {replacementAccounts.map((account) => {
                const remaining = effectiveQuotaRemainingPercent(account.quota?.windows);
                return (
                  <label className="confirmation-dialog__choice" key={account.id}>
                    <input
                      checked={activeAccountRemoval.replacementAccountId === account.id}
                      disabled={busy}
                      name="active-account-removal"
                      onChange={() =>
                        setActiveAccountRemoval({
                          ...activeAccountRemoval,
                          replacementAccountId: account.id,
                          automaticSelectionError: null,
                        })
                      }
                      type="radio"
                    />
                    <span>
                      <span className="confirmation-dialog__choice-heading">
                        <strong>{account.displayName ?? account.email}</strong>
                        <span className="account-plan-label">
                          {planLabel(account.plan) ??
                            t("renderer:accounts.removeActivePlanUnknown")}
                        </span>
                      </span>
                      <small>
                        {remaining === null
                          ? account.email
                          : t("renderer:accounts.removeActiveReplacementDetail", {
                              email: account.email,
                              percent: remaining,
                            })}
                      </small>
                    </span>
                  </label>
                );
              })}
              {integrationMode?.mode === "native-manual" ? (
                <label className="confirmation-dialog__choice confirmation-dialog__choice--warning">
                  <input
                    checked={activeAccountRemoval.replacementAccountId === null}
                    disabled={busy}
                    name="active-account-removal"
                    onChange={() =>
                      setActiveAccountRemoval({
                        ...activeAccountRemoval,
                        replacementAccountId: null,
                        automaticSelectionError: null,
                      })
                    }
                    type="radio"
                  />
                  <span>
                    <strong>{t("renderer:accounts.removeActiveSignOut")}</strong>
                    <small>{t("renderer:accounts.removeActiveSignOutDescription")}</small>
                  </span>
                </label>
              ) : null}
            </fieldset>
            <div className="confirmation-dialog__actions">
              <button
                className="button"
                disabled={busy}
                onClick={() => setActiveAccountRemoval(null)}
                type="button"
              >
                {t("common:actions.cancel")}
              </button>
              <button
                aria-busy={pending === `remove:${activeAccountRemoval.accountId}`}
                className="button button--danger"
                disabled={
                  busy ||
                  (integrationMode?.mode === "automatic-router" &&
                    activeAccountRemoval.replacementAccountId === null)
                }
                onClick={() =>
                  void run(`remove:${activeAccountRemoval.accountId}`, async () => {
                    const result = await window.codexSwitcher.removeActiveNativeAccount(
                      activeAccountRemoval.accountId,
                      activeAccountRemoval.replacementAccountId,
                    );
                    setIntegrationMode(result.status);
                    if (
                      result.errorCode === null ||
                      result.status.activeAccountId !== activeAccountRemoval.accountId
                    ) {
                      setActiveAccountRemoval(null);
                    }
                    return {
                      message:
                        result.errorCode === null
                          ? t("renderer:accounts.removed")
                          : t("renderer:accounts.removeActiveFailed"),
                      success: result.errorCode === null,
                    };
                  })
                }
                type="button"
              >
                {pending === `remove:${activeAccountRemoval.accountId}` ? (
                  <ActivityIndicator />
                ) : null}
                {pending === `remove:${activeAccountRemoval.accountId}`
                  ? t("renderer:accounts.removeActiveWorking")
                  : t("renderer:accounts.removeActiveConfirm")}
              </button>
            </div>
          </section>
        </div>
      )}
      {setupGuideFirstLaunch ? null : setupGuide}
    </div>
  );
}
