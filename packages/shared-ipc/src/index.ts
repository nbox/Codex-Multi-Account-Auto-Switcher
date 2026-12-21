import { z } from "zod";
import { localeMetadata, supportedLocales } from "@codex-switcher/localization";

export const IPC_API_VERSION = 1 as const;

export const ipcChannels = {
  getAppStatus: "codex-switcher:app-status:get",
  quotaRefreshChanged: "codex-switcher:quota-refresh:changed",
  listAccounts: "codex-switcher:accounts:list",
  importCredentialFile: "codex-switcher:accounts:import-credential-file",
  rotateAccountTokens: "codex-switcher:accounts:rotate-tokens",
  authorizeAccount: "codex-switcher:accounts:authorize",
  startAuthorization: "codex-switcher:accounts:authorization:start",
  getAuthorizationStatus: "codex-switcher:accounts:authorization:status",
  cancelAuthorization: "codex-switcher:accounts:authorization:cancel",
  copyAuthorizationUrl: "codex-switcher:accounts:authorization:copy-url",
  copyAccountEmail: "codex-switcher:accounts:copy-email",
  getAccountInsights: "codex-switcher:accounts:insights",
  setAccountEnabled: "codex-switcher:accounts:set-enabled",
  setAccountRoutingPriority: "codex-switcher:accounts:set-routing-priority",
  testAccount: "codex-switcher:accounts:test",
  refreshQuota: "codex-switcher:accounts:refresh-quota",
  refreshAllQuotas: "codex-switcher:accounts:refresh-all-quotas",
  consumeQuotaReset: "codex-switcher:accounts:consume-quota-reset",
  removeAccount: "codex-switcher:accounts:remove",
  getRoutingStatus: "codex-switcher:routing:status",
  setGlobalPin: "codex-switcher:routing:set-global-pin",
  clearGlobalPin: "codex-switcher:routing:clear-global-pin",
  setAutomaticRoutingStrategy: "codex-switcher:routing:set-automatic-strategy",
  setAutomaticRoutingPreferences: "codex-switcher:routing:set-automatic-preferences",
  getIntegrationStatus: "codex-switcher:integration:status",
  connectIntegration: "codex-switcher:integration:connect",
  disconnectIntegration: "codex-switcher:integration:disconnect",
  repairIntegration: "codex-switcher:integration:repair",
  getSessionHistoryStatus: "codex-switcher:integration:session-history:status",
  adoptSessionHistory: "codex-switcher:integration:session-history:adopt",
  restoreSessionHistory: "codex-switcher:integration:session-history:restore",
  restartCodex: "codex-switcher:integration:restart-codex",
  getIntegrationMode: "codex-switcher:integration:mode:status",
  getNativeSwitchGuardStatus: "codex-switcher:integration:native-switch-guard:status",
  nativeSwitchGuardChanged: "codex-switcher:integration:native-switch-guard:changed",
  importNativeAccount: "codex-switcher:integration:mode:import-native-account",
  resolveNativeCredentialConflict: "codex-switcher:integration:mode:resolve-native-conflict",
  activateNativeAccount: "codex-switcher:integration:mode:native-account",
  suggestActiveAccountReplacement: "codex-switcher:integration:mode:suggest-account-replacement",
  removeActiveNativeAccount: "codex-switcher:integration:mode:remove-active-native-account",
  activateAutomaticIntegration: "codex-switcher:integration:mode:automatic",
  recoverNativeIntegration: "codex-switcher:integration:mode:recover-native",
  getStorageInventory: "codex-switcher:storage:inventory",
  previewStorageCleanup: "codex-switcher:storage:cleanup:preview",
  executeStorageCleanup: "codex-switcher:storage:cleanup:execute",
  getStorageCleanupProgress: "codex-switcher:storage:cleanup:progress",
  selectStorageBackupDirectory: "codex-switcher:storage:backup-directory:select",
  restoreStorageBackup: "codex-switcher:storage:backup:restore",
  deleteStorageBackup: "codex-switcher:storage:backup:delete",
  deleteAllStorageBackups: "codex-switcher:storage:backup:delete-all",
  moveStorageBackup: "codex-switcher:storage:backup:move",
  locateStorageBackup: "codex-switcher:storage:backup:locate",
  getUsageSummary: "codex-switcher:usage:summary",
  getAccountTokenUsage: "codex-switcher:usage:account-tokens",
  getUsageHistoryStatus: "codex-switcher:usage:history:status",
  setUsageHistoryBudget: "codex-switcher:usage:history-budget:set",
  clearUsageHistory: "codex-switcher:usage:history:clear",
  usageChanged: "codex-switcher:usage:changed",
  getNotificationPreferences: "codex-switcher:notifications:preferences:get",
  setNotificationQuietMode: "codex-switcher:notifications:quiet-mode:set",
  getSystemPreferences: "codex-switcher:system-preferences:get",
  setLaunchAtLogin: "codex-switcher:system-preferences:launch-at-login:set",
  setCompatibilityMode: "codex-switcher:system-preferences:compatibility-mode:set",
  setDetailedLogging: "codex-switcher:system-preferences:detailed-logging:set",
  setQuotaPoolOverlay: "codex-switcher:system-preferences:quota-pool-overlay:set",
  setLanguagePreference: "codex-switcher:system-preferences:language:set",
  getManualUpgradeStatus: "codex-switcher:manual-upgrade:status:get",
  checkManualUpgrade: "codex-switcher:manual-upgrade:check",
  openManualUpgradePage: "codex-switcher:manual-upgrade:open",
  setManualUpgradePreferences: "codex-switcher:manual-upgrade:preferences:set",
  openManualUpgradeDownload: "codex-switcher:manual-upgrade:download:open",
  findInPage: "codex-switcher:find-in-page",
  stopFindInPage: "codex-switcher:find-in-page:stop",
  findInPageResult: "codex-switcher:find-in-page:result",
  listCodexVersions: "codex-switcher:codex-versions:list",
  openCodexVersionDownload: "codex-switcher:codex-versions:download",
  searchLogs: "codex-switcher:diagnostics:logs:search",
  getDiagnosticPreview: "codex-switcher:diagnostics:preview:get",
  exportDiagnosticBundle: "codex-switcher:diagnostics:bundle:export",
  recordRendererTrace: "codex-switcher:diagnostics:renderer-trace:record",
} as const;

export const appStatusRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
  })
  .strict();

export const routerStatusSchema = z
  .object({
    state: z.enum(["stopped", "starting", "running", "stopping", "error"]),
    host: z.enum(["127.0.0.1", "::1"]),
    port: z.number().int().min(1).max(65_535).nullable(),
    errorCode: z.string().min(1).nullable(),
  })
  .strict();

export const quotaRefreshChangedEventSchema = appStatusRequestSchema;

export const findInPageRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    text: z.string().min(1).max(512),
    forward: z.boolean(),
    findNext: z.boolean(),
  })
  .strict();
export const stopFindInPageRequestSchema = appStatusRequestSchema;
export const findInPageResponseSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), requestId: z.number().int().nonnegative() })
  .strict();
export const findInPageResultEventSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    requestId: z.number().int().nonnegative(),
    activeMatchOrdinal: z.number().int().nonnegative(),
    matches: z.number().int().nonnegative(),
    finalUpdate: z.boolean(),
  })
  .strict();
export type FindInPageResponse = z.infer<typeof findInPageResponseSchema>;
export type FindInPageResultEvent = z.infer<typeof findInPageResultEventSchema>;

export const ROUTER_RECOVERY_STATUS_LIMIT = 16;
const recoveryReasonSchema = z.enum([
  "overload",
  "server",
  "capacity",
  "rate-limit",
  "quota",
  "transport",
  "unavailable",
  "unknown",
]);
const recoveryStopSchema = z
  .object({
    requestId: z.string().min(1).max(128),
    reason: recoveryReasonSchema,
    stopReason: z.enum([
      "deadline",
      "attempts",
      "no-account",
      "bound-quota",
      "unsafe-replay",
      "sign-in",
      "busy",
      "cancelled",
      "router-stopping",
      "other",
    ]),
    attempt: z.number().int().nonnegative(),
    maxAttempts: z.number().int().positive().nullable(),
    remainingMs: z.number().finite().nonnegative().nullable(),
    elapsedMs: z.number().finite().nonnegative(),
    stoppedAt: z.number().finite().nonnegative(),
  })
  .strict();

