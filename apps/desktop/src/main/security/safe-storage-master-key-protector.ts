import type { MasterKeyProtector } from "@codex-switcher/storage";

export interface SafeStorageApi {
  isEncryptionAvailable(): boolean;
  encryptString(plaintext: string): Buffer;
  decryptString(ciphertext: Buffer): string;
}

function decodeCanonicalBase64(value: string): Uint8Array {
  if (
    value.length === 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    throw new TypeError("safeStorage returned an invalid protected master key");
  }
  const decoded = Buffer.from(value, "base64");
  if (decoded.toString("base64") !== value) {
    decoded.fill(0);
    throw new TypeError("safeStorage returned a non-canonical protected master key");
  }
  return decoded;
}

export class SafeStorageMasterKeyProtector implements MasterKeyProtector {
  public constructor(private readonly safeStorage: SafeStorageApi) {}

  public isAvailable(): boolean {
    return this.safeStorage.isEncryptionAvailable();
  }

  public protect(masterKey: Uint8Array): Promise<Uint8Array> {
    try {
      const plaintext = Buffer.from(masterKey).toString("base64");
      return Promise.resolve(this.safeStorage.encryptString(plaintext));
    } catch (error) {
      return Promise.reject(
        error instanceof Error
          ? error
          : new Error("safeStorage key protection failed", { cause: error }),
      );
    }
  }

  public unprotect(protectedMasterKey: Uint8Array): Promise<Uint8Array> {
    try {
      const plaintext = this.safeStorage.decryptString(Buffer.from(protectedMasterKey));
      return Promise.resolve(decodeCanonicalBase64(plaintext));
    } catch (error) {
      return Promise.reject(
        error instanceof Error
          ? error
          : new Error("safeStorage key unprotection failed", { cause: error }),
      );
    }
  }
}
