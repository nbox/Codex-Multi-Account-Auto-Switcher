import { accountId as parseAccountId, type AccountId } from "@codex-switcher/core";
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

import {
  VaultError,
  type CredentialVault,
  type MasterKeyProtector,
  type OAuthCredentialSecret,
  type VaultOpenResult,
} from "./vault-types.js";
import type { EncryptedEnvelope, VaultDocument, VaultDocumentStore } from "./vault-document.js";

const MASTER_KEY_BYTES = 32;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const MAX_PROTECTED_KEY_BYTES = 64 * 1024;
const MAX_CIPHERTEXT_BYTES = 1024 * 1024;
const KEY_CHECK_PLAINTEXT = Buffer.from("codex-switcher-vault-key-check-v1", "utf8");
const KEY_CHECK_AAD = Buffer.from("codex-switcher:vault:1:key-check", "utf8");

export interface VaultRandomSource {
  bytes(size: number): Uint8Array;
}

export interface OpenEncryptedVaultOptions {
  readonly store: VaultDocumentStore;
  readonly keyProtector: MasterKeyProtector;
  readonly random?: VaultRandomSource;
}

const systemRandom: VaultRandomSource = {
  bytes(size) {
    return randomBytes(size);
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

function decodeBase64(value: unknown, maxBytes: number): Buffer | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maxBytes * 2 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    return null;
  }
  const decoded = Buffer.from(value, "base64");
  return decoded.length <= maxBytes && decoded.toString("base64") === value ? decoded : null;
}

function parseEnvelope(value: unknown): EncryptedEnvelope | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["version", "algorithm", "nonce", "ciphertext", "authTag"]) ||
    value["version"] !== 1 ||
    value["algorithm"] !== "aes-256-gcm"
  ) {
    return null;
  }

  const nonce = decodeBase64(value["nonce"], NONCE_BYTES);
  const ciphertext = decodeBase64(value["ciphertext"], MAX_CIPHERTEXT_BYTES);
  const authTag = decodeBase64(value["authTag"], AUTH_TAG_BYTES);
  const valid =
    nonce?.length === NONCE_BYTES && ciphertext !== null && authTag?.length === AUTH_TAG_BYTES;
  nonce?.fill(0);
  ciphertext?.fill(0);
  authTag?.fill(0);

  if (!valid) return null;
  return {
    version: 1,
    algorithm: "aes-256-gcm",
    nonce: value["nonce"] as string,
    ciphertext: value["ciphertext"] as string,
    authTag: value["authTag"] as string,
  };
}

export function parseVaultDocument(value: unknown): VaultDocument | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "schemaVersion",
      "keyVersion",
      "protectedMasterKey",
      "keyCheck",
      "records",
    ]) ||
    value["schemaVersion"] !== 1 ||
    value["keyVersion"] !== 1 ||
    !isRecord(value["records"])
  ) {
    return null;
  }

  const protectedMasterKey = decodeBase64(value["protectedMasterKey"], MAX_PROTECTED_KEY_BYTES);
  protectedMasterKey?.fill(0);
  const keyCheck = parseEnvelope(value["keyCheck"]);
  if (protectedMasterKey === null || keyCheck === null) return null;

  const records: Record<string, EncryptedEnvelope> = {};
  for (const [id, envelopeValue] of Object.entries(value["records"])) {
    try {
      parseAccountId(id);
    } catch {
      return null;
    }
    const envelope = parseEnvelope(envelopeValue);
    if (envelope === null) return null;
    records[id] = envelope;
  }

  return {
    schemaVersion: 1,
    keyVersion: 1,
    protectedMasterKey: value["protectedMasterKey"] as string,
    keyCheck,
    records,
  };
}

function cloneDocument(document: VaultDocument): VaultDocument {
  return {
    ...document,
    keyCheck: { ...document.keyCheck },
    records: Object.fromEntries(
      Object.entries(document.records).map(([id, envelope]) => [id, { ...envelope }]),
    ),
  };
}

function credentialAad(id: AccountId): Buffer {
  return Buffer.from(`codex-switcher:vault:1:credential:${id}`, "utf8");
}