export const appStatusResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    appVersion: z.string().min(1),
    platform: z.enum(["darwin", "win32", "unsupported"]),
    router: routerStatusSchema,
    closeToTray: z.boolean(),
    recoveries: z
      .array(
        z
          .object({
            requestId: z.string().min(1).max(128),
            startedAt: z.number().finite().nonnegative(),
            attempt: z.number().int().nonnegative(),
            maxAttempts: z.number().int().positive().optional(),
            phase: z.enum(["waiting", "request", "response"]),
            reason: recoveryReasonSchema,
            accountSwitches: z.number().int().nonnegative().optional(),
            nextRetryAt: z.number().finite().nonnegative().nullable(),
            deadlineAt: z.number().finite().nonnegative().nullable(),
          })
          .strict(),
      )
      .max(ROUTER_RECOVERY_STATUS_LIMIT)
      .optional(),
    lastRecoveryStop: recoveryStopSchema.optional(),
  })
  .strict();

export type RouterRecoveryStatus = NonNullable<
  z.infer<typeof appStatusResponseSchema>["recoveries"]
>[number];
export type RouterRecoveryStop = z.infer<typeof recoveryStopSchema>;

const accountIdSchema = z.string().uuid();
const timestampSchema = z.string().datetime({ offset: true });
export const accountRoutingPrioritySchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

export const quotaWindowDtoSchema = z
  .object({
    kind: z.enum(["short", "weekly", "monthly", "other"]),
    limitId: z.string().min(1).max(1_024).nullable().optional(),
    limitName: z.string().min(1).max(1_024).nullable().optional(),
    state: z.enum(["available", "exhausted", "unknown", "contradictory"]),
    usedPercent: z.number().min(0).max(100).nullable(),
    remainingPercent: z.number().min(0).max(100).nullable(),
    absolute: z
      .object({
        remaining: z.number().nonnegative(),
        capacity: z.number().nonnegative().optional(),
        unit: z.string().min(1),
      })
      .nullable(),
    resetsAt: timestampSchema.nullable(),
    durationSeconds: z.number().nonnegative().nullable(),
    observedAt: timestampSchema,
    source: z.enum(["upstream", "response-headers", "derived"]),
    confidence: z.enum(["exact", "estimated", "unknown"]),
  })
  .strict();

export const quotaSummaryDtoSchema = z
  .object({
    capturedAt: timestampSchema,
    staleAfter: timestampSchema,
    assessment: z.enum(["contradictory", "fresh", "low-confidence", "missing", "stale"]),
    availability: z.enum(["available", "contradictory", "exhausted", "unknown"]),
    windows: z.array(quotaWindowDtoSchema).max(256),
    resetCredits: z
      .object({
        availableCount: z.number().int().nonnegative(),
        nextExpiresAt: timestampSchema.nullable(),
        /** Available credit expiries only; details can be shorter than availableCount. */
        availableExpirations: z.array(timestampSchema.nullable()).max(256).optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();

export const accountDtoSchema = z
  .object({
    id: accountIdSchema,
    email: z.string().email(),
    displayName: z.string().min(1).optional(),
    plan: z.string().min(1).optional(),
    authProvider: z.string().min(1).optional(),
    credentialSource: z.enum(["codex-auth-file", "sub2api-oauth"]).optional(),
    emailVerified: z.boolean().optional(),
    mfaRequired: z.boolean().optional(),
    subscriptionStartedAt: timestampSchema.optional(),
    subscriptionActiveUntil: timestampSchema.optional(),
    subscriptionLastCheckedAt: timestampSchema.optional(),
    workspaceId: z.string().min(1).optional(),
    workspaceName: z.string().min(1).optional(),
    workspaceRole: z.string().min(1).optional(),
    status: z.enum([
      "unknown",
      "ready",
      "refreshing",
      "cooldown",
      "quota-exhausted",
      "reauth-required",
      "disabled",
      "error",
    ]),
    issue: z
      .object({
        code: z.enum([
          "credential-missing",
          "refresh-rejected",
          "authentication-rejected",
          "entitlement-required",
          "network-unavailable",
          "service-unavailable",
          "response-invalid",
          "request-timeout",
        ]),
        source: z.enum(["credential-refresh", "quota-refresh", "account-check"]),
        observedAt: timestampSchema,
        httpStatus: z.number().int().min(100).max(599).optional(),
        providerCode: z
          .string()
          .min(1)
          .max(128)
          .regex(/^[A-Za-z0-9_.:-]+$/u)
          .optional(),
      })
      .strict()
      .optional(),
    enabled: z.boolean(),
    routingPriority: accountRoutingPrioritySchema.optional(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
    lastAuthenticatedAt: timestampSchema.optional(),
    lastSuccessfulRequestAt: timestampSchema.optional(),
    quota: quotaSummaryDtoSchema.optional(),
    quotaRefresh: z
      .object({
        state: z.enum(["idle", "queued", "checking", "paused"]),
        nextCheckNotBefore: timestampSchema.nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const listAccountsRequestSchema = appStatusRequestSchema;
export const listAccountsResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accounts: z.array(accountDtoSchema).max(1_024),
  })
  .strict();

const accountInsightTextSchema = z.string().min(1).max(1_024);
const accountInsightCountSchema = z.number().nonnegative().finite();

export const accountInsightsRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), accountId: accountIdSchema })
  .strict();
export const accountInsightsResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    fetchedAt: timestampSchema,
    access: z
      .object({
        role: accountInsightTextSchema.optional(),
        structure: accountInsightTextSchema.optional(),
        plan: accountInsightTextSchema.optional(),
        residencyRegion: accountInsightTextSchema.optional(),
        canAccessWithSession: z.boolean().optional(),
        deactivated: z.boolean().optional(),
        accountSwitchingEnabled: z.boolean().optional(),
        zeroDataRetention: z.boolean().optional(),
        internal: z.boolean().optional(),
        fedRamp: z.boolean().optional(),
      })
      .strict()
      .optional(),
    profile: z
      .object({
        username: accountInsightTextSchema.optional(),
        displayName: accountInsightTextSchema.optional(),
        lifetimeTokens: accountInsightCountSchema.optional(),
        peakDailyTokens: accountInsightCountSchema.optional(),
        currentStreakDays: accountInsightCountSchema.optional(),
        longestStreakDays: accountInsightCountSchema.optional(),
        totalThreads: accountInsightCountSchema.optional(),
        longestRunningTurnSeconds: accountInsightCountSchema.optional(),
        fastModeUsagePercent: z.number().min(0).max(100).finite().optional(),
        totalSkillsUsed: accountInsightCountSchema.optional(),
        uniqueSkillsUsed: accountInsightCountSchema.optional(),
        reasoningEffort: accountInsightTextSchema.optional(),
        reasoningEffortPercent: z.number().min(0).max(100).finite().optional(),
        statsAsOf: timestampSchema.optional(),
        generatedAt: timestampSchema.optional(),
        topInvocations: z
          .array(
            z
              .object({
                name: accountInsightTextSchema,
                kind: accountInsightTextSchema.optional(),
                count: accountInsightCountSchema,
              })
              .strict(),
          )
          .max(20)
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const authorizeAccountRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), targetAccountId: accountIdSchema.optional() })
  .strict();
export const authorizeAccountResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    account: accountDtoSchema,
    kind: z.enum(["created", "updated"]),
    browser: z.enum(["opened", "manual-required"]),
  })
  .strict();
const authorizationFlowIdSchema = z.string().uuid();
export const startAuthorizationResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    flowId: authorizationFlowIdSchema,
    authorizationUrl: z.string().url().max(4_096),
    browser: z.enum(["opened", "manual-required"]),
  })
  .strict();
export const authorizationStatusRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    flowId: authorizationFlowIdSchema,
  })
  .strict();
export const authorizationStatusResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    flowId: authorizationFlowIdSchema,
    state: z.enum(["pending", "completed", "failed", "cancelled"]),
    result: authorizeAccountResponseSchema.optional(),
    errorCode: z
      .enum([
        "AUTHORIZATION_CANCELLED",
        "AUTHORIZATION_FAILED",
        "AUTHORIZATION_SERVICE_DISPOSED",
        "AUTHORIZATION_NATIVE_SYNC_FAILED",
      ])
      .optional(),
  })
  .strict();
export const cancelAuthorizationRequestSchema = authorizationStatusRequestSchema;
export const cancelAuthorizationResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    flowId: authorizationFlowIdSchema,
    cancelled: z.boolean(),
  })
  .strict();
export const copyAuthorizationUrlRequestSchema = authorizationStatusRequestSchema;
export const copyAuthorizationUrlResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    flowId: authorizationFlowIdSchema,
    copied: z.literal(true),
  })
  .strict();
export const copyAccountEmailRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), accountId: accountIdSchema })
  .strict();
export const copyAccountEmailResponseSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), copied: z.literal(true) })
  .strict();

export const setAccountEnabledRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    enabled: z.boolean(),
  })
  .strict();
export const setAccountRoutingPriorityRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    routingPriority: accountRoutingPrioritySchema,
  })
  .strict();
