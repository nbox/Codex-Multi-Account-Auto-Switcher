import { describe, expect, it } from "vitest";
import { localeMetadata } from "@codex-switcher/localization";

import {
  accountDtoSchema,
  accountInsightsResponseSchema,
  accountTokenUsageRequestSchema,
  accountTokenUsageResponseSchema,
  appStatusRequestSchema,
  appStatusResponseSchema,
  activateAutomaticIntegrationRequestSchema,
  activateNativeAccountRequestSchema,
  authorizeAccountRequestSchema,
  listAccountsResponseSchema,
  IPC_API_VERSION,
  integrationMutationResponseSchema,
  integrationModeMutationResponseSchema,
  integrationModeStatusResponseSchema,
  integrationStatusResponseSchema,
  disconnectIntegrationRequestSchema,
  repairIntegrationRequestSchema,
  importNativeAccountRequestSchema,
  resolveNativeCredentialConflictRequestSchema,
  ipcChannels,
  restartCodexResponseSchema,
  notificationPreferencesResponseSchema,
  manualUpgradeStatusResponseSchema,
  exportDiagnosticBundleResponseSchema,
  quotaSummaryDtoSchema,
  quotaRefreshChangedEventSchema,
  refreshAllQuotasResponseSchema,
  refreshQuotaResponseSchema,
  recordRendererTraceRequestSchema,
  removeAccountRequestSchema,
  removeActiveNativeAccountRequestSchema,
  suggestActiveAccountReplacementRequestSchema,
  suggestActiveAccountReplacementResponseSchema,
  routingStatusResponseSchema,
  setAutomaticRoutingPreferencesRequestSchema,
  setAccountRoutingPriorityRequestSchema,
  setGlobalPinRequestSchema,
  testAccountResponseSchema,
  setNotificationQuietModeRequestSchema,
  setCompatibilityModeRequestSchema,
  setDetailedLoggingRequestSchema,
  setQuotaPoolOverlayRequestSchema,
  setLanguagePreferenceRequestSchema,
  setLaunchAtLoginRequestSchema,
  storageInventoryResponseSchema,
  executeStorageCleanupRequestSchema,
  storageCleanupPreviewRequestSchema,
  storageCleanupPreviewResponseSchema,
  storageCleanupResultSchema,
  moveStorageBackupRequestSchema,
  locateStorageBackupRequestSchema,
  systemPreferencesResponseSchema,
  usageSummaryResponseSchema,
  usageChangedEventSchema,
} from "./index.js";

