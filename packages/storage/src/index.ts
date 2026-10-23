export {
  MetadataDatabase,
  openMetadataDatabase,
  type OpenMetadataDatabaseOptions,
} from "./database/metadata-database.js";
export { MigrationError, type MigrationErrorCode } from "./database/migration-runner.js";
export { SqliteContinuationDenyFenceReader } from "./repositories/sqlite-continuation-deny-fence-reader.js";
export { SqliteAccountRepository } from "./repositories/sqlite-account-repository.js";
export { SqliteAutomaticRoutingPolicyRepository } from "./repositories/sqlite-automatic-routing-policy-repository.js";
export { SqliteAccountModelCapabilityRepository } from "./repositories/sqlite-account-model-capability-repository.js";
export { SqliteQuotaSnapshotRepository } from "./repositories/sqlite-quota-snapshot-repository.js";
export { SqliteRoutingHistoryRepository } from "./repositories/sqlite-routing-history-repository.js";
export { SqliteRoutingUsageRepository } from "./repositories/sqlite-routing-usage-repository.js";
export { SqliteRuntimeSessionRepository } from "./repositories/sqlite-runtime-session-repository.js";
export { SqliteTokenUsageRepository } from "./repositories/sqlite-token-usage-repository.js";
export {
  openEncryptedCredentialVault,
  type OpenEncryptedVaultOptions,
  type VaultRandomSource,
} from "./vault/encrypted-vault.js";
export {
  DataMaintenanceError,
  DataMaintenanceService,
  type DataBackupManifest,
  type DataBackupResult,
  type DataBackupScope,
  type DataMaintenanceErrorCode,
  type DataMaintenanceOptions,
  type DataMaintenancePreconditions,
  type DataResetResult,
} from "./maintenance/data-maintenance.js";
export {
  DEFAULT_USAGE_HISTORY_BUDGET_BYTES,
  SqliteUsageHistoryMaintenance,
  USAGE_HISTORY_BUDGET_PRESETS,
  type UsageHistoryMaintenanceOptions,
  type UsageHistoryMaintenanceResult,
  type UsageHistoryStorageStatus,
} from "./maintenance/usage-history-maintenance.js";
export {
  FileVaultDocumentStore,
  type FileVaultDocumentStoreOptions,
} from "./vault/file-vault-document-store.js";
export {
  VaultError,
  type CredentialVault,
  type MasterKeyProtector,
  type OAuthCredentialSecret,
  type VaultErrorCode,
  type VaultOpenResult,
} from "./vault/vault-types.js";
export { VAULT_SCHEMA_VERSION, type VaultDocumentStore } from "./vault/vault-document.js";