export const accountMutationResponseSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), account: accountDtoSchema })
  .strict();

export const testAccountRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), accountId: accountIdSchema })
  .strict();

export const importCredentialFileRequestSchema = appStatusRequestSchema;
export const importCredentialFileResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    result: z.enum([
      "cancelled",
      "imported",
      "partial",
      "conflict",
      "native-blocked",
      "native-status-blocked",
      "failed",
    ]),
    imported: z.number().int().nonnegative().max(1_024),
    updated: z.number().int().nonnegative().max(1_024),
    failed: z.number().int().nonnegative().max(1_024),
    conflicts: z.number().int().nonnegative().max(1_024),
    blockedNative: z.number().int().nonnegative().max(1_024).optional(),
    blockedNativeUnavailable: z.number().int().nonnegative().max(1_024).optional(),
    source: z.enum(["codex-auth-file", "sub2api-oauth"]).optional(),
  })
  .strict();
export const rotateAccountTokensRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), accountId: accountIdSchema })
  .strict();
export const rotateAccountTokensResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    account: accountDtoSchema,
    result: z.enum([
      "rotated",
      "reauth-required",
      "retry-scheduled",
      "missing-credential",
      "cancelled",
      "failed",
    ]),
    refreshTokenRotated: z.boolean(),
    accessTokenRotated: z.boolean(),
    expiresAt: timestampSchema.optional(),
    reason: z.string().min(1).optional(),
  })
  .strict();
export const testAccountResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    account: accountDtoSchema,
    result: z.enum([
      "refreshed",
      "reauth-required",
      "retry-scheduled",
      "missing-credential",
      "cancelled",
      "failed",
    ]),
    reason: z.string().min(1).optional(),
  })
  .strict();

export const refreshQuotaRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    trigger: z.enum(["manual", "tray-open", "window-focus"]).optional(),
  })
  .strict();
export const refreshQuotaResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    account: accountDtoSchema,
    result: z.enum([
      "refreshed",
      "reauth-required",
      "retry-scheduled",
      "missing-credential",
      "cancelled",
      "disabled",
      "queue-full",
      "timed-out",
      "failed",
    ]),
    reason: z.string().min(1).optional(),
  })
  .strict();
export const refreshAllQuotasRequestSchema = appStatusRequestSchema;
export const refreshAllQuotasResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    total: z.number().int().nonnegative().max(1_024),
    eligible: z.number().int().nonnegative().max(1_024),
    refreshed: z.number().int().nonnegative().max(1_024),
    failed: z.number().int().nonnegative().max(1_024),
    skipped: z.number().int().nonnegative().max(1_024),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.eligible + value.skipped !== value.total ||
      value.refreshed + value.failed !== value.eligible
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Bulk quota refresh counts are inconsistent",
      });
    }
  });
export const consumeQuotaResetRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    confirmed: z.literal(true),
  })
  .strict();
export const consumeQuotaResetResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    account: accountDtoSchema,
    outcome: z.enum(["reset", "already-redeemed", "nothing-to-reset", "no-credit"]),
  })
  .strict();

export const removeAccountRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    confirmed: z.literal(true),
  })
  .strict();
export const removeAccountResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    removed: z.boolean(),
  })
  .strict();

const routingSelectionModeSchema = z.enum(["automatic", "manual"]);
export const automaticRoutingStrategySchema = z.enum([
  "active-first",
  "quota-aware",
  "round-robin",
]);
export const automaticAccountPoolModeSchema = z.enum([
  "compatible",
  "paid",
  "free",
  "free-first",
  "custom",
]);
export const routingStatusRequestSchema = appStatusRequestSchema;
export const routingStatusResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    mode: routingSelectionModeSchema,
    globalPinAccountId: accountIdSchema.nullable(),
    automaticStrategy: automaticRoutingStrategySchema,
    activeAccountId: accountIdSchema.nullable(),
    accountPoolMode: automaticAccountPoolModeSchema,
    customAccountIds: z.array(accountIdSchema).max(1_024),
    requireModelCompatibility: z.boolean(),
    retryTransientErrors: z.boolean(),
    retryCapacityErrors: z.boolean(),
    maxRetryAttempts: z.number().int().min(1).max(10_000).optional(),
    maxRetryAttemptsPerAccount: z.number().int().min(1).max(10).optional(),
    recoveryTimeoutMs: z.number().int().min(30_000).max(43_200_000).optional(),
    retryIntervalMs: z.number().int().min(1_000).max(15_000).optional(),
    poolRetryIntervalMs: z.number().int().min(20_000).max(300_000).optional(),
  })
  .strict();
export const setGlobalPinRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), accountId: accountIdSchema })
  .strict();
export const clearGlobalPinRequestSchema = appStatusRequestSchema;
export const setAutomaticRoutingStrategyRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    strategy: automaticRoutingStrategySchema,
  })
  .strict();
export const setAutomaticRoutingPreferencesRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountPoolMode: automaticAccountPoolModeSchema,
    customAccountIds: z.array(accountIdSchema).max(1_024),
    requireModelCompatibility: z.boolean(),
    retryTransientErrors: z.boolean(),
    retryCapacityErrors: z.boolean(),
    maxRetryAttempts: z.number().int().min(1).max(10_000).optional(),
    maxRetryAttemptsPerAccount: z.number().int().min(1).max(10).optional(),
    recoveryTimeoutMs: z.number().int().min(30_000).max(43_200_000).optional(),
    retryIntervalMs: z.number().int().min(1_000).max(15_000).optional(),
    poolRetryIntervalMs: z.number().int().min(20_000).max(300_000).optional(),
  })
  .strict();

const integrationModeErrorCodeSchema = z
  .enum([
    "configuration-conflict",
    "consent-required",
    "invalid-artifact",
    "invalid-paths",
    "busy",
    "account-not-found",
    "credential-incomplete",
    "credential-store-unsupported",
    "file-store-policy-blocked",
    "file-store-setup-failed",
    "native-auth-missing",
    "native-auth-drift",
    "native-profile-changed",
    "background-work-timeout",
    "secure-storage-unavailable",
    "recovery-required",
    "operation-failed",
    "integration-disconnect-failed",
    "integration-connect-failed",
    "integration-repair-required",
    "history-repair-required",
    "history-operation-failed",
    "compensation-failed",
    "router-unavailable",
  ])
  .nullable();
const integrationModeFailurePhaseSchema = z.enum([
  "preflight",
  "history",
  "binding",
  "credential",
  "compensation",
]);

const integrationStatusCodeSchema = z.enum([
  "not-connected",
  "connected-and-healthy",
  "connected-router-stopped",
  "configuration-drift",
  "bound-but-unmanaged",
  "repair-required",
]);
const integrationRouterSchema = z.enum(["healthy", "not-checked", "unreachable"]);
const integrationCliSchema = z.enum([
  "found",
  "ambiguous",
  "invalid-override",
  "not-found",
  "not-checked",
]);
export const integrationStatusResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    code: integrationStatusCodeSchema,
    managed: z.boolean(),
    configExists: z.boolean(),
    bound: z.boolean(),
    router: integrationRouterSchema,
    cli: integrationCliSchema,
    restartRequired: z.boolean(),
    emergencyDetachAvailable: z.literal(true).optional(),
    desktopState: z
      .enum([
        "running",
        "not-running",
        "not-found",
        "ambiguous",
        "unsupported",
        "process-check-failed",
      ])
      .optional(),
    operationInProgress: z.boolean().optional(),
    chatHistoryTarget: z.enum(["openai", "codex-switcher"]).optional(),
    stoppedActionPreflight: z
      .enum([
        "ready",
        "codex-cli-running",
        "switcher-dependent",
        "not-found",
        "ambiguous",
        "unsupported",
        "process-check-failed",
      ])
      .optional(),
  })
  .strict();
export const integrationStatusRequestSchema = appStatusRequestSchema.extend({
  checkStoppedAction: z.literal(true).optional(),
});
export const connectIntegrationRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    consent: z.literal(true),
    allowFileStoreSetup: z.literal(true).optional(),
  })
  .strict();
export const disconnectIntegrationRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    restoreChats: z.boolean().default(false),
  })
  .strict();
export const repairIntegrationRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    strategy: z.enum([
      "restore-native",
      "reconnect",
      "open-without-switcher",
      "adopt-native-profile",
    ]),
    consent: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (request) =>
      (request.strategy !== "open-without-switcher" &&
        request.strategy !== "adopt-native-profile") ||
      request.consent === true,
  );
