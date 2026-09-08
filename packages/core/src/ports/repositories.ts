import type { ManagedAccount } from "../domain/account.js";
import type { AccountModelCapability } from "../domain/model-capability.js";
import type { AccountId, RequestId, RuntimeSessionId } from "../domain/ids.js";
import type { AccountQuotaSnapshot } from "../domain/quota.js";
import type {
  AutomaticRoutingPolicy,
  RoutingDecision,
  RoutingEvent,
  RuntimeSession,
} from "../domain/routing.js";
import type { ResponseTokenUsage, TokenUsageAggregate } from "../domain/token-usage.js";
import type { RoutingUsageAggregate } from "../domain/routing-usage.js";

export interface AccountRepository {
  list(): Promise<readonly VersionedEntity<ManagedAccount>[]>;
  findById(id: AccountId): Promise<VersionedEntity<ManagedAccount> | null>;
  findByNormalizedEmail(normalizedEmail: string): Promise<VersionedEntity<ManagedAccount> | null>;
  create(account: ManagedAccount): Promise<VersionedEntity<ManagedAccount>>;
  update(
    account: ManagedAccount,
    expectedRevision: number,
  ): Promise<VersionedEntity<ManagedAccount>>;
  remove(id: AccountId, expectedRevision: number): Promise<boolean>;
}

export interface ManualPinRepository {
  getGlobalManualPin(): Promise<AccountId | null>;
  setGlobalManualPin(accountId: AccountId | null, updatedAt: string): Promise<void>;
}

export interface AutomaticRoutingPolicyRepository {
  get(): Promise<AutomaticRoutingPolicy>;
  save(policy: AutomaticRoutingPolicy): Promise<void>;
}

export interface AccountModelCapabilityRepository {
  find(accountId: AccountId, model: string): Promise<AccountModelCapability | null>;
  listForAccount(accountId: AccountId): Promise<readonly AccountModelCapability[]>;
  replaceLiveCatalog(input: {
    readonly accountId: AccountId;
    readonly models: readonly string[];
    readonly observedAt: string;
    readonly expiresAt: string;
  }): Promise<void>;
  recordRejection(capability: AccountModelCapability): Promise<void>;
}

export interface TokenUsageRepository {
  record(usage: ResponseTokenUsage): Promise<boolean>;
  summarize(startAt: string, endAt: string): Promise<TokenUsageAggregate>;
  clear(): Promise<number>;
}

export interface RoutingUsageRepository {
  summarize(startAt: string, endAt: string): Promise<RoutingUsageAggregate>;
}

export interface VersionedEntity<T> {
  readonly entity: T;
  readonly revision: number;
}

export interface QuotaSnapshotRepository {
  latestForAccount(
    accountId: AccountId,
    modelFamily?: string,
  ): Promise<AccountQuotaSnapshot | null>;
  save(snapshot: AccountQuotaSnapshot): Promise<void>;
}

export interface RuntimeSessionRepository {
  findById(id: RuntimeSessionId): Promise<RuntimeSession | null>;
  findByPreviousResponseId(previousResponseId: string): Promise<RuntimeSession | null>;
  save(session: RuntimeSession): Promise<void>;
}

export interface RoutingHistoryRepository {
  appendDecision(requestId: RequestId, decision: RoutingDecision): Promise<void>;
  appendEvent(event: RoutingEvent): Promise<void>;
  listEvents(requestId: RequestId): Promise<readonly RoutingEvent[]>;
  listRecentEvents(limit: number): Promise<readonly RoutingEvent[]>;
}

export interface MetadataTransaction {
  readonly accounts: AccountRepository;
  readonly quotaSnapshots: QuotaSnapshotRepository;
  readonly runtimeSessions: RuntimeSessionRepository;
  readonly routingHistory: RoutingHistoryRepository;
}

export interface MetadataStore extends MetadataTransaction {
  transaction<T>(operation: (repositories: MetadataTransaction) => Promise<T>): Promise<T>;
}
