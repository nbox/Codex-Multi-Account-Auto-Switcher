export interface EncryptedEnvelope {
  readonly version: 1;
  readonly algorithm: "aes-256-gcm";
  readonly nonce: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

export interface VaultDocument {
  readonly schemaVersion: typeof VAULT_SCHEMA_VERSION;
  readonly keyVersion: 1;
  readonly protectedMasterKey: string;
  readonly keyCheck: EncryptedEnvelope;
  readonly records: Readonly<Record<string, EncryptedEnvelope>>;
}

export interface VaultDocumentStore {
  load(): Promise<unknown>;
  save(document: VaultDocument): Promise<void>;
}
export const VAULT_SCHEMA_VERSION = 1 as const;