export type IntegrationRepairStrategy = z.infer<typeof repairIntegrationRequestSchema>["strategy"];
export const sessionRetagPreviewSchema = z
  .object({
    sourceProvider: z.enum(["openai", "codex-switcher"]),
    targetProvider: z.enum(["openai", "codex-switcher"]),
    jsonlFilesScanned: z.number().int().nonnegative(),
    jsonlFilesMatched: z.number().int().nonnegative(),
    jsonlRecordsMatched: z.number().int().nonnegative(),
    sqliteDatabasesScanned: z.number().int().nonnegative(),
    sqliteDatabasesMatched: z.number().int().nonnegative(),
    sqliteRowsMatched: z.number().int().nonnegative(),
    methods: z.array(z.enum(["jsonl", "sqlite"])).max(2),
    requiredFreeBytes: z.number().int().nonnegative().optional(),
  })
  .strict();
const sessionRetagThreadIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
export const sessionHistoryStatusRequestSchema = appStatusRequestSchema.extend({
  assessRecovery: z.literal(true).optional(),
  threadId: sessionRetagThreadIdSchema.optional(),
});
export const sessionRetagStageSchema = z.enum([
  "preflight",
  "scan",
  "backup",
  "journal",
  "write-jsonl",
  "write-sqlite",
  "verify",
  "rollback",
  "restore",
  "assess",
  "adopt",
]);
export const sessionRetagFailureCauseSchema = z.enum([
  "confirmation-required",
  "codex-running",
  "cancelled",
  "lease-failed",
  "invalid-path",
  "invalid-journal",
  "invalid-backup",
  "concurrent-change",
  "sqlite-unavailable",
  "sqlite-integrity-failed",
  "verification-failed",
  "rollback-verification-failed",
  "insufficient-storage",
  "filesystem-failed",
  "unknown",
]);
export const sessionRecoveryAssessmentSchema = z
  .object({
    repairRequired: z.boolean(),
    journalState: z.enum([
      "absent",
      "invalid",
      "prepared",
      "writing",
      "verifying",
      "rollback-required",
    ]),
    failureStage: sessionRetagStageSchema.nullable(),
    failureCause: sessionRetagFailureCauseSchema.nullable(),
    backupState: z.enum(["unavailable", "invalid", "valid"]),
    sourceProvider: z.enum(["openai", "codex-switcher"]).nullable(),
    targetProvider: z.enum(["openai", "codex-switcher"]).nullable(),
    sourceRecords: z.number().int().nonnegative(),
    targetRecords: z.number().int().nonnegative(),
    sqliteIntegrity: z.enum(["not-checked", "ok", "failed"]),
    currentState: z.enum(["unavailable", "source-consistent", "target-consistent", "mixed"]),
    filesChangedSinceBackup: z.number().int().nonnegative().nullable(),
    adoptable: z.boolean(),
  })
  .strict();
export const sessionHistoryStatusResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    forward: sessionRetagPreviewSchema,
    reverse: sessionRetagPreviewSchema,
    repairRequired: z.boolean(),
    backupAvailable: z.boolean(),
    recovery: sessionRecoveryAssessmentSchema.nullable(),
    failureCause: sessionRetagFailureCauseSchema.nullable().optional(),
  })
  .strict();
export const adoptSessionHistoryRequestSchema = appStatusRequestSchema;
export const restoreSessionHistoryRequestSchema = appStatusRequestSchema;
export const restartCodexRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    migrateChats: z.boolean(),
    threadId: sessionRetagThreadIdSchema.optional(),
  })
  .strict()
  .refine(({ migrateChats, threadId }) => threadId === undefined || migrateChats);
const codexDesktopOutcomeSchema = z.enum([
  "restarted",
  "started",
  "switcher-dependent",
  "not-found",
  "ambiguous",
  "unsupported",
  "process-check-failed",
  "quit-failed",
  "quit-timeout",
  "codex-cli-running",
  "busy",
  "stopped-action-failed",
  "launch-failed",
  "launch-timeout",
]);
export const restartCodexResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    outcome: codexDesktopOutcomeSchema,
    historyOutcome: z.enum([
      "not-requested",
      "migrated",
      "adopted",
      "restored",
      "no-backup",
      "unchanged",
      "failed",
      "repair-required",
    ]),
    failureStage: sessionRetagStageSchema.nullable().optional(),
    failureCause: sessionRetagFailureCauseSchema.nullable().optional(),
    errorCode: integrationModeErrorCodeSchema.optional(),
    failurePhase: integrationModeFailurePhaseSchema.nullable().optional(),
  })
  .strict();
export const integrationMutationResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    changed: z.boolean(),
    status: integrationStatusResponseSchema,
    errorCode: z
      .enum([
        "consent-required",
        "router-unavailable",
        "configuration-conflict",
        "invalid-artifact",
        "repair-required",
        "invalid-paths",
        "codex-processes-running",
        "history-processes-running",
        "history-stop-failed",
        "history-operation-failed",
        "busy",
        "unknown",
      ])
      .nullable()
      .or(integrationModeErrorCodeSchema),
    desktopOutcome: codexDesktopOutcomeSchema.optional(),
    failurePhase: integrationModeFailurePhaseSchema.nullable().optional(),
    failureStage: sessionRetagStageSchema.nullable().optional(),
    failureCause: sessionRetagFailureCauseSchema.nullable().optional(),
  })
  .strict();

export type AppStatusRequest = z.infer<typeof appStatusRequestSchema>;
export type AppStatusResponse = z.infer<typeof appStatusResponseSchema>;
export type RouterStatus = z.infer<typeof routerStatusSchema>;
export type QuotaWindowDto = z.infer<typeof quotaWindowDtoSchema>;
export type QuotaSummaryDto = z.infer<typeof quotaSummaryDtoSchema>;
export type AccountDto = z.infer<typeof accountDtoSchema>;
export type AccountRoutingPriority = z.infer<typeof accountRoutingPrioritySchema>;
export type ListAccountsResponse = z.infer<typeof listAccountsResponseSchema>;
export type ImportCredentialFileResponse = z.infer<typeof importCredentialFileResponseSchema>;
export type RotateAccountTokensResponse = z.infer<typeof rotateAccountTokensResponseSchema>;
export type AccountInsightsResponse = z.infer<typeof accountInsightsResponseSchema>;
export type AuthorizeAccountResponse = z.infer<typeof authorizeAccountResponseSchema>;
export type StartAuthorizationResponse = z.infer<typeof startAuthorizationResponseSchema>;
export type AuthorizationStatusResponse = z.infer<typeof authorizationStatusResponseSchema>;
export type CancelAuthorizationResponse = z.infer<typeof cancelAuthorizationResponseSchema>;
export type CopyAuthorizationUrlResponse = z.infer<typeof copyAuthorizationUrlResponseSchema>;
export type CopyAccountEmailResponse = z.infer<typeof copyAccountEmailResponseSchema>;
export type AccountMutationResponse = z.infer<typeof accountMutationResponseSchema>;
export type TestAccountResponse = z.infer<typeof testAccountResponseSchema>;
export type RefreshQuotaResponse = z.infer<typeof refreshQuotaResponseSchema>;
export type RefreshAllQuotasResponse = z.infer<typeof refreshAllQuotasResponseSchema>;
export type ConsumeQuotaResetResponse = z.infer<typeof consumeQuotaResetResponseSchema>;
export type RemoveAccountResponse = z.infer<typeof removeAccountResponseSchema>;
export type AutomaticRoutingStrategy = z.infer<typeof automaticRoutingStrategySchema>;
export type AutomaticRoutingPreferences = Omit<
  z.infer<typeof setAutomaticRoutingPreferencesRequestSchema>,
  "apiVersion"
>;
export type RoutingStatusResponse = z.infer<typeof routingStatusResponseSchema>;

const usageAccountSummarySchema = z
  .object({
    accountId: accountIdSchema,
    requestCount: z.number().int().nonnegative(),
    completedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  })
  .strict();
const usageTimelinePointSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
    requestCount: z.number().int().nonnegative(),
    completedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    switchedRequestCount: z.number().int().nonnegative(),
    activeAccountSwitchCount: z.number().int().nonnegative(),
  })
  .strict();
export const usageSummaryRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    startAt: timestampSchema,
    endAt: timestampSchema,
  })
  .strict()
  .refine((value) => Date.parse(value.startAt) < Date.parse(value.endAt), {
    message: "Usage interval must be increasing",
  })
  .refine(
    (value) => Date.parse(value.endAt) - Date.parse(value.startAt) <= 366 * 24 * 60 * 60_000,
    { message: "Usage interval is too large" },
  );
const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine((value) => {
    const parsed = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
  }, "Invalid calendar date");
export const accountTokenUsageRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    startDate: calendarDateSchema,
    endDate: calendarDateSchema,
    bypassCache: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const start = Date.parse(`${value.startDate}T00:00:00.000Z`);
    const end = Date.parse(`${value.endDate}T00:00:00.000Z`);
    if (start > end) {
      context.addIssue({ code: "custom", message: "Usage date range must be increasing" });
    } else if (end - start > 365 * 24 * 60 * 60_000) {
      context.addIssue({ code: "custom", message: "Usage date range is too large" });
    }
  });