function encryptEnvelope(
  masterKey: Buffer,
  plaintext: Buffer,
  aad: Buffer,
  random: VaultRandomSource,
): EncryptedEnvelope {
  const nonce = Buffer.from(random.bytes(NONCE_BYTES));
  if (nonce.length !== NONCE_BYTES) {
    nonce.fill(0);
    throw new TypeError(`Random source must return exactly ${NONCE_BYTES} bytes`);
  }
  try {
    const cipher = createCipheriv("aes-256-gcm", masterKey, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    try {
      return {
        version: 1,
        algorithm: "aes-256-gcm",
        nonce: nonce.toString("base64"),
        ciphertext: ciphertext.toString("base64"),
        authTag: authTag.toString("base64"),
      };
    } finally {
      ciphertext.fill(0);
      authTag.fill(0);
    }
  } finally {
    nonce.fill(0);
  }
}

function decryptEnvelope(masterKey: Buffer, envelope: EncryptedEnvelope, aad: Buffer): Buffer {
  const nonce = decodeBase64(envelope.nonce, NONCE_BYTES);
  const ciphertext = decodeBase64(envelope.ciphertext, MAX_CIPHERTEXT_BYTES);
  const authTag = decodeBase64(envelope.authTag, AUTH_TAG_BYTES);
  if (nonce === null || ciphertext === null || authTag === null) {
    nonce?.fill(0);
    ciphertext?.fill(0);
    authTag?.fill(0);
    throw new TypeError("Encrypted envelope encoding is invalid");
  }

  try {
    const decipher = createDecipheriv("aes-256-gcm", masterKey, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } finally {
    nonce.fill(0);
    ciphertext.fill(0);
    authTag.fill(0);
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_CIPHERTEXT_BYTES;
}

function parseCredential(value: unknown): OAuthCredentialSecret | null {
  if (!isRecord(value)) return null;
  const allowedKeys = new Set([
    "accessToken",
    "refreshToken",
    "idToken",
    "expiresAt",
    "accountId",
    "workspaceId",
    "tokenVersion",
  ]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) return null;
  if (
    !isNonEmptyString(value["accessToken"]) ||
    !Number.isSafeInteger(value["tokenVersion"]) ||
    (value["tokenVersion"] as number) < 1
  ) {
    return null;
  }
  for (const key of ["refreshToken", "idToken", "expiresAt", "accountId", "workspaceId"] as const) {
    const field = value[key];
    if (field !== undefined && !isNonEmptyString(field)) return null;
  }

  return value as unknown as OAuthCredentialSecret;
}

function snapshotCredential(secret: OAuthCredentialSecret): OAuthCredentialSecret {
  const credential = parseCredential({ ...secret });
  if (credential === null) {
    throw new VaultError("INVALID_CREDENTIAL", "Credential payload is invalid");
  }
  return credential;
}

function credentialsEqual(left: OAuthCredentialSecret, right: OAuthCredentialSecret): boolean {
  return (
    left.accessToken === right.accessToken &&
    left.refreshToken === right.refreshToken &&
    left.idToken === right.idToken &&
    left.expiresAt === right.expiresAt &&
    left.accountId === right.accountId &&
    left.workspaceId === right.workspaceId &&
    left.tokenVersion === right.tokenVersion
  );
}

class EncryptedCredentialVault implements CredentialVault {
  #document: VaultDocument;
  readonly #masterKey: Buffer;
  readonly #store: VaultDocumentStore;
  readonly #random: VaultRandomSource;
  #closed = false;
  #writeTail: Promise<void> = Promise.resolve();

  public constructor(
    document: VaultDocument,
    masterKey: Buffer,
    store: VaultDocumentStore,
    random: VaultRandomSource,
  ) {
    this.#document = cloneDocument(document);
    this.#masterKey = masterKey;
    this.#store = store;
    this.#random = random;
  }

  public has(id: AccountId): boolean {
    this.#assertOpen();
    return this.#document.records[id] !== undefined;
  }

  public get(id: AccountId): Promise<OAuthCredentialSecret | null> {
    try {
      this.#assertOpen();
      return Promise.resolve(this.#readCredential(id));
    } catch (error) {
      return Promise.reject(
        error instanceof VaultError
          ? error
          : new VaultError("CORRUPT_RECORD", "Credential record could not be authenticated", {
              cause: error,
            }),
      );
    }
  }

  public async put(id: AccountId, secret: OAuthCredentialSecret): Promise<void> {
    this.#assertOpen();
    const credential = snapshotCredential(secret);

    await this.#enqueueWrite(async () => {
      await this.#persistCredential(id, credential);
    });
  }

  public async putIfUnchanged(
    id: AccountId,
    expectedFullSecret: OAuthCredentialSecret,
    next: OAuthCredentialSecret,
  ): Promise<boolean> {
    this.#assertOpen();
    const expected = snapshotCredential(expectedFullSecret);
    const replacement = snapshotCredential(next);

    return this.#enqueueWrite(async () => {
      const current = this.#readCredential(id);
      if (current === null || !credentialsEqual(current, expected)) return false;
      await this.#persistCredential(id, replacement);
      return true;
    });
  }

  public async remove(id: AccountId): Promise<boolean> {
    this.#assertOpen();
    return this.#enqueueWrite(async () => {
      if (this.#document.records[id] === undefined) return false;
      const records = { ...this.#document.records };
      delete records[id];
      await this.#persist({ ...this.#document, records });
      return true;
    });
  }

  public async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#writeTail;
    this.#masterKey.fill(0);
  }

  #readCredential(id: AccountId): OAuthCredentialSecret | null {
    const envelope = this.#document.records[id];
    if (envelope === undefined) return null;

    let plaintext: Buffer | undefined;
    try {
      plaintext = decryptEnvelope(this.#masterKey, envelope, credentialAad(id));
      const parsed: unknown = JSON.parse(plaintext.toString("utf8"));
      const credential = parseCredential(parsed);
      if (credential === null) throw new TypeError("Credential payload is invalid");
      return credential;
    } catch (error) {
      throw new VaultError("CORRUPT_RECORD", "Credential record could not be authenticated", {
        cause: error,
      });
    } finally {
      plaintext?.fill(0);
    }
  }

  async #persistCredential(id: AccountId, credential: OAuthCredentialSecret): Promise<void> {
    const plaintext = Buffer.from(JSON.stringify(credential), "utf8");
    try {
      const envelope = encryptEnvelope(this.#masterKey, plaintext, credentialAad(id), this.#random);
      await this.#persist({
        ...this.#document,
        records: { ...this.#document.records, [id]: envelope },
      });
    } finally {
      plaintext.fill(0);
    }
  }

  async #persist(document: VaultDocument): Promise<void> {
    try {
      await this.#store.save(cloneDocument(document));
      this.#document = cloneDocument(document);
    } catch (error) {
      throw new VaultError("PERSISTENCE_UNAVAILABLE", "Credential vault could not be saved", {
        cause: error,
      });
    }
  }

  #assertOpen(): void {
    if (this.#closed) throw new VaultError("VAULT_CLOSED", "Credential vault is closed");
  }

  #enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#writeTail.then(operation);
    this.#writeTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