describe("shared IPC contract", () => {
  it("requires explicit consent to detach the local Codex connection", () => {
    const request = { apiVersion: IPC_API_VERSION, strategy: "open-without-switcher" };
    expect(repairIntegrationRequestSchema.safeParse(request).success).toBe(false);
    expect(repairIntegrationRequestSchema.safeParse({ ...request, consent: true }).success).toBe(
      true,
    );
    expect(
      repairIntegrationRequestSchema.safeParse({
        apiVersion: IPC_API_VERSION,
        strategy: "adopt-native-profile",
      }).success,
    ).toBe(false);
  });

  it("defaults disconnect to no history changes and preserves typed restart failure details", () => {
    expect(disconnectIntegrationRequestSchema.parse({ apiVersion: 1 }).restoreChats).toBe(false);
    expect(
      disconnectIntegrationRequestSchema.parse({ apiVersion: 1, restoreChats: true }).restoreChats,
    ).toBe(true);
    expect(
      restartCodexResponseSchema.parse({
        apiVersion: 1,
        outcome: "restarted",
        historyOutcome: "not-requested",
        errorCode: "native-auth-missing",
        failurePhase: "credential",
      }).errorCode,
    ).toBe("native-auth-missing");
  });

  it("keeps quota notifications payload-free and quota state optional and strict", () => {
    expect(ipcChannels.quotaRefreshChanged).toBe("codex-switcher:quota-refresh:changed");
    expect(quotaRefreshChangedEventSchema.parse({ apiVersion: 1 })).toEqual({ apiVersion: 1 });
    expect(() =>
      quotaRefreshChangedEventSchema.parse({ apiVersion: 1, accountId: "private" }),
    ).toThrow();
    const account = {
      id: "00000000-0000-4000-8000-000000000021",
      email: "user@example.com",
      status: "ready",
      enabled: true,
      createdAt: "2026-07-22T00:00:00.000Z",
      updatedAt: "2026-07-22T00:00:00.000Z",
    };
    expect(accountDtoSchema.parse(account)).not.toHaveProperty("quotaRefresh");
    for (const state of ["idle", "queued", "checking", "paused"]) {
      expect(
        accountDtoSchema.parse({
          ...account,
          quotaRefresh: { state, nextCheckNotBefore: null },
        }).quotaRefresh?.state,
      ).toBe(state);
    }
    expect(() =>
      accountDtoSchema.parse({
        ...account,
        quotaRefresh: { state: "checking", nextCheckNotBefore: null, accessToken: "private" },
      }),
    ).toThrow();
    expect(() =>
      accountDtoSchema.parse({
        ...account,
        quotaRefresh: { state: "idle", nextCheckNotBefore: "invalid" },
      }),
    ).toThrow();
  });

  it("uses a stable namespaced channel and versioned request", () => {
    expect(ipcChannels.getAppStatus).toBe("codex-switcher:app-status:get");
    expect(appStatusRequestSchema.parse({ apiVersion: IPC_API_VERSION })).toEqual({
      apiVersion: 1,
    });
  });

  it("accepts a secret-free public status", () => {
    const status = appStatusResponseSchema.parse({
      apiVersion: 1,
      appVersion: "0.1.0",
      platform: "darwin",
      router: {
        state: "stopped",
        host: "127.0.0.1",
        port: null,
        errorCode: null,
      },
      closeToTray: true,
    });

    expect(status.router.state).toBe("stopped");
  });

  it("only allows bounded stop metadata in public recovery status", () => {
    const lastRecoveryStop = {
      requestId: "request-fixture",
      attempt: 20,
      maxAttempts: 20,
      reason: "capacity",
      stopReason: "attempts",
      remainingMs: 120_000,
      elapsedMs: 60_000,
      stoppedAt: 60_000,
    };
    const status = {
      apiVersion: 1,
      appVersion: "0.1.0",
      platform: "darwin",
      closeToTray: true,
      router: { state: "running", host: "127.0.0.1", port: 4242, errorCode: null },
      lastRecoveryStop,
    };
    expect(appStatusResponseSchema.parse(status).lastRecoveryStop).toEqual(lastRecoveryStop);
    expect(
      appStatusResponseSchema.safeParse({
        ...status,
        lastRecoveryStop: { ...lastRecoveryStop, upstreamMessage: "private fixture content" },
      }).success,
    ).toBe(false);
    expect(
      appStatusResponseSchema.safeParse({
        ...status,
        lastRecoveryStop: { ...lastRecoveryStop, stopReason: "raw-provider-code" },
      }).success,
    ).toBe(false);
  });

  it("rejects unknown fields at every IPC boundary", () => {
    expect(() => appStatusRequestSchema.parse({ apiVersion: 1, channel: "arbitrary" })).toThrow();
    expect(() =>
      appStatusResponseSchema.parse({
        apiVersion: 1,
        appVersion: "0.1.0",
        platform: "darwin",
        router: {
          state: "running",
          host: "127.0.0.1",
          port: 4_242,
          errorCode: null,
          accessToken: "must-not-cross-ipc",
        },
        closeToTray: true,
      }),
    ).toThrow();
  });

  it("defines secret-free account operations with strict confirmation", () => {
    expect(ipcChannels.listAccounts).toBe("codex-switcher:accounts:list");
    expect(ipcChannels.authorizeAccount).toBe("codex-switcher:accounts:authorize");
    expect(ipcChannels.removeAccount).toBe("codex-switcher:accounts:remove");
    expect(ipcChannels.refreshQuota).toBe("codex-switcher:accounts:refresh-quota");
    expect(ipcChannels.refreshAllQuotas).toBe("codex-switcher:accounts:refresh-all-quotas");
    expect(ipcChannels.copyAccountEmail).toBe("codex-switcher:accounts:copy-email");
    expect(ipcChannels.getAccountInsights).toBe("codex-switcher:accounts:insights");

    const account = accountDtoSchema.parse({
      id: "00000000-0000-4000-8000-000000000021",
      email: "user@example.com",
      status: "unknown",
      enabled: true,
      createdAt: "2026-07-22T00:00:00.000Z",
      updatedAt: "2026-07-22T00:00:00.000Z",
    });
    expect(JSON.stringify(account)).not.toMatch(/token|secret|credential/i);
    const insights = accountInsightsResponseSchema.parse({
      apiVersion: 1,
      accountId: account.id,
      fetchedAt: "2026-07-22T00:02:00.000Z",
      access: { plan: "plus", canAccessWithSession: true },
      profile: { lifetimeTokens: 1_234, totalThreads: 7 },
    });
    expect(JSON.stringify(insights)).not.toMatch(/accessToken|refreshToken|credential/i);
    expect(() =>
      accountInsightsResponseSchema.parse({
        ...insights,
        accessToken: "must-not-cross-ipc",
      }),
    ).toThrow();
    expect(
      listAccountsResponseSchema.parse({ apiVersion: 1, accounts: [account] }).accounts,
    ).toHaveLength(1);
    expect(
      accountDtoSchema.parse({
        ...account,
        issue: {
          code: "refresh-rejected",
          httpStatus: 400,
          observedAt: "2026-07-22T00:01:00.000Z",
          providerCode: "invalid_grant",
          source: "credential-refresh",
        },
      }).issue,
    ).toMatchObject({ code: "refresh-rejected", providerCode: "invalid_grant" });
    expect(() =>
      accountDtoSchema.parse({
        ...account,
        issue: {
          code: "refresh-rejected",
          observedAt: "2026-07-22T00:01:00.000Z",
          source: "credential-refresh",
          upstreamMessage: "must-not-cross-ipc",
        },
      }),
    ).toThrow();
    expect(
      authorizeAccountRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        targetAccountId: account.id,
      }).targetAccountId,
    ).toBe(account.id);
    expect(
      removeAccountRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId: account.id,
        confirmed: true,
      }).confirmed,
    ).toBe(true);
    expect(() =>
      removeAccountRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId: account.id,
        confirmed: false,
      }),
    ).toThrow();
    expect(() =>
      testAccountResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        account,
        result: "refreshed",
        accessToken: "must-not-cross-ipc",
      }),
    ).toThrow();
    expect(
      refreshQuotaResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        account,
        result: "refreshed",
      }).result,
    ).toBe("refreshed");
    expect(
      refreshAllQuotasResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        total: 3,
        eligible: 2,
        refreshed: 1,
        failed: 1,
        skipped: 1,
      }),
    ).toMatchObject({ refreshed: 1, failed: 1 });
    expect(() =>
      refreshAllQuotasResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        total: 3,
        eligible: 2,
        refreshed: 2,
        failed: 1,
        skipped: 1,
      }),
    ).toThrow("Bulk quota refresh counts are inconsistent");
  });

  it("accepts normalized quota windows and rejects raw protocol data", () => {
    const quota = quotaSummaryDtoSchema.parse({
      capturedAt: "2026-07-22T00:00:00.000Z",
      staleAfter: "2026-07-22T00:10:00.000Z",
      assessment: "fresh",
      availability: "available",
      windows: [
        {
          kind: "short",
          state: "available",
          usedPercent: 20,
          remainingPercent: 80,
          absolute: { remaining: 800, capacity: 1000, unit: "requests" },
          resetsAt: "2026-07-22T05:00:00.000Z",
          durationSeconds: 18_000,
          observedAt: "2026-07-22T00:00:00.000Z",
          source: "response-headers",
          confidence: "exact",
        },
      ],
    });
    expect(quota.windows[0]).toMatchObject({ kind: "short", remainingPercent: 80 });
    expect(
      quotaSummaryDtoSchema.parse({
        ...quota,
        resetCredits: {
          availableCount: 2,
          nextExpiresAt: "2026-08-01T00:00:00.000Z",
          availableExpirations: ["2026-08-01T00:00:00.000Z", null],
        },
      }).resetCredits,
    ).toMatchObject({
      availableCount: 2,
      availableExpirations: ["2026-08-01T00:00:00.000Z", null],
    });
    expect(() =>
      quotaSummaryDtoSchema.parse({
        ...quota,
        resetCredits: { availableCount: 1, nextExpiresAt: null, availableExpirations: ["invalid"] },
      }),
    ).toThrow();
    expect(JSON.stringify(quota)).not.toMatch(/authorization|credential|rawHeaders/i);
    expect(() =>
      quotaSummaryDtoSchema.parse({
        ...quota,
        rawHeaders: { authorization: "must-not-cross-ipc" },
      }),
    ).toThrow();
  });

  it("keeps storage inventory bounded and requires two confirmations without a snapshot", () => {
    const inventory = storageInventoryResponseSchema.parse({
      apiVersion: 1,
      scannedAt: "2026-07-26T12:00:00.000Z",
      defaultBackupLocationPath: "/private/app/backups/storage-cleaner",
      threads: [
        {
          id: "018f0000-0000-7000-8000-000000000001",
          parentThreadId: null,
          name: "Local title",
          agentNickname: null,
          agentRole: null,
          agentPath: null,
          subagentType: null,
          workspaceName: "workspace",
          archived: false,
          kind: "root",
          sizeBytes: 100,
          descendantCount: 1,
          descendantBytes: 50,
          updatedAt: "2026-07-26T12:00:00.000Z",
          protected: true,
          snapshotAvailable: true,
        },
      ],
      activeRoots: { count: 1, bytes: 100 },
      subagents: { count: 0, bytes: 0 },
      archived: { count: 0, bytes: 0 },
      unknown: { count: 0, bytes: 0 },
      historyBytes: 100,
      backupBytes: 0,
      reclaimableBytes: 0,
      backups: [],
    });
    expect(JSON.stringify(inventory)).not.toMatch(/rolloutPath|firstUserMessage|preview|token/i);
    const measured = {
      ...inventory,
      diskUsage: {
        totalBytes: 1_000,
        historyBytes: 100,
        databaseBytes: 200,
        cacheBytes: 300,
        worktreeBytes: 100,
        otherBytes: 300,
        freeBytes: 500,
      },
      cleanableCache: { count: 2, bytes: 200 },
      recommendedThreadIds: ["018f0000-0000-7000-8000-000000000002"],
    };
    expect(storageInventoryResponseSchema.parse(measured).diskUsage?.totalBytes).toBe(1_000);
    expect(
      storageInventoryResponseSchema.safeParse({
        ...measured,
        diskUsage: { ...measured.diskUsage, freeBytes: -1 },
      }).success,
    ).toBe(false);
    expect(
      storageInventoryResponseSchema.safeParse({
        ...measured,
        cleanableCache: { count: 2, bytes: 200, paths: ["/private/cache"] },
      }).success,
    ).toBe(false);
    expect(
      executeStorageCleanupRequestSchema.parse({
        apiVersion: 1,
        threadIds: ["018f0000-0000-7000-8000-000000000002"],
        backupMode: "none",
        confirmed: true,
        confirmedWithoutBackup: true,
      }).confirmedWithoutBackup,
    ).toBe(true);
    expect(() =>
      executeStorageCleanupRequestSchema.parse({
        apiVersion: 1,
        threadIds: ["018f0000-0000-7000-8000-000000000002"],
        backupMode: "none",
        confirmed: true,
      }),
    ).toThrow();
  });

  it("accepts a cache-only cleanup and a bounded confirmed preview plan", () => {
    const planId = "018f0000-0000-4000-8000-000000000002";
    const request = { apiVersion: 1, cleanCache: true, backupMode: "none" };
    expect(storageCleanupPreviewRequestSchema.parse(request).cleanCache).toBe(true);
    expect(
      storageCleanupPreviewRequestSchema.safeParse({ ...request, cleanCache: false }).success,
    ).toBe(false);
    expect(
      executeStorageCleanupRequestSchema.parse({
        ...request,
        confirmed: true,
        confirmedWithoutBackup: true,
        planId,
      }).planId,
    ).toBe(planId);
    expect(
      executeStorageCleanupRequestSchema.safeParse({
        ...request,
        confirmed: true,
        confirmedWithoutBackup: true,
        planId: "invalid",
      }).success,
    ).toBe(false);
    const preview = {
      apiVersion: 1,
      selectedThreadIds: [],
      deleteRootIds: [],
      itemCount: 0,
      bytes: 0,
      backupBytes: 0,
      immediateReclaimBytes: 10,
      unknownExcludedCount: 0,
      cleanCacheBytes: 10,
      sourceFreeBytes: 20,
      targetFreeBytes: 30,
      backupSpaceSufficient: true,
      backupOnDifferentVolume: true,
      planId,
    };
    expect(storageCleanupPreviewResponseSchema.parse(preview).cleanCacheBytes).toBe(10);
    expect(
      storageCleanupPreviewResponseSchema.safeParse({ ...preview, sourceFreeBytes: -1 }).success,
    ).toBe(false);
    expect(
      storageCleanupResultSchema.parse({
        backupId: null,
        deletedCount: 0,
        deletedBytes: 0,
        failedThreadIds: [],
        cacheDeletedBytes: 10,
        cacheFailedCount: 0,
        freeBytesAfter: 30,
      }).cacheDeletedBytes,
    ).toBe(10);
  });

  it("requires explicit backup relocation consent and a trusted directory token", () => {
    const backupDirectoryToken = "018f0000-0000-4000-8000-000000000002";
    const request = { apiVersion: 1, backupId: "backup-1", backupDirectoryToken };
    expect(moveStorageBackupRequestSchema.safeParse(request).success).toBe(false);
    expect(moveStorageBackupRequestSchema.parse({ ...request, confirmed: true }).backupId).toBe(
      "backup-1",
    );
    expect(
      moveStorageBackupRequestSchema.safeParse({
        ...request,
        confirmed: true,
        directory: "/untrusted/path",
      }).success,
    ).toBe(false);
    expect(locateStorageBackupRequestSchema.parse({ apiVersion: 1, backupDirectoryToken })).toEqual(
      { apiVersion: 1, backupDirectoryToken },
    );
    expect(
      locateStorageBackupRequestSchema.safeParse({
        apiVersion: 1,
        backupDirectoryToken: "/untrusted/path",
      }).success,
    ).toBe(false);
  });

  it("defines strict secret-free routing status and manual pin requests", () => {
    const accountId = "00000000-0000-4000-8000-000000000081";
    const automaticPreferences = {
      accountPoolMode: "compatible" as const,
      customAccountIds: [],
      requireModelCompatibility: true,
      retryTransientErrors: true,
      retryCapacityErrors: true,
      maxRetryAttempts: 20,
      maxRetryAttemptsPerAccount: 3,
    };
    expect(
      routingStatusResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        mode: "manual",
        globalPinAccountId: accountId,
        automaticStrategy: "active-first",
        activeAccountId: accountId,
        ...automaticPreferences,
      }),
    ).toEqual({
      apiVersion: 1,
      mode: "manual",
      globalPinAccountId: accountId,
      automaticStrategy: "active-first",
      activeAccountId: accountId,
      ...automaticPreferences,
    });
    expect(
      setGlobalPinRequestSchema.parse({ apiVersion: IPC_API_VERSION, accountId }).accountId,
    ).toBe(accountId);
    expect(
      setAccountRoutingPriorityRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
        routingPriority: 5,
      }).routingPriority,
    ).toBe(5);
    expect(() =>
      setAccountRoutingPriorityRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
        routingPriority: 6,
      }),
    ).toThrow();
    expect(
      setAutomaticRoutingPreferencesRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        ...automaticPreferences,
      }),
    ).toMatchObject({ maxRetryAttempts: 20, maxRetryAttemptsPerAccount: 3 });
    const extendedPreferences = {
      ...automaticPreferences,
      maxRetryAttempts: 10_000,
      recoveryTimeoutMs: 43_200_000,
    };
    expect(
      setAutomaticRoutingPreferencesRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        ...extendedPreferences,
      }),
    ).toMatchObject(extendedPreferences);
    expect(
      routingStatusResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        mode: "automatic",
        globalPinAccountId: null,
        automaticStrategy: "active-first",
        activeAccountId: null,
        ...extendedPreferences,
      }),
    ).toMatchObject(extendedPreferences);
    expect(() =>
      setAutomaticRoutingPreferencesRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        ...automaticPreferences,
        maxRetryAttempts: 10_001,
      }),
    ).toThrow();
    expect(() =>
      setAutomaticRoutingPreferencesRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        ...extendedPreferences,
        recoveryTimeoutMs: 43_200_001,
      }),
    ).toThrow();
    expect(() =>
      setAutomaticRoutingPreferencesRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        ...automaticPreferences,
        maxRetryAttemptsPerAccount: 11,
      }),
    ).toThrow();
    expect(() =>
      routingStatusResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        mode: "automatic",
        globalPinAccountId: null,
        automaticStrategy: "active-first",
        activeAccountId: null,
        ...automaticPreferences,
        accessToken: "must-not-cross-ipc",
      }),
    ).toThrow();
  });

  it("defines a strict integration status and consented mutation boundary", () => {
    const status = integrationStatusResponseSchema.parse({
      apiVersion: IPC_API_VERSION,
      code: "configuration-drift",
      managed: true,
      configExists: true,
      bound: true,
      router: "unreachable",
      cli: "found",
      restartRequired: true,
    });
    expect(status.code).toBe("configuration-drift");
    expect(
      integrationMutationResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        changed: false,
        status,
        errorCode: "configuration-conflict",
      }).status,
    ).toEqual(status);
    expect(
      integrationMutationResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        changed: true,
        status,
        errorCode: "history-processes-running",
      }).errorCode,
    ).toBe("history-processes-running");
    expect(
      integrationMutationResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        changed: true,
        status,
        errorCode: "history-stop-failed",
        desktopOutcome: "quit-timeout",
      }),
    ).toMatchObject({
      errorCode: "history-stop-failed",
      desktopOutcome: "quit-timeout",
    });
    expect(
      integrationMutationResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        changed: false,
        status,
        errorCode: "codex-processes-running",
      }).errorCode,
    ).toBe("codex-processes-running");
    expect(() =>
      integrationStatusResponseSchema.parse({ ...status, bearerToken: "must-not-cross-ipc" }),
    ).toThrow();
    expect(ipcChannels.restartCodex).toBe("codex-switcher:integration:restart-codex");
    expect(ipcChannels.restoreSessionHistory).toBe(
      "codex-switcher:integration:session-history:restore",
    );
    expect(
      restartCodexResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        outcome: "restarted",
        historyOutcome: "not-requested",
      }),
    ).toEqual({ apiVersion: 1, outcome: "restarted", historyOutcome: "not-requested" });
    expect(
      restartCodexResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        outcome: "switcher-dependent",
        historyOutcome: "not-requested",
      }),
    ).toEqual({
      apiVersion: 1,
      outcome: "switcher-dependent",
      historyOutcome: "not-requested",
    });
    expect(
      restartCodexResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        outcome: "restarted",
        historyOutcome: "restored",
      }),
    ).toEqual({
      apiVersion: 1,
      outcome: "restarted",
      historyOutcome: "restored",
    });
    expect(() =>
      restartCodexResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        outcome: "restarted",
        historyOutcome: "not-requested",
        executablePath: "/private/application",
      }),
    ).toThrow();
  });

  it("defines a bounded secret-free usage summary", () => {
    const accountId = "00000000-0000-4000-8000-000000000081";
    const summary = usageSummaryResponseSchema.parse({
      apiVersion: IPC_API_VERSION,
      startAt: "2026-07-23T00:00:00.000Z",
      endAt: "2026-07-24T00:00:00.000Z",
      coverage: "automatic-router-only",
      observedEventCount: 4,
      requestCount: 2,
      completedCount: 1,
      failedCount: 1,
      switchedRequestCount: 1,
      activeAccountSwitchCount: 1,
      accounts: [{ accountId, requestCount: 2, completedCount: 1, failedCount: 1 }],
      timeline: [
        {
          date: "2026-07-23",
          requestCount: 2,
          completedCount: 1,
          failedCount: 1,
          switchedRequestCount: 1,
          activeAccountSwitchCount: 1,
        },
      ],
      storage: {
        budgetBytes: 100 * 1024 * 1024,
        usedBytes: 1_048_576,
        oldestRetainedAt: "2026-07-23T00:00:00.000Z",
        eventCount: 4,
        requestCount: 2,
        tokenRecordCount: 1,
      },
      tokenUsage: {
        totals: {
          responseCount: 1,
          inputTokens: 100,
          cachedInputTokens: 20,
          outputTokens: 50,
          reasoningOutputTokens: 10,
          totalTokens: 150,
        },
        accounts: [],
        models: [],
        days: [],
      },
    });
    expect(summary.requestCount).toBe(2);
    expect(JSON.stringify(summary)).not.toMatch(/credential|authorization/iu);
    expect(() =>
      usageSummaryResponseSchema.parse({ ...summary, accessToken: "must-not-cross-ipc" }),
    ).toThrow();
  });

  it("defines strict cross-account token activity dates and partial coverage", () => {
    const accountId = "00000000-0000-4000-8000-000000000081";
    expect(ipcChannels.getAccountTokenUsage).toBe("codex-switcher:usage:account-tokens");
    expect(
      accountTokenUsageRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        startDate: "2026-09-01",
        endDate: "2026-09-04",
        bypassCache: true,
      }),
    ).toEqual({
      apiVersion: 1,
      startDate: "2026-09-01",
      endDate: "2026-09-04",
      bypassCache: true,
    });
    expect(() =>
      accountTokenUsageRequestSchema.parse({
        apiVersion: 1,
        startDate: "2026-02-31",
        endDate: "2026-09-04",
      }),
    ).toThrow();
    expect(() =>
      accountTokenUsageRequestSchema.parse({
        apiVersion: 1,
        startDate: "2025-09-01",
        endDate: "2026-09-04",
      }),
    ).toThrow();

    const response = accountTokenUsageResponseSchema.parse({
      apiVersion: 1,
      coverage: "upstream-account-profile",
      startDate: "2026-09-01",
      endDate: "2026-09-04",
      fetchedAt: "2026-09-04T10:00:00.000Z",
      accountCount: 2,
      availableAccountCount: 1,
      unavailableAccountCount: 1,
      periodCoverageCount: 1,
      lifetimeCoverageCount: 1,
      periodTokens: 300,
      lifetimeTokens: 1_000,
      days: [{ date: "2026-09-03", tokens: 300 }],
      accounts: [
        {
          accountId,
          status: "available",
          periodTokens: 300,
          lifetimeTokens: 1_000,
          peakDailyTokens: 400,
          statsAsOf: "2026-09-03T00:00:00.000Z",
          generatedAt: "2026-09-04T09:00:00.000Z",
        },
        {
          accountId: "00000000-0000-4000-8000-000000000082",
          status: "unavailable",
        },
      ],
    });
    expect(response.periodTokens).toBe(300);
    expect(JSON.stringify(response)).not.toMatch(/credential|authorization|providerAccount/iu);
    expect(() =>
      accountTokenUsageResponseSchema.parse({
        ...response,
        accessToken: "must-not-cross-ipc",
      }),
    ).toThrow();
  });

  it("keeps replacement suggestions read-only and free of credentials", () => {
    const accountId = "00000000-0000-4000-8000-000000000081";
    expect(
      suggestActiveAccountReplacementRequestSchema.parse({ apiVersion: 1, accountId }),
    ).toEqual({
      apiVersion: 1,
      accountId,
    });
    expect(() =>
      suggestActiveAccountReplacementRequestSchema.parse({
        apiVersion: 1,
        accountId,
        confirmed: true,
      }),
    ).toThrow();
    expect(() =>
      suggestActiveAccountReplacementRequestSchema.parse({ apiVersion: 1, accountId: "invalid" }),
    ).toThrow();
    expect(
      suggestActiveAccountReplacementResponseSchema.parse({
        apiVersion: 1,
        replacementAccountId: null,
      }),
    ).toEqual({ apiVersion: 1, replacementAccountId: null });
    expect(() =>
      suggestActiveAccountReplacementResponseSchema.parse({
        apiVersion: 1,
        replacementAccountId: accountId,
        accessToken: "secret",
      }),
    ).toThrow();
  });

  it("keeps chat-visibility policy out of renderer-controlled mode-transition requests", () => {
    const accountId = "00000000-0000-4000-8000-000000000081";
    expect(
      activateNativeAccountRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
      }),
    ).toEqual({ apiVersion: IPC_API_VERSION, accountId });
    expect(
      activateAutomaticIntegrationRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
      }),
    ).toEqual({ apiVersion: IPC_API_VERSION });
    expect(
      removeActiveNativeAccountRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
        replacementAccountId: null,
        confirmed: true,
      }),
    ).toEqual({
      apiVersion: IPC_API_VERSION,
      accountId,
      replacementAccountId: null,
      confirmed: true,
    });
    expect(() =>
      removeActiveNativeAccountRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
        replacementAccountId: accountId,
        confirmed: true,
      }),
    ).toThrow();
    expect(() =>
      activateNativeAccountRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
        restoreChatVisibility: false,
      }),
    ).toThrow();
    expect(() =>
      activateAutomaticIntegrationRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        migrateChatVisibility: false,
      }),
    ).toThrow();
    expect(() =>
      integrationModeMutationResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        status: {
          apiVersion: IPC_API_VERSION,
          mode: "automatic-router",
          activeAccountId: null,
          available: true,
          errorCode: null,
        },
        outcome: "stopped-action-failed",
        errorCode: "compensation-failed",
        failurePhase: "compensation",
        authPath: "/secret",
      }),
    ).toThrow();
  });

  it("exposes only bounded native account identity and requires explicit import confirmation", () => {
    const accountId = "00000000-0000-4000-8000-000000000081";
    expect(
      integrationModeStatusResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        mode: "native-manual",
        activeAccountId: accountId,
        observedAccount: {
          state: "matched",
          accountId,
          displayName: "Ayla Bell",
          email: "ayla@example.com",
          importAvailable: false,
        },
        available: true,
        errorCode: null,
      }),
    ).toMatchObject({ activeAccountId: accountId, observedAccount: { state: "matched" } });
    expect(
      importNativeAccountRequestSchema.parse({ apiVersion: IPC_API_VERSION, confirmed: true }),
    ).toEqual({ apiVersion: IPC_API_VERSION, confirmed: true });
    expect(() =>
      importNativeAccountRequestSchema.parse({ apiVersion: IPC_API_VERSION, confirmed: false }),
    ).toThrow();
    expect(() =>
      integrationModeStatusResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        mode: "native-manual",
        activeAccountId: null,
        observedAccount: {
          state: "unmanaged",
          accountId: null,
          displayName: "Ayla Bell",
          email: "ayla@example.com",
          importAvailable: true,
          accessToken: "must-not-cross-ipc",
        },
        available: true,
        errorCode: null,
      }),
    ).toThrow();
  });

  it("exposes only a fingerprint for native credential conflicts and requires an explicit choice", () => {
    const accountId = "00000000-0000-4000-8000-000000000081";
    const observedAuthSha256 = "a".repeat(64);
    const savedCredentialSha256 = "b".repeat(64);
    expect(
      integrationModeStatusResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        mode: "native-manual",
        activeAccountId: null,
        observedAccount: null,
        credentialConflict: {
          accountId,
          displayName: "Ayla Bell",
          email: "ayla@example.com",
          observedAuthSha256,
          savedCredentialSha256,
        },
        available: false,
        errorCode: "native-auth-drift",
      }),
    ).toMatchObject({ credentialConflict: { accountId, observedAuthSha256 } });
    expect(
      resolveNativeCredentialConflictRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
        observedAuthSha256,
        savedCredentialSha256,
        choice: "codex",
        confirmed: true,
      }),
    ).toMatchObject({ choice: "codex" });
    expect(() =>
      resolveNativeCredentialConflictRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
        observedAuthSha256,
        savedCredentialSha256,
        choice: "codex",
        confirmed: false,
      }),
    ).toThrow();
    expect(() =>
      resolveNativeCredentialConflictRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        accountId,
        observedAuthSha256,
        savedCredentialSha256,
        choice: "codex",
        confirmed: true,
        refreshToken: "must-not-cross-ipc",
      }),
    ).toThrow();
  });

  it("defines a payload-free usage invalidation event", () => {
    expect(usageChangedEventSchema.parse({ apiVersion: IPC_API_VERSION })).toEqual({
      apiVersion: IPC_API_VERSION,
    });
    expect(() =>
      usageChangedEventSchema.parse({ apiVersion: IPC_API_VERSION, accountId: "must-not-cross" }),
    ).toThrow();
  });

  it("defines strict system preferences without filesystem paths or credentials", () => {
    expect(ipcChannels.getSystemPreferences).toBe("codex-switcher:system-preferences:get");
    const compatibility = {
      activeMode: "standard" as const,
      selectedMode: "compatibility" as const,
      restartRequired: true,
      activeFeatures: { quotaProbes: true, webSocketResponses: false },
    };
    const locale = {
      preference: "system" as const,
      resolved: "en" as const,
      formatLocale: "en-US",
      supported: [...localeMetadata],
    };
    expect(
      systemPreferencesResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        launchAtLogin: { supported: true, enabled: false },
        compatibility,
        detailedLogging: { enabled: true, expiresAt: "2026-09-09T09:00:00.000Z" },
        locale,
      }),
    ).toEqual({
      apiVersion: 1,
      launchAtLogin: { supported: true, enabled: false },
      compatibility,
      detailedLogging: { enabled: true, expiresAt: "2026-09-09T09:00:00.000Z" },
      quotaPoolOverlay: { enabled: true, restartRequired: false },
      locale,
    });
    expect(
      setLaunchAtLoginRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        enabled: true,
      }).enabled,
    ).toBe(true);
    expect(
      setCompatibilityModeRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        mode: "compatibility",
      }).mode,
    ).toBe("compatibility");
    expect(
      setDetailedLoggingRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        enabled: true,
      }).enabled,
    ).toBe(true);
    expect(
      setLanguagePreferenceRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        preference: "fr",
      }).preference,
    ).toBe("fr");
    expect(() =>
      setLanguagePreferenceRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        preference: "ar",
      }),
    ).toThrow();
    expect(() =>
      setCompatibilityModeRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        mode: "future",
      }),
    ).toThrow();
    expect(() =>
      systemPreferencesResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        launchAtLogin: { supported: true, enabled: true, executablePath: "/secret" },
        compatibility,
        detailedLogging: { enabled: false, expiresAt: null },
        locale,
      }),
    ).toThrow();
  });

  it("validates the additive overlay preference without exposing CDP endpoints", () => {
    expect(ipcChannels.setQuotaPoolOverlay).toBe(
      "codex-switcher:system-preferences:quota-pool-overlay:set",
    );
    for (const enabled of [true, false]) {
      expect(
        setQuotaPoolOverlayRequestSchema.parse({ apiVersion: IPC_API_VERSION, enabled }),
      ).toEqual({ apiVersion: IPC_API_VERSION, enabled });
    }
    for (const invalid of [
      { apiVersion: 0, enabled: true },
      { apiVersion: IPC_API_VERSION },
      { apiVersion: IPC_API_VERSION, enabled: "true" },
      { apiVersion: IPC_API_VERSION, enabled: true, port: 9222 },
      { apiVersion: IPC_API_VERSION, enabled: true, accessToken: "private" },
    ]) {
      expect(() => setQuotaPoolOverlayRequestSchema.parse(invalid)).toThrow();
    }
    const response = {
      apiVersion: IPC_API_VERSION,
      launchAtLogin: { supported: false, enabled: false },
      compatibility: {
        activeMode: "standard",
        selectedMode: "standard",
        restartRequired: false,
        activeFeatures: { quotaProbes: true, webSocketResponses: false },
      },
      detailedLogging: { enabled: false, expiresAt: null },
      locale: {
        preference: "system",
        resolved: "en",
        formatLocale: "en",
        supported: [...localeMetadata],
      },
    };
    expect(systemPreferencesResponseSchema.parse(response).quotaPoolOverlay).toEqual({
      enabled: true,
      restartRequired: false,
    });
    expect(
      systemPreferencesResponseSchema.parse({
        ...response,
        quotaPoolOverlay: { enabled: false, restartRequired: true },
      }).quotaPoolOverlay,
    ).toEqual({ enabled: false, restartRequired: true });
    for (const quotaPoolOverlay of [
      { enabled: "false", restartRequired: true },
      { enabled: false },
      { enabled: false, restartRequired: true, port: 9222 },
      { enabled: false, restartRequired: true, endpoint: "ws://127.0.0.1:9222/devtools/test" },
    ]) {
      expect(() =>
        systemPreferencesResponseSchema.parse({ ...response, quotaPoolOverlay }),
      ).toThrow();
    }
  });

  it("defines a manual-only upgrade boundary with a validated installer URL", () => {
    const response = manualUpgradeStatusResponseSchema.parse({
      apiVersion: IPC_API_VERSION,
      supported: true,
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateAvailable: true,
      downloadUrl: "https://example.invalid/setup.exe",
      homebrewUpgradeCommand: null,
      skippedVersion: null,
      updatesDisabled: false,
      checkedAt: "2026-07-23T10:00:00.000Z",
    });
    expect(response.updateAvailable).toBe(true);
    expect(response.downloadUrl).toContain("setup.exe");
    expect(() =>
      manualUpgradeStatusResponseSchema.parse({
        ...response,
        installerUrl: "https://example.invalid/setup.exe",
      }),
    ).toThrow();
  });

  it("keeps diagnostic export consent in the main process without exposing a target path", () => {
    expect(exportDiagnosticBundleResponseSchema.parse({ apiVersion: 1, result: "saved" })).toEqual({
      apiVersion: 1,
      result: "saved",
    });
    expect(() =>
      exportDiagnosticBundleResponseSchema.parse({
        apiVersion: 1,
        result: "saved",
        target: "/private/diagnostics.json",
      }),
    ).toThrow();
  });

  it("accepts only bounded aggregate renderer profiler samples", () => {
    expect(
      recordRendererTraceRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        samples: [
          {
            id: "app",
            phase: "update",
            commits: 3,
            mounts: 0,
            updates: 3,
            totalActualDurationMs: 12.5,
            maxActualDurationMs: 7,
            totalBaseDurationMs: 15,
          },
        ],
      }).samples,
    ).toHaveLength(1);
    expect(() =>
      recordRendererTraceRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        samples: [
          {
            id: "app",
            phase: "update",
            commits: 1,
            mounts: 0,
            updates: 1,
            totalActualDurationMs: 1,
            maxActualDurationMs: 1,
            totalBaseDurationMs: 1,
            componentProps: { accessToken: "must-not-cross-ipc" },
          },
        ],
      }),
    ).toThrow();
  });

  it("defines a strict quiet-mode notification preference boundary", () => {
    const preferences = notificationPreferencesResponseSchema.parse({
      apiVersion: IPC_API_VERSION,
      quietMode: true,
    });
    expect(preferences.quietMode).toBe(true);
    expect(() =>
      setNotificationQuietModeRequestSchema.parse({
        apiVersion: IPC_API_VERSION,
        quietMode: true,
        accessToken: "must-not-cross-ipc",
      }),
    ).toThrow();
  });
});