const accountTokenUsageAvailableAccountSchema = z
  .object({
    accountId: accountIdSchema,
    status: z.literal("available"),
    periodTokens: z.number().int().nonnegative().nullable(),
    lifetimeTokens: z.number().int().nonnegative().nullable(),
    peakDailyTokens: z.number().int().nonnegative().nullable(),
    statsAsOf: timestampSchema.nullable(),
    generatedAt: timestampSchema.nullable(),
  })
  .strict();
const accountTokenUsageUnavailableAccountSchema = z
  .object({
    accountId: accountIdSchema,
    status: z.literal("unavailable"),
    reason: z.enum(["timeout", "unavailable"]).optional(),
  })
  .strict();
export const accountTokenUsageResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    coverage: z.literal("upstream-account-profile"),
    startDate: calendarDateSchema,
    endDate: calendarDateSchema,
    fetchedAt: timestampSchema,
    accountCount: z.number().int().nonnegative().max(1_024),
    availableAccountCount: z.number().int().nonnegative().max(1_024),
    unavailableAccountCount: z.number().int().nonnegative().max(1_024),
    periodCoverageCount: z.number().int().nonnegative().max(1_024),
    lifetimeCoverageCount: z.number().int().nonnegative().max(1_024),
    periodTokens: z.number().int().nonnegative().nullable(),
    lifetimeTokens: z.number().int().nonnegative().nullable(),
    days: z
      .array(
        z.object({ date: calendarDateSchema, tokens: z.number().int().nonnegative() }).strict(),
      )
      .max(366),
    accounts: z
      .array(
        z.discriminatedUnion("status", [
          accountTokenUsageAvailableAccountSchema,
          accountTokenUsageUnavailableAccountSchema,
        ]),
      )
      .max(1_024),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.accountCount !== value.availableAccountCount + value.unavailableAccountCount ||
      value.accounts.length !== value.accountCount ||
      value.periodCoverageCount > value.availableAccountCount ||
      value.lifetimeCoverageCount > value.availableAccountCount ||
      (value.periodCoverageCount === 0) !== (value.periodTokens === null) ||
      (value.lifetimeCoverageCount === 0) !== (value.lifetimeTokens === null)
    ) {
      context.addIssue({ code: "custom", message: "Account token coverage is inconsistent" });
    }
  });
export const usageChangedEventSchema = appStatusRequestSchema;
export const usageHistoryBudgetBytesSchema = z.union([
  z.literal(50 * 1024 * 1024),
  z.literal(100 * 1024 * 1024),
  z.literal(250 * 1024 * 1024),
  z.literal(500 * 1024 * 1024),
]);
export const usageHistoryStorageSchema = z
  .object({
    budgetBytes: usageHistoryBudgetBytesSchema,
    usedBytes: z.number().int().nonnegative(),
    oldestRetainedAt: timestampSchema.nullable(),
    eventCount: z.number().int().nonnegative(),
    requestCount: z.number().int().nonnegative(),
    tokenRecordCount: z.number().int().nonnegative(),
  })
  .strict();
const tokenTotalsSchema = z
  .object({
    responseCount: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    reasoningOutputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
  })
  .strict();
export const usageSummaryResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    startAt: timestampSchema,
    endAt: timestampSchema,
    coverage: z.literal("automatic-router-only"),
    observedEventCount: z.number().int().nonnegative(),
    requestCount: z.number().int().nonnegative(),
    completedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    switchedRequestCount: z.number().int().nonnegative(),
    activeAccountSwitchCount: z.number().int().nonnegative(),
    accounts: z.array(usageAccountSummarySchema).max(1_024),
    timeline: z.array(usageTimelinePointSchema).max(366),
    storage: usageHistoryStorageSchema,
    tokenUsage: z
      .object({
        totals: tokenTotalsSchema,
        accounts: z
          .array(tokenTotalsSchema.extend({ accountId: accountIdSchema }).strict())
          .max(1_024),
        models: z
          .array(tokenTotalsSchema.extend({ model: z.string().min(1).max(256) }).strict())
          .max(1_024),
        days: z
          .array(
            tokenTotalsSchema.extend({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u) }).strict(),
          )
          .max(366),
      })
      .strict(),
  })
  .strict();
export const setUsageHistoryBudgetRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    budgetBytes: usageHistoryBudgetBytesSchema,
  })
  .strict();
export const setUsageHistoryBudgetResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    storage: usageHistoryStorageSchema,
  })
  .strict();
export const usageHistoryStatusRequestSchema = appStatusRequestSchema;
export const usageHistoryStatusResponseSchema = setUsageHistoryBudgetResponseSchema;
export const clearUsageHistoryRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    confirmed: z.literal(true),
  })
  .strict();
export const clearUsageHistoryResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    deletedRequestCount: z.number().int().nonnegative(),
    deletedEventCount: z.number().int().nonnegative(),
    deletedDecisionCount: z.number().int().nonnegative(),
    deletedTokenRecordCount: z.number().int().nonnegative(),
    storage: usageHistoryStorageSchema,
  })
  .strict();

export type IntegrationStatusResponse = z.infer<typeof integrationStatusResponseSchema>;
export type IntegrationMutationResponse = z.infer<typeof integrationMutationResponseSchema>;
export type SessionHistoryStatusResponse = z.infer<typeof sessionHistoryStatusResponseSchema>;
export type RestartCodexResponse = z.infer<typeof restartCodexResponseSchema>;
export const integrationModeStatusRequestSchema = appStatusRequestSchema;
export const nativeSwitchGuardStatusRequestSchema = appStatusRequestSchema;
export const nativeSwitchGuardChangedEventSchema = appStatusRequestSchema;
export const nativeSwitchGuardStatusResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    state: z.enum([
      "ready",
      "refresh-draining",
      "switching",
      "ownership-unverified",
      "profile-unverified",
      "interface-account-unset",
    ]),
  })
  .strict();
export type NativeSwitchGuardStatusResponse = z.infer<typeof nativeSwitchGuardStatusResponseSchema>;
const observedNativeAccountSchema = z
  .object({
    state: z.enum(["matched", "unmanaged"]),
    accountId: accountIdSchema.nullable(),
    displayName: z.string().max(256).nullable(),
    email: z.string().max(320).nullable(),
    importAvailable: z.boolean(),
  })
  .strict();
const nativeCredentialConflictSchema = z
  .object({
    accountId: accountIdSchema,
    displayName: z.string().max(256).nullable(),
    email: z.string().max(320).nullable(),
    observedAuthSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    savedCredentialSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict();
export const integrationModeStatusResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    mode: z.enum(["automatic-router", "native-manual"]),
    activeAccountId: accountIdSchema.nullable(),
    observedAccount: observedNativeAccountSchema.nullable().optional(),
    credentialConflict: nativeCredentialConflictSchema.nullable().optional(),
    available: z.boolean(),
    errorCode: integrationModeErrorCodeSchema,
    profileAdoptionAvailable: z.literal(true).optional(),
    fileStoreSetupAvailable: z.literal(true).optional(),
  })
  .strict();
export const importNativeAccountRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    confirmed: z.literal(true),
  })
  .strict();
export const resolveNativeCredentialConflictRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    observedAuthSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    savedCredentialSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    choice: z.enum(["codex", "saved"]),
    confirmed: z.literal(true),
  })
  .strict();
export const activateNativeAccountRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
  })
  .strict();
export const suggestActiveAccountReplacementRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
  })
  .strict();
export const suggestActiveAccountReplacementResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    replacementAccountId: accountIdSchema.nullable(),
  })
  .strict();
export type SuggestActiveAccountReplacementResponse = z.infer<
  typeof suggestActiveAccountReplacementResponseSchema
>;
export const removeActiveNativeAccountRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accountId: accountIdSchema,
    replacementAccountId: accountIdSchema.nullable(),
    confirmed: z.literal(true),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.accountId === value.replacementAccountId) {
      context.addIssue({
        code: "custom",
        message: "The replacement account must be different",
        path: ["replacementAccountId"],
      });
    }
  });
export const activateAutomaticIntegrationRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
  })
  .strict();
export const integrationModeMutationResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    status: integrationModeStatusResponseSchema,
    outcome: codexDesktopOutcomeSchema.nullable(),
    errorCode: integrationModeErrorCodeSchema,
    failurePhase: integrationModeFailurePhaseSchema.nullable().optional(),
  })
  .strict();
