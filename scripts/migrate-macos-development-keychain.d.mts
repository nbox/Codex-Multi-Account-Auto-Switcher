export interface MigrationVaultDocument {
  readonly schemaVersion: 1;
  readonly keyVersion: 1;
  readonly protectedMasterKey: string;
  readonly keyCheck: Readonly<Record<string, unknown>>;
  readonly records: Readonly<Record<string, unknown>>;
}

export type MigrationHelperInvocation = (
  mode: "probe" | "rewrap",
  applicationName: string,
  input: Readonly<Record<string, unknown>>,
) => Promise<Readonly<Record<string, unknown>>>;

export type PreparedKeychainMigration =
  | { readonly state: "already-migrated" }
  | { readonly state: "migration-required"; readonly document: MigrationVaultDocument };

export const CURRENT_SAFE_STORAGE_APPLICATION_NAME: "Codex Switcher";
export const LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME: "codex-multi-account-auto-switcher";

export function parseMigrationVaultDocument(raw: string): MigrationVaultDocument;
export function prepareKeychainMigration(
  document: MigrationVaultDocument,
  invokeHelper: MigrationHelperInvocation,
): Promise<PreparedKeychainMigration>;
