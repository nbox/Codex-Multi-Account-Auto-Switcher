import {
  DEFAULT_MAX_RETRY_ATTEMPTS,
  DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  DEFAULT_RECOVERY_TIMEOUT_MS,
  DEFAULT_RETRY_INTERVAL_MS,
} from "@codex-switcher/core";
import { localeMetadata } from "@codex-switcher/localization";
import type { AccountDto, RendererApi } from "@codex-switcher/shared-ipc";

import { installRendererApi } from "./install-renderer-api.js";

// Public, synthetic data only. This entry point never imports Electron preload or main.
const now = new Date();
const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
const capturedAt = now.toISOString();
const createdAt = new Date(now.getTime() - 14 * 86_400_000).toISOString();
const people = [
  ["Alex Morgan", "alex.morgan@example.com", "plus", 82, 64, 4],
  ["Sofia Chen", "sofia.chen@example.com", "plus", 38, 27, 3],
  ["Daniel Rivera", "daniel.rivera@example.com", "plus", 96, 89, 3],
  ["Emma Wilson", "emma.wilson@example.com", "plus", 0, 12, 2],
  ["Oliver Brooks", "oliver.brooks@example.com", "pro", 91, 76, 5],
  ["Maya Patel", "maya.patel@example.com", "k12", 68, 45, 3],
  ["James Taylor", "james.taylor@example.com", "free", 73, 73, 2],
  ["Nora Garcia", "nora.garcia@example.com", "free", 24, 24, 1],
] as const;

const accounts: AccountDto[] = people.map(
  ([displayName, email, plan, short, weekly, priority], i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    displayName,
    email,
    plan,
    routingPriority: priority,
    enabled: true,
    status: short === 0 ? "quota-exhausted" : "ready",
    createdAt,
    updatedAt: capturedAt,
    lastAuthenticatedAt: createdAt,
    ...(plan === "free" ? {} : { subscriptionActiveUntil: later(22 * 24) }),
    quota: {
      capturedAt,
      staleAfter: later(24),
      assessment: "fresh",
      availability: short === 0 ? "exhausted" : "available",
      windows: (plan === "free"
        ? [["monthly", short, 24 * 18, 30 * 86_400] as const]
        : ([
            ["short", short, 2.5 + i / 4, 18_000],
            ["weekly", weekly, 24 * (3 + i / 4), 604_800],
          ] as const)
      ).map(([kind, remaining, hours, duration]) => ({
        kind,
        state: remaining === 0 ? "exhausted" : "available",
        usedPercent: 100 - remaining,
        remainingPercent: remaining,
        absolute: null,
        resetsAt: later(hours),
        durationSeconds: duration,
        observedAt: capturedAt,
        source: "upstream",
        confidence: "exact",
      })),
    },
  }),
);

const activeAccountId = accounts[0]!.id;
const mode = {
  apiVersion: 1 as const,
  mode: "automatic-router" as const,
  activeAccountId: accounts[1]!.id,
  available: true,
  errorCode: null,
};
const routing = {
  apiVersion: 1 as const,
  mode: "automatic" as const,
  activeAccountId,
  globalPinAccountId: null,
  automaticStrategy: "active-first" as const,
  accountPoolMode: "compatible" as const,
  customAccountIds: [],
  requireModelCompatibility: true,
  retryCapacityErrors: true,
  retryTransientErrors: true,
  maxRetryAttempts: DEFAULT_MAX_RETRY_ATTEMPTS,
  maxRetryAttemptsPerAccount: DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  recoveryTimeoutMs: DEFAULT_RECOVERY_TIMEOUT_MS,
  retryIntervalMs: DEFAULT_RETRY_INTERVAL_MS,
};
const direction = {
  jsonlFilesScanned: 0,
  jsonlFilesMatched: 0,
  jsonlRecordsMatched: 0,
  sqliteDatabasesScanned: 0,
  sqliteDatabasesMatched: 0,
  sqliteRowsMatched: 0,
  methods: [],
};
const api: Partial<RendererApi> = {
  getAppStatus: () =>
    Promise.resolve({
      apiVersion: 1,
      appVersion: "0.1.0",
      platform: "darwin",
      closeToTray: true,
      router: { state: "running", host: "127.0.0.1", port: 1456, errorCode: null },
    }),
  listAccounts: () => Promise.resolve({ apiVersion: 1, accounts }),
  getIntegrationMode: () => Promise.resolve(mode),
  getNativeSwitchGuardStatus: () => Promise.resolve({ apiVersion: 1, state: "ready" }),
  getRoutingStatus: () => Promise.resolve(routing),
  getIntegrationStatus: () =>
    Promise.resolve({
      apiVersion: 1,
      code: "connected-and-healthy",
      managed: true,
      configExists: true,
      bound: true,
      router: "healthy",
      cli: "found",
      restartRequired: false,
    }),
  getSessionHistoryStatus: () =>
    Promise.resolve({
      apiVersion: 1,
      repairRequired: false,
      backupAvailable: false,
      recovery: null,
      forward: { ...direction, sourceProvider: "openai", targetProvider: "codex-switcher" },
      reverse: { ...direction, sourceProvider: "codex-switcher", targetProvider: "openai" },
    }),
  getSystemPreferences: () =>
    Promise.resolve({
      apiVersion: 1,
      launchAtLogin: { supported: true, enabled: true },
      compatibility: {
        selectedMode: "standard",
        activeMode: "standard",
        restartRequired: false,
        activeFeatures: { quotaProbes: true, webSocketResponses: false },
      },
      detailedLogging: { enabled: false, expiresAt: null },
      quotaPoolOverlay: { enabled: true, restartRequired: false },
      locale: {
        preference: "en",
        resolved: "en",
        formatLocale: "en-US",
        supported: [...localeMetadata],
      },
    }),
  getNotificationPreferences: () => Promise.resolve({ apiVersion: 1, quietMode: false }),
  getManualUpgradeStatus: () =>
    Promise.resolve({
      apiVersion: 1,
      supported: true,
      currentVersion: "0.1.0",
      latestVersion: "0.1.0",
      updateAvailable: false,
      downloadUrl: null,
      skippedVersion: null,
      updatesDisabled: false,
      checkedAt: capturedAt,
    }),
  getUsageHistoryStatus: () =>
    Promise.resolve({
      apiVersion: 1,
      storage: {
        budgetBytes: 100 * 1024 * 1024,
        usedBytes: 12 * 1024 * 1024,
        eventCount: 1842,
        requestCount: 426,
        tokenRecordCount: 418,
        oldestRetainedAt: createdAt,
      },
    }),
  recordRendererTrace: () => Promise.resolve({ apiVersion: 1, accepted: true }),
};
installRendererApi(api);
localStorage.setItem("codex-switcher:setup-guide-seen:v1", "true");
