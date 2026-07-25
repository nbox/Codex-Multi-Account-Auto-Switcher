import {
  AccountAuthorizationService,
  AccountEnrollmentService,
  createOAuthRefreshClient,
  QuotaRefreshCoordinator,
  QuotaRefreshProbeError,
  RefreshCoordinator,
  type OAuthCredentialVaultPort,
  type OAuthStoredCredential,
  type QuotaRefreshProbe,
} from "@codex-switcher/auth";
import {
  consumeCodexQuotaReset,
  DEFAULT_PROTOCOL_FEATURE_FLAGS,
  probeCodexUsage,
  QuotaProbeError,
  type ProtocolFeatureFlags,
} from "@codex-switcher/codex-integration";
import {
  runtimeSessionId,
  selectManualAccount,
  selectQuotaAwareAccount,
  type AccountId,
  type Clock,
} from "@codex-switcher/core";
import {
  SessionAffinitySelector,
  SessionAffinityStore,
  type AccountCredentialPort,
  type AccountSelectionPort,
  type ResponseAnchorOwnershipPort,
  type RoutingEventSink,
  type SelectedAccount,
} from "@codex-switcher/router";
import { resolveApplicationDataDirectory } from "@codex-switcher/platform-node";
import {
  FileVaultDocumentStore,
  openEncryptedCredentialVault,
  openMetadataDatabase,
  SqliteAccountRepository,
  SqliteQuotaSnapshotRepository,
  SqliteRoutingHistoryRepository,
  SqliteRuntimeSessionRepository,
  VAULT_SCHEMA_VERSION,
  type CredentialVault,
  type MetadataDatabase,
} from "@codex-switcher/storage";
import { clipboard, type App } from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";

import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import { createElectronSafeStorageKeyProtector } from "../security/electron-safe-storage-key-protector.js";
import { createElectronOAuthBrowser } from "../auth/electron-oauth-browser.js";
import { DesktopAccountActions } from "./desktop-account-actions.js";
import type { AccountActions } from "./ipc-accounts-service.js";
import { DesktopRoutingActions } from "../routing/desktop-routing-actions.js";
import type { RoutingActions } from "../routing/ipc-routing-service.js";
import { DesktopUsageActions } from "../usage/desktop-usage-actions.js";
import type { UsageActions } from "../usage/ipc-usage-service.js";
import { MetadataResetNotificationSource } from "../notifications/reset-notification-service.js";
import type { ResetNotificationSource } from "../notifications/reset-notification-service.js";
import { RoutingHistoryAccountSwitchSource } from "../notifications/account-switch-notification-service.js";
import type { AccountSwitchNotificationSource } from "../notifications/account-switch-notification-service.js";

class RequiredCredentialVaultAdapter implements OAuthCredentialVaultPort {
  public constructor(private readonly vault: CredentialVault) {}

  public async get(id: AccountId): Promise<OAuthStoredCredential | null> {
    const credential = await this.vault.get(id);
    if (
      credential === null ||
      credential.refreshToken === undefined ||
      credential.expiresAt === undefined
    ) {
      return null;
    }
    return {
      accessToken: credential.accessToken,
      refreshToken: credential.refreshToken,
      ...(credential.idToken === undefined ? {} : { idToken: credential.idToken }),
      expiresAt: credential.expiresAt,
      ...(credential.accountId === undefined ? {} : { accountId: credential.accountId }),
      ...(credential.workspaceId === undefined ? {} : { workspaceId: credential.workspaceId }),
      tokenVersion: credential.tokenVersion,
    };
  }

  public put(id: AccountId, credential: OAuthStoredCredential): Promise<void> {
    return this.vault.put(id, credential);
  }

  public remove(id: AccountId): Promise<boolean> {
    return this.vault.remove(id);
  }
}

class AccountRuntimeLifecycle implements LifecycleService {
  readonly name = "account-runtime";

  public constructor(
    private readonly authorization: AccountAuthorizationService,
    private readonly refresh: RefreshCoordinator,
    private readonly quotaRefresh: QuotaRefreshCoordinator,
    private readonly vault: CredentialVault,
    private readonly database: MetadataDatabase,
  ) {}

  public start(): void {
    this.refresh.start();
    this.quotaRefresh.start();
  }

  public async stop(): Promise<void> {
    await this.authorization.dispose();
    await this.quotaRefresh.dispose();
    await this.refresh.dispose();
    await this.vault.close();
    this.database.close();
  }
}