async function initializeVault(
  options: OpenEncryptedVaultOptions,
  random: VaultRandomSource,
): Promise<VaultOpenResult> {
  const masterKey = Buffer.from(random.bytes(MASTER_KEY_BYTES));
  if (masterKey.length !== MASTER_KEY_BYTES) {
    masterKey.fill(0);
    throw new TypeError(`Random source must return exactly ${MASTER_KEY_BYTES} bytes`);
  }

  let protectedMasterKey: Uint8Array | undefined;
  try {
    try {
      protectedMasterKey = await options.keyProtector.protect(masterKey);
    } catch {
      masterKey.fill(0);
      return { state: "locked", reason: "master-key-protect-failed" };
    }
    if (protectedMasterKey.length === 0 || protectedMasterKey.length > MAX_PROTECTED_KEY_BYTES) {
      masterKey.fill(0);
      return { state: "locked", reason: "master-key-protect-failed" };
    }
    const document: VaultDocument = {
      schemaVersion: 1,
      keyVersion: 1,
      protectedMasterKey: Buffer.from(protectedMasterKey).toString("base64"),
      keyCheck: encryptEnvelope(masterKey, KEY_CHECK_PLAINTEXT, KEY_CHECK_AAD, random),
      records: {},
    };
    try {
      await options.store.save(cloneDocument(document));
    } catch {
      masterKey.fill(0);
      return { state: "unavailable", reason: "persistence-unavailable" };
    }
    return {
      state: "ready",
      vault: new EncryptedCredentialVault(document, masterKey, options.store, random),
    };
  } catch {
    masterKey.fill(0);
    return { state: "corrupt", reason: "invalid-document" };
  } finally {
    protectedMasterKey?.fill(0);
  }
}

export async function openEncryptedCredentialVault(
  options: OpenEncryptedVaultOptions,
): Promise<VaultOpenResult> {
  if (!options.keyProtector.isAvailable()) {
    return { state: "locked", reason: "key-protection-unavailable" };
  }

  let loaded: unknown;
  try {
    loaded = await options.store.load();
  } catch {
    return { state: "unavailable", reason: "persistence-unavailable" };
  }
  const random = options.random ?? systemRandom;
  if (loaded === null) return initializeVault(options, random);

  const document = parseVaultDocument(loaded);
  if (document === null) return { state: "corrupt", reason: "invalid-document" };
  const protectedMasterKey = decodeBase64(document.protectedMasterKey, MAX_PROTECTED_KEY_BYTES);
  if (protectedMasterKey === null) return { state: "corrupt", reason: "invalid-document" };

  let unprotected: Uint8Array | undefined;
  let masterKey: Buffer | undefined;
  try {
    unprotected = await options.keyProtector.unprotect(protectedMasterKey);
    if (unprotected.length !== MASTER_KEY_BYTES) {
      return { state: "locked", reason: "master-key-unprotect-failed" };
    }
    masterKey = Buffer.from(unprotected);
  } catch {
    return { state: "locked", reason: "master-key-unprotect-failed" };
  } finally {
    protectedMasterKey.fill(0);
    unprotected?.fill(0);
  }

  try {
    const keyCheck = decryptEnvelope(masterKey, document.keyCheck, KEY_CHECK_AAD);
    const verified =
      keyCheck.length === KEY_CHECK_PLAINTEXT.length &&
      timingSafeEqual(keyCheck, KEY_CHECK_PLAINTEXT);
    keyCheck.fill(0);
    if (!verified) {
      masterKey.fill(0);
      return { state: "corrupt", reason: "key-verification-failed" };
    }
  } catch {
    masterKey.fill(0);
    return { state: "corrupt", reason: "key-verification-failed" };
  }

  return {
    state: "ready",
    vault: new EncryptedCredentialVault(document, masterKey, options.store, random),
  };
}
