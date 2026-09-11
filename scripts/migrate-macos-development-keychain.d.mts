export interface MigrationVaultDocument {
  readonly schemaVersion: 1;
  readonly keyVersion: 1;
  readonly protectedMasterKey: string;
  readonly keyCheck: Readonly<Record<string, unknown>>;
  readonly records: Readonly<Record<string, unknown>>;
}

export interface MigrationNativeAuthModeDocument {
  readonly schemaVersion: 1;
  readonly mode: "automatic-router" | "native-manual";
  readonly activeAccountId: string | null;
  readonly originalAuthCiphertext: string | null;
  readonly installedAuthSha256: string | null;
  readonly operation: "installing" | "restoring" | "removing-active" | null;
  readonly updatedAt: string;
}

export type MigrationHelperInvocation = (
  mode: "probe" | "rewrap" | "probe-native-auth" | "rewrap-native-auth",
  applicationName: string,
  input: Readonly<Record<string, unknown>>,
) => Promise<Readonly<Record<string, unknown>>>;

export type PreparedKeychainMigration =
  | { readonly state: "already-migrated" }
  | { readonly state: "migration-required"; readonly document: MigrationVaultDocument };

export type PreparedNativeAuthBackupMigration =
  | { readonly state: "not-required" | "already-migrated" }
  | {
      readonly state: "migration-required";
      readonly document: MigrationNativeAuthModeDocument;
    };

export const CURRENT_SAFE_STORAGE_APPLICATION_NAME: "Codex Switcher";
export const LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME: "codex-multi-account-auto-switcher";

export function parseMigrationVaultDocument(raw: string): MigrationVaultDocument;
export function parseNativeAuthModeDocument(raw: string): MigrationNativeAuthModeDocument;
export function prepareKeychainMigration(
  document: MigrationVaultDocument,
  invokeHelper: MigrationHelperInvocation,
): Promise<PreparedKeychainMigration>;
export function prepareNativeAuthBackupMigration(
  document: MigrationNativeAuthModeDocument,
  invokeHelper: MigrationHelperInvocation,
): Promise<PreparedNativeAuthBackupMigration>;