function quotaFailureKind(error: QuotaProbeError): QuotaRefreshProbeError {
  switch (error.code) {
    case "ABORTED":
      return new QuotaRefreshProbeError("cancelled", error.message);
    case "AUTH_REQUIRED":
      return new QuotaRefreshProbeError("auth", error.message);
    case "ENTITLEMENT_REQUIRED":
      return new QuotaRefreshProbeError("entitlement", error.message);
    case "FAILED":
      return new QuotaRefreshProbeError("network", error.message);
    case "NO_QUOTA_DATA":
      return new QuotaRefreshProbeError("no-data", error.message);
    case "TIMED_OUT":
      return new QuotaRefreshProbeError("timeout", error.message);
  }
}

export function createQuotaRefreshProbe(clock: Clock, enabled = true): QuotaRefreshProbe {
  return {
    async probe(input) {
      if (!enabled) {
        throw new QuotaRefreshProbeError(
          "no-data",
          "Quota probing is disabled by the compatibility feature profile",
        );
      }
      try {
        const observation = await probeCodexUsage({
          accountId: input.accountId,
          accessToken: input.accessToken,
          providerAccountId: input.providerAccountId,
          signal: input.signal,
          now: () => clock.now(),
        });
        return { snapshot: observation.snapshot, httpStatus: observation.status };
      } catch (error) {
        if (error instanceof QuotaProbeError) throw quotaFailureKind(error);
        throw new QuotaRefreshProbeError("protocol", "Quota probe failed");
      }
    },
  };
}

export interface AccountRuntime {
  readonly actions: AccountActions;
  readonly routingActions: RoutingActions;
  readonly usageActions: UsageActions;
  readonly resetNotificationSource: ResetNotificationSource;
  readonly accountSwitchNotificationSource: AccountSwitchNotificationSource;
  readonly routerPorts: {
    readonly selector: AccountSelectionPort;
    readonly credentials: AccountCredentialPort;
    readonly events: RoutingEventSink;
    readonly responseAnchors: ResponseAnchorOwnershipPort;
  };
  readonly dataDirectory: string;
  readonly storageDiagnostics: {
    readonly databaseSchemaVersion: number;
    readonly vaultSchemaVersion: number;
  };
  readonly lifecycle: LifecycleService;
}

class DesktopRouterAccountSelector implements AccountSelectionPort {
  public constructor(
    private readonly repository: SqliteAccountRepository,
    private readonly manualPins: SqliteAccountRepository,
    private readonly quotaSnapshots: SqliteQuotaSnapshotRepository,
    private readonly clock: Clock,
  ) {}

  public async select(
    input: Parameters<AccountSelectionPort["select"]>[0],
  ): Promise<SelectedAccount | null> {
    const excluded = new Set(input.excludeAccountIds ?? []);
    const records = (await this.repository.list()).filter(({ entity }) => !excluded.has(entity.id));
    const candidates = records.map(({ entity }) => ({
      id: entity.id,
      enabled: entity.enabled,
      status: entity.status,
    }));
    const globalPin = await this.manualPins.getGlobalManualPin();
    const requestOwner = input.requiredAccountId ?? input.oneRunAccountId;
    const manual = selectManualAccount(candidates, {
      ...(globalPin === null ? {} : { global: { accountId: globalPin } }),
      ...(requestOwner === undefined
        ? {}
        : {
            oneRun: {
              accountId: requestOwner,
              fallbackAllowed: false,
            },
          }),
    });
    if (manual.kind === "unavailable") return null;
    if (manual.kind === "selected") {
      return { accountId: manual.accountId, providerAccountId: String(manual.accountId) };
    }

    const quotaCandidates = await Promise.all(
      records.map(async ({ entity }) => ({
        account: { id: entity.id, enabled: entity.enabled, status: entity.status },
        snapshot: await this.quotaSnapshots.latestForAccount(entity.id),
      })),
    );
    const automatic = selectQuotaAwareAccount(quotaCandidates, this.clock.now());
    if (automatic.kind === "unavailable") return null;
    return { accountId: automatic.accountId, providerAccountId: String(automatic.accountId) };
  }
}

class DesktopRouterCredentialPort implements AccountCredentialPort {
  public constructor(private readonly vault: CredentialVault) {}

  public async get(accountId: AccountId): Promise<{
    readonly accessToken: string;
    readonly providerAccountId: string;
  } | null> {
    const credential = await this.vault.get(accountId);
    if (credential === null || credential.accessToken.length === 0) return null;
    return {
      accessToken: credential.accessToken,
      providerAccountId: credential.accountId ?? credential.workspaceId ?? String(accountId),
    };
  }
}

class DesktopResponseAnchorOwnership implements ResponseAnchorOwnershipPort {
  public constructor(
    private readonly sessions: SqliteRuntimeSessionRepository,
    private readonly clock: Clock,
  ) {}