export type IntegrationModeStatusResponse = z.infer<typeof integrationModeStatusResponseSchema>;
export type IntegrationModeMutationResponse = z.infer<typeof integrationModeMutationResponseSchema>;
const storageThreadIdSchema = z.string().min(1).max(128);
const storageBackupIdSchema = z.string().min(1).max(256);
const storageCategorySummarySchema = z
  .object({
    count: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
  })
  .strict();
const storageThreadSchema = z
  .object({
    id: storageThreadIdSchema,
    parentThreadId: storageThreadIdSchema.nullable(),
    name: z.string().max(512).nullable(),
    agentNickname: z.string().max(512).nullable(),
    agentRole: z.string().max(512).nullable(),
    agentPath: z.string().max(512).nullable(),
    subagentType: z
      .enum(["spawned", "guardian", "review", "compact", "memory", "other"])
      .nullable(),
    workspaceName: z.string().min(1).max(512),
    archived: z.boolean(),
    kind: z.enum(["root", "subagent", "unknown"]),
    sizeBytes: z.number().int().nonnegative(),
    descendantCount: z.number().int().nonnegative(),
    descendantBytes: z.number().int().nonnegative(),
    updatedAt: timestampSchema,
    protected: z.boolean(),
    protectionReason: z
      .enum(["main-chat", "index-unverified", "related-chat", "unfinished"])
      .optional(),
    snapshotAvailable: z.boolean(),
  })
  .strict();
const storageBackupSchema = z
  .object({
    id: storageBackupIdSchema,
    kind: z.enum(["cleanup-recovery", "provider-retag", "integration-config"]),
    createdAt: timestampSchema,
    bytes: z.number().int().nonnegative(),
    itemCount: z.number().int().nonnegative(),
    locationPath: z.string().min(1).max(4_096),
    available: z.boolean(),
    restorable: z.boolean(),
    deletable: z.boolean(),
    deleteBlockedReason: z.enum(["active-operation"]).optional(),
  })
  .strict();
export const storageInventoryRequestSchema = appStatusRequestSchema;
export const storageInventoryResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    scannedAt: timestampSchema,
    defaultBackupLocationPath: z.string().min(1).max(4_096),
    threads: z.array(storageThreadSchema).max(50_000),
    activeRoots: storageCategorySummarySchema,
    subagents: storageCategorySummarySchema,
    archived: storageCategorySummarySchema,
    unknown: storageCategorySummarySchema,
    historyBytes: z.number().int().nonnegative(),
    backupBytes: z.number().int().nonnegative(),
    reclaimableBytes: z.number().int().nonnegative(),
    backups: z.array(storageBackupSchema).max(1_024),
    diskUsage: z
      .object({
        totalBytes: z.number().int().nonnegative(),
        historyBytes: z.number().int().nonnegative(),
        databaseBytes: z.number().int().nonnegative(),
        cacheBytes: z.number().int().nonnegative(),
        worktreeBytes: z.number().int().nonnegative(),
        otherBytes: z.number().int().nonnegative(),
        freeBytes: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    cleanableCache: storageCategorySummarySchema.optional(),
    recommendedThreadIds: z.array(storageThreadIdSchema).max(50_000).optional(),
    chatIndexUnavailable: z.boolean().optional(),
  })
  .strict();
export const storageCleanupPresetSchema = z.enum([
  "subagents",
  "archived",
  "subagents-and-archived",
]);
export const storageBackupModeSchema = z.enum(["recovery-snapshot", "none"]);
export const storageCleanupSelectionSchema = z
  .object({
    preset: storageCleanupPresetSchema.optional(),
    threadIds: z.array(storageThreadIdSchema).max(50_000).optional(),
    cleanCache: z.boolean().optional(),
    backupMode: storageBackupModeSchema,
  })
  .strict()
  .refine(
    (value) =>
      value.cleanCache === true ||
      value.preset !== undefined ||
      (value.threadIds !== undefined && value.threadIds.length > 0),
    { message: "A storage cleanup selection is required" },
  );
export const storageCleanupPreviewRequestSchema = storageCleanupSelectionSchema.extend({
  apiVersion: z.literal(IPC_API_VERSION),
  backupDirectoryToken: z.string().uuid().optional(),
});
export const storageCleanupPreviewResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    selectedThreadIds: z.array(storageThreadIdSchema).max(50_000),
    deleteRootIds: z.array(storageThreadIdSchema).max(50_000),
    itemCount: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    backupBytes: z.number().int().nonnegative(),
    immediateReclaimBytes: z.number().int().nonnegative(),
    unknownExcludedCount: z.number().int().nonnegative(),
    cleanCacheBytes: z.number().int().nonnegative().optional(),
    sourceFreeBytes: z.number().int().nonnegative().optional(),
    targetFreeBytes: z.number().int().nonnegative().optional(),
    backupSpaceSufficient: z.boolean().optional(),
    snapshotUnsupportedCount: z.number().int().nonnegative().optional(),
    backupOnDifferentVolume: z.boolean().optional(),
    planId: z.string().uuid().optional(),
  })
  .strict();
export const selectStorageBackupDirectoryRequestSchema = appStatusRequestSchema;
export const selectStorageBackupDirectoryResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    selectionToken: z.string().uuid().nullable(),
    displayPath: z.string().min(1).max(4_096).nullable(),
  })
  .strict();
export const executeStorageCleanupRequestSchema = storageCleanupSelectionSchema
  .extend({
    apiVersion: z.literal(IPC_API_VERSION),
    backupDirectoryToken: z.string().uuid().optional(),
    confirmed: z.literal(true),
    confirmedWithoutBackup: z.literal(true).optional(),
    planId: z.string().uuid().optional(),
  })
  .refine(
    (value) => value.backupMode === "recovery-snapshot" || value.confirmedWithoutBackup === true,
    { message: "Cleanup without a snapshot requires a second confirmation" },
  );
export const storageCleanupResultSchema = z
  .object({
    backupId: storageBackupIdSchema.nullable(),
    deletedCount: z.number().int().nonnegative(),
    deletedBytes: z.number().int().nonnegative(),
    failedThreadIds: z.array(storageThreadIdSchema).max(50_000),
    cacheDeletedBytes: z.number().int().nonnegative().optional(),
    cacheFailedCount: z.number().int().nonnegative().optional(),
    freeBytesAfter: z.number().int().nonnegative().optional(),
  })
  .strict();
export const executeStorageCleanupResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    outcome: z.enum([
      "restarted",
      "started",
      "not-running",
      "not-found",
      "ambiguous",
      "unsupported",
      "process-check-failed",
      "quit-failed",
      "quit-timeout",
      "codex-cli-running",
      "busy",
      "stopped-action-failed",
      "launch-failed",
      "launch-timeout",
      "switcher-dependent",
    ]),
    result: storageCleanupResultSchema.nullable(),
  })
  .strict();
export const restoreStorageBackupRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    backupId: storageBackupIdSchema,
    confirmed: z.literal(true),
  })
  .strict();
export const restoreStorageBackupResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    outcome: executeStorageCleanupResponseSchema.shape.outcome,
    result: z
      .object({
        backupId: storageBackupIdSchema,
        restoredCount: z.number().int().nonnegative(),
        alreadyPresentCount: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export const deleteStorageBackupRequestSchema = restoreStorageBackupRequestSchema;
export const deleteStorageBackupResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    deleted: z.literal(true),
  })
  .strict();
export const deleteAllStorageBackupsRequestSchema = appStatusRequestSchema.extend({
  confirmed: z.literal(true),
});
export const deleteAllStorageBackupsResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    deletedCount: z.number().int().nonnegative(),
    failedBackupIds: z.array(storageBackupIdSchema).max(10_000),
  })
  .strict();
export const moveStorageBackupRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    backupId: storageBackupIdSchema,
    backupDirectoryToken: z.string().uuid(),
    confirmed: z.literal(true),
  })
  .strict();
export const moveStorageBackupResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    moved: z.literal(true),
    sourceRemoved: z.boolean().optional(),
  })
  .strict();
export const locateStorageBackupRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    backupDirectoryToken: z.string().uuid(),
  })
  .strict();
export const locateStorageBackupResponseSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), backupId: storageBackupIdSchema })
  .strict();
export type StorageInventoryResponse = z.infer<typeof storageInventoryResponseSchema>;
export const storageCleanupProgressRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    planId: z.string().uuid(),
  })
  .strict();