  public async resolveOwner(responseId: string): Promise<AccountId | null> {
    return (await this.sessions.findByPreviousResponseId(responseId))?.accountId ?? null;
  }

  public async recordOwner(input: {
    readonly responseId: string;
    readonly accountId: AccountId;
    readonly sessionKey?: string;
  }): Promise<void> {
    const timestamp = this.clock.now().toISOString();
    await this.sessions.save({
      id: runtimeSessionId(randomUUID()),
      clientKind: "desktop",
      accountId: input.accountId,
      ...(input.sessionKey === undefined ? {} : { conversationKey: input.sessionKey }),
      previousResponseId: input.responseId,
      replayBarriers: [],
      createdAt: timestamp,
      lastActivityAt: timestamp,
    });
  }
}

export async function createAccountRuntime(
  electronApp: App,
  features: ProtocolFeatureFlags = DEFAULT_PROTOCOL_FEATURE_FLAGS,
  dataDirectoryOverride?: string,
): Promise<AccountRuntime> {
  const dataDirectory =
    dataDirectoryOverride ??
    resolveApplicationDataDirectory({
      platform: process.platform,
      homeDirectory: electronApp.getPath("home"),
      ...(process.platform === "win32"
        ? { roamingAppDataDirectory: electronApp.getPath("appData") }
        : {}),
    });
  const database = await openMetadataDatabase(path.join(dataDirectory, "metadata.sqlite3"));
  const vaultResult = await openEncryptedCredentialVault({
    store: new FileVaultDocumentStore(path.join(dataDirectory, "credentials.vault.json")),
    keyProtector: createElectronSafeStorageKeyProtector(),
  });
  if (vaultResult.state !== "ready") {
    database.close();
    throw new Error(`Credential vault is ${vaultResult.state}`);
  }

  const clock: Clock = { now: () => new Date() };
  const repository = new SqliteAccountRepository(database);
  const quotaSnapshots = new SqliteQuotaSnapshotRepository(database);
  const routingHistory = new SqliteRoutingHistoryRepository(database);
  const runtimeSessions = new SqliteRuntimeSessionRepository(database);
  const vault = new RequiredCredentialVaultAdapter(vaultResult.vault);
  const enrollment = new AccountEnrollmentService({ repository, vault, clock });
  const authorization = new AccountAuthorizationService({
    browser: createElectronOAuthBrowser(),
    enrollment,
  });
  const refresh = new RefreshCoordinator({
    repository,
    vault,
    client: createOAuthRefreshClient(),
    clock,
  });
  const quotaRefresh = new QuotaRefreshCoordinator({
    repository,
    quotaSnapshots,
    vault,
    probe: createQuotaRefreshProbe(clock, features.quotaProbes),
    clock,
  });
  const actions = new DesktopAccountActions({
    repository,
    quotaSnapshots,
    vault,
    authorization,
    refresh,
    quotaRefresh,
    quotaReset: {
      consume: (input) => consumeCodexQuotaReset(input),
    },
    copyText: (value) => clipboard.writeText(value),
    clock,
  });
  const routingActions = new DesktopRoutingActions({
    accounts: repository,
    manualPins: repository,
    clock,
  });
  const automaticSelector = new DesktopRouterAccountSelector(
    repository,
    repository,
    quotaSnapshots,
    clock,
  );
  const sessionSelector = new SessionAffinitySelector({
    store: new SessionAffinityStore(),
    eligibleAccounts: {
      resolveEligible: (accountId, input) =>
        automaticSelector.select({ ...input, oneRunAccountId: accountId }),
    },
    fallback: automaticSelector,
  });
  return {
    actions,
    routingActions,
    usageActions: new DesktopUsageActions(routingHistory),
    resetNotificationSource: new MetadataResetNotificationSource(repository, quotaSnapshots),
    accountSwitchNotificationSource: new RoutingHistoryAccountSwitchSource(routingHistory),
    routerPorts: {
      selector: sessionSelector,
      credentials: new DesktopRouterCredentialPort(vaultResult.vault),
      events: { append: (event) => routingHistory.appendEvent(event) },
      responseAnchors: new DesktopResponseAnchorOwnership(runtimeSessions, clock),
    },
    dataDirectory,
    storageDiagnostics: {
      databaseSchemaVersion: database.schemaVersion,
      vaultSchemaVersion: VAULT_SCHEMA_VERSION,
    },
    lifecycle: new AccountRuntimeLifecycle(
      authorization,
      refresh,
      quotaRefresh,
      vaultResult.vault,
      database,
    ),
  };
}