export const storageCleanupProgressResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    progress: z
      .object({
        stage: z.enum([
          "closing",
          "checking",
          "snapshot",
          "deleting",
          "verifying",
          "cache",
          "reopening",
        ]),
        processed: z.number().int().nonnegative(),
        total: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type StorageCleanupProgressResponse = z.infer<typeof storageCleanupProgressResponseSchema>;
export type StorageCleanupPreviewResponse = z.infer<typeof storageCleanupPreviewResponseSchema>;
export type SelectStorageBackupDirectoryResponse = z.infer<
  typeof selectStorageBackupDirectoryResponseSchema
>;
export type ExecuteStorageCleanupResponse = z.infer<typeof executeStorageCleanupResponseSchema>;
export type RestoreStorageBackupResponse = z.infer<typeof restoreStorageBackupResponseSchema>;
export type DeleteStorageBackupResponse = z.infer<typeof deleteStorageBackupResponseSchema>;
export type DeleteAllStorageBackupsResponse = z.infer<typeof deleteAllStorageBackupsResponseSchema>;
export type MoveStorageBackupResponse = z.infer<typeof moveStorageBackupResponseSchema>;
export type LocateStorageBackupResponse = z.infer<typeof locateStorageBackupResponseSchema>;
export type UsageSummaryResponse = z.infer<typeof usageSummaryResponseSchema>;
export type UsageSummaryRequest = z.infer<typeof usageSummaryRequestSchema>;
export type AccountTokenUsageResponse = z.infer<typeof accountTokenUsageResponseSchema>;
export type AccountTokenUsageRequest = z.infer<typeof accountTokenUsageRequestSchema>;
export type UsageChangedEvent = z.infer<typeof usageChangedEventSchema>;
export type UsageHistoryBudgetBytes = z.infer<typeof usageHistoryBudgetBytesSchema>;
export type UsageHistoryStorage = z.infer<typeof usageHistoryStorageSchema>;
export type UsageHistoryStatusResponse = z.infer<typeof usageHistoryStatusResponseSchema>;
export type SetUsageHistoryBudgetResponse = z.infer<typeof setUsageHistoryBudgetResponseSchema>;
export type ClearUsageHistoryResponse = z.infer<typeof clearUsageHistoryResponseSchema>;
export const notificationPreferencesRequestSchema = appStatusRequestSchema;
export const notificationPreferencesResponseSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), quietMode: z.boolean() })
  .strict();
export const setNotificationQuietModeRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), quietMode: z.boolean() })
  .strict();
export type NotificationPreferencesResponse = z.infer<typeof notificationPreferencesResponseSchema>;
export const systemPreferencesRequestSchema = appStatusRequestSchema;
export const compatibilityModeSchema = z.enum(["standard", "compatibility"]);
export const localeSchema = z.enum(supportedLocales);
export const localePreferenceSchema = z.union([z.literal("system"), localeSchema]);
export const systemPreferencesResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    launchAtLogin: z
      .object({
        supported: z.boolean(),
        enabled: z.boolean(),
      })
      .strict(),
    compatibility: z
      .object({
        activeMode: compatibilityModeSchema,
        selectedMode: compatibilityModeSchema,
        restartRequired: z.boolean(),
        activeFeatures: z
          .object({
            quotaProbes: z.boolean(),
            webSocketResponses: z.boolean(),
          })
          .strict(),
      })
      .strict(),
    detailedLogging: z
      .object({
        enabled: z.boolean(),
        expiresAt: timestampSchema.nullable(),
      })
      .strict(),
    quotaPoolOverlay: z
      .object({ enabled: z.boolean(), restartRequired: z.boolean() })
      .strict()
      .default({ enabled: true, restartRequired: false }),
    locale: z
      .object({
        preference: localePreferenceSchema,
        resolved: localeSchema,
        formatLocale: z.string().min(1).max(128),
        supported: z
          .array(
            z
              .object({
                locale: localeSchema,
                label: z.string().min(1).max(128),
                direction: z.enum(["ltr", "rtl"]),
              })
              .strict(),
          )
          .length(localeMetadata.length),
      })
      .strict(),
  })
  .strict();
export const setLaunchAtLoginRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), enabled: z.boolean() })
  .strict();
export const setCompatibilityModeRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), mode: compatibilityModeSchema })
  .strict();
export const setDetailedLoggingRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), enabled: z.boolean() })
  .strict();
export const setQuotaPoolOverlayRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), enabled: z.boolean() })
  .strict();
export const setLanguagePreferenceRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), preference: localePreferenceSchema })
  .strict();
export type SystemPreferencesResponse = z.infer<typeof systemPreferencesResponseSchema>;
export const manualUpgradeRequestSchema = appStatusRequestSchema;
export const manualUpgradeStatusResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    supported: z.boolean(),
    currentVersion: z.string().min(1).max(128),
    latestVersion: z.string().min(1).max(128).nullable(),
    updateAvailable: z.boolean(),
    downloadUrl: z.string().url().nullable(),
    homebrewUpgradeCommand: z.string().min(1).nullable().optional(),
    skippedVersion: z.string().min(1).max(128).nullable(),
    updatesDisabled: z.boolean(),
    checkedAt: timestampSchema.nullable(),
  })
  .strict();
export const setManualUpgradePreferencesRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    version: z.string().min(1).max(128),
    skipVersion: z.boolean(),
    disableUpdates: z.boolean(),
  })
  .strict();
export const openManualUpgradePageResponseSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), opened: z.literal(true) })
  .strict();
export type ManualUpgradeStatusResponse = z.infer<typeof manualUpgradeStatusResponseSchema>;
export type OpenManualUpgradePageResponse = z.infer<typeof openManualUpgradePageResponseSchema>;
export const listCodexVersionsRequestSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), forceRefresh: z.boolean() })
  .strict();
export const codexVersionReleaseSchema = z
  .object({
    version: z.string().min(1).max(64),
    publishedAt: timestampSchema.nullable(),
    sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    latest: z.boolean(),
    downloadAvailable: z.boolean(),
  })
  .strict();
export const codexVersionsResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    platform: z.enum(["darwin", "win32", "unsupported"]),
    architecture: z.enum(["arm64", "x64", "unsupported"]),
    installedVersion: z.string().min(1).max(64).nullable(),
    latestVersion: z.string().min(1).max(64).nullable(),
    checkedAt: timestampSchema,
    fromCache: z.boolean(),
    historyAvailable: z.boolean(),
    releases: z.array(codexVersionReleaseSchema).max(32),
  })
  .strict();
export const openCodexVersionDownloadRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    version: z.string().min(1).max(64),
  })
  .strict();
export const openCodexVersionDownloadResponseSchema = z
  .object({ apiVersion: z.literal(IPC_API_VERSION), opened: z.literal(true) })
  .strict();
export type CodexVersionRelease = z.infer<typeof codexVersionReleaseSchema>;
export type CodexVersionsResponse = z.infer<typeof codexVersionsResponseSchema>;
export type OpenCodexVersionDownloadResponse = z.infer<
  typeof openCodexVersionDownloadResponseSchema
>;
const logLevelSchema = z.enum(["debug", "info", "warn", "error"]);
export const searchLogsRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    query: z.string().max(256),
    levels: z.array(logLevelSchema).max(4).optional(),
    limit: z.number().int().min(1).max(200),
  })
  .strict();
export const searchLogsResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    entries: z
      .array(
        z
          .object({
            timestamp: timestampSchema,
            level: logLevelSchema,
            eventCode: z.string().min(1).max(128),
            message: z.string().min(1).max(1_024),
            details: z.unknown().optional(),
            repeatCount: z.number().int().min(2).max(1_000_000).optional(),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();
export type SearchLogsResponse = z.infer<typeof searchLogsResponseSchema>;
const rendererTraceSampleSchema = z
  .object({
    id: z.string().min(1).max(128),
    phase: z.enum(["mount", "update", "nested-update"]),
    commits: z.number().int().min(1).max(10_000),
    mounts: z.number().int().nonnegative().max(10_000),
    updates: z.number().int().nonnegative().max(10_000),
    totalActualDurationMs: z.number().finite().min(0).max(60_000),
    maxActualDurationMs: z.number().finite().min(0).max(60_000),
    totalBaseDurationMs: z.number().finite().min(0).max(60_000),
  })
  .strict();
export const recordRendererTraceRequestSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    samples: z.array(rendererTraceSampleSchema).max(64),
  })
  .strict();
export const recordRendererTraceResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    accepted: z.boolean(),
  })
  .strict();
export type RendererTraceSample = z.infer<typeof rendererTraceSampleSchema>;
export type RecordRendererTraceResponse = z.infer<typeof recordRendererTraceResponseSchema>;
export const diagnosticPreviewRequestSchema = appStatusRequestSchema;
export const diagnosticPreviewResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    generatedAt: timestampSchema,
    byteLength: z
      .number()
      .int()
      .nonnegative()
      .max(256 * 1024),
    json: z.string().max(256 * 1024),
  })
  .strict();
export type DiagnosticPreviewResponse = z.infer<typeof diagnosticPreviewResponseSchema>;
export const exportDiagnosticBundleRequestSchema = appStatusRequestSchema;
export const exportDiagnosticBundleResponseSchema = z
  .object({
    apiVersion: z.literal(IPC_API_VERSION),
    result: z.enum(["saved", "cancelled"]),
  })
  .strict();
export type ExportDiagnosticBundleResponse = z.infer<typeof exportDiagnosticBundleResponseSchema>;

export interface RendererApi {
  getAppStatus(): Promise<AppStatusResponse>;
  onQuotaRefreshChanged(listener: () => void): () => void;
  listAccounts(): Promise<ListAccountsResponse>;
  importCredentialFile(): Promise<ImportCredentialFileResponse>;
  rotateAccountTokens(accountId: string): Promise<RotateAccountTokensResponse>;
  getAccountInsights(accountId: string): Promise<AccountInsightsResponse>;
  authorizeAccount(targetAccountId?: string): Promise<AuthorizeAccountResponse>;
  startAuthorization(targetAccountId?: string): Promise<StartAuthorizationResponse>;
  getAuthorizationStatus(flowId: string): Promise<AuthorizationStatusResponse>;
  cancelAuthorization(flowId: string): Promise<CancelAuthorizationResponse>;
  copyAuthorizationUrl(flowId: string): Promise<CopyAuthorizationUrlResponse>;
  copyAccountEmail(accountId: string): Promise<CopyAccountEmailResponse>;
  setAccountEnabled(accountId: string, enabled: boolean): Promise<AccountMutationResponse>;
  setAccountRoutingPriority(
    accountId: string,
    routingPriority: AccountRoutingPriority,
  ): Promise<AccountMutationResponse>;
  testAccount(accountId: string): Promise<TestAccountResponse>;
  refreshQuota(
    accountId: string,
    trigger?: "manual" | "tray-open" | "window-focus",
  ): Promise<RefreshQuotaResponse>;
  refreshAllQuotas(): Promise<RefreshAllQuotasResponse>;
  consumeQuotaReset(accountId: string): Promise<ConsumeQuotaResetResponse>;
  removeAccount(accountId: string): Promise<RemoveAccountResponse>;
  getRoutingStatus(): Promise<RoutingStatusResponse>;
  setGlobalPin(accountId: string): Promise<RoutingStatusResponse>;
  clearGlobalPin(): Promise<RoutingStatusResponse>;
  setAutomaticRoutingStrategy(
    strategy: z.infer<typeof automaticRoutingStrategySchema>,
  ): Promise<RoutingStatusResponse>;
  setAutomaticRoutingPreferences(
    preferences: AutomaticRoutingPreferences,
  ): Promise<RoutingStatusResponse>;
  getIntegrationStatus(checkStoppedAction?: true): Promise<IntegrationStatusResponse>;
  connectIntegration(
    consent: true,
    allowFileStoreSetup?: true,
  ): Promise<IntegrationMutationResponse>;
  disconnectIntegration(restoreChats?: boolean): Promise<IntegrationMutationResponse>;
  repairIntegration(strategy: IntegrationRepairStrategy): Promise<IntegrationMutationResponse>;
  getSessionHistoryStatus(
    assessRecovery?: true,
    threadId?: string,
  ): Promise<SessionHistoryStatusResponse>;
  adoptSessionHistory(): Promise<RestartCodexResponse>;
  restoreSessionHistory(): Promise<RestartCodexResponse>;
  restartCodex(migrateChats: boolean, threadId?: string): Promise<RestartCodexResponse>;
  getIntegrationMode(): Promise<IntegrationModeStatusResponse>;
  getNativeSwitchGuardStatus(): Promise<NativeSwitchGuardStatusResponse>;
  onNativeSwitchGuardChanged(listener: () => void): () => void;
  importNativeAccount(): Promise<IntegrationModeMutationResponse>;
  resolveNativeCredentialConflict(input: {
    accountId: string;
    observedAuthSha256: string;
    savedCredentialSha256: string;
    choice: "codex" | "saved";
  }): Promise<IntegrationModeMutationResponse>;
  activateNativeAccount(accountId: string): Promise<IntegrationModeMutationResponse>;
  suggestActiveAccountReplacement(
    accountId: string,
  ): Promise<SuggestActiveAccountReplacementResponse>;
  removeActiveNativeAccount(
    accountId: string,
    replacementAccountId: string | null,
  ): Promise<IntegrationModeMutationResponse>;
  activateAutomaticIntegration(): Promise<IntegrationModeMutationResponse>;
  recoverNativeIntegration(): Promise<IntegrationModeMutationResponse>;
  getStorageInventory(): Promise<StorageInventoryResponse>;
  getStorageCleanupProgress(planId: string): Promise<StorageCleanupProgressResponse>;
  previewStorageCleanup(input: {
    readonly preset?: z.infer<typeof storageCleanupPresetSchema>;
    readonly threadIds?: readonly string[];
    readonly cleanCache?: boolean;
    readonly backupMode: z.infer<typeof storageBackupModeSchema>;
    readonly backupDirectoryToken?: string;
  }): Promise<StorageCleanupPreviewResponse>;
  selectStorageBackupDirectory(): Promise<SelectStorageBackupDirectoryResponse>;
  executeStorageCleanup(input: {
    readonly preset?: z.infer<typeof storageCleanupPresetSchema>;
    readonly threadIds?: readonly string[];
    readonly cleanCache?: boolean;
    readonly backupMode: z.infer<typeof storageBackupModeSchema>;
    readonly backupDirectoryToken?: string;
    readonly confirmedWithoutBackup?: true;
    readonly planId?: string;
  }): Promise<ExecuteStorageCleanupResponse>;
  restoreStorageBackup(backupId: string): Promise<RestoreStorageBackupResponse>;
  deleteStorageBackup(backupId: string): Promise<DeleteStorageBackupResponse>;
  deleteAllStorageBackups(): Promise<DeleteAllStorageBackupsResponse>;
  moveStorageBackup(input: {
    readonly backupId: string;
    readonly backupDirectoryToken: string;
  }): Promise<MoveStorageBackupResponse>;
  locateStorageBackup(backupDirectoryToken: string): Promise<LocateStorageBackupResponse>;
  getUsageSummary(startAt: string, endAt: string): Promise<UsageSummaryResponse>;
  getAccountTokenUsage(
    startDate: string,
    endDate: string,
    bypassCache?: boolean,
  ): Promise<AccountTokenUsageResponse>;
  getUsageHistoryStatus(): Promise<UsageHistoryStatusResponse>;
  setUsageHistoryBudget(
    budgetBytes: z.infer<typeof usageHistoryBudgetBytesSchema>,
  ): Promise<SetUsageHistoryBudgetResponse>;
  clearUsageHistory(): Promise<ClearUsageHistoryResponse>;
  onUsageChanged(listener: () => void): () => void;
  getNotificationPreferences(): Promise<NotificationPreferencesResponse>;
  setNotificationQuietMode(enabled: boolean): Promise<NotificationPreferencesResponse>;
  getSystemPreferences(): Promise<SystemPreferencesResponse>;
  setLaunchAtLogin(enabled: boolean): Promise<SystemPreferencesResponse>;
  setCompatibilityMode(
    mode: z.infer<typeof compatibilityModeSchema>,
  ): Promise<SystemPreferencesResponse>;
  setDetailedLogging(enabled: boolean): Promise<SystemPreferencesResponse>;
  setQuotaPoolOverlay(enabled: boolean): Promise<SystemPreferencesResponse>;
  setLanguagePreference(
    preference: z.infer<typeof localePreferenceSchema>,
  ): Promise<SystemPreferencesResponse>;
  getManualUpgradeStatus(): Promise<ManualUpgradeStatusResponse>;
  checkManualUpgrade(): Promise<ManualUpgradeStatusResponse>;
  openManualUpgradePage(): Promise<OpenManualUpgradePageResponse>;
  setManualUpgradePreferences(
    version: string,
    skipVersion: boolean,
    disableUpdates: boolean,
  ): Promise<ManualUpgradeStatusResponse>;
  openManualUpgradeDownload(): Promise<OpenManualUpgradePageResponse>;
  findInPage(text: string, forward?: boolean, findNext?: boolean): Promise<FindInPageResponse>;
  stopFindInPage(): Promise<void>;
  onFindInPageResult(listener: (result: FindInPageResultEvent) => void): () => void;
  listCodexVersions(forceRefresh?: boolean): Promise<CodexVersionsResponse>;
  openCodexVersionDownload(version: string): Promise<OpenCodexVersionDownloadResponse>;
  searchLogs(query: string): Promise<SearchLogsResponse>;
  recordRendererTrace(
    samples: readonly RendererTraceSample[],
  ): Promise<RecordRendererTraceResponse>;
  getDiagnosticPreview(): Promise<DiagnosticPreviewResponse>;
  exportDiagnosticBundle(): Promise<ExportDiagnosticBundleResponse>;
}
