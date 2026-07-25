import { describe, expect, it } from "vitest";

import {
  SafeStorageMasterKeyProtector,
  type SafeStorageApi,
} from "./safe-storage-master-key-protector.js";

class FakeSafeStorage implements SafeStorageApi {
  public available = true;
  public lastPlaintext: string | undefined;

  public isEncryptionAvailable(): boolean {
    return this.available;
  }

  public encryptString(plaintext: string): Buffer {
    this.lastPlaintext = plaintext;
    return Buffer.from(plaintext, "utf8").reverse();
  }

  public decryptString(ciphertext: Buffer): string {
    return Buffer.from(ciphertext).reverse().toString("utf8");
  }
}

describe("SafeStorageMasterKeyProtector", () => {
  it("passes only a base64 master key through the Electron safeStorage boundary", async () => {
    const safeStorage = new FakeSafeStorage();
    const protector = new SafeStorageMasterKeyProtector(safeStorage);
    const key = Uint8Array.from({ length: 32 }, (_, index) => index);

    const protectedKey = await protector.protect(key);
    const unprotectedKey = await protector.unprotect(protectedKey);
    expect(Buffer.from(unprotectedKey)).toEqual(Buffer.from(key));
    expect(safeStorage.lastPlaintext).toBe(Buffer.from(key).toString("base64"));
    expect(protector.isAvailable()).toBe(true);
  });

  it("rejects malformed plaintext returned by safeStorage", async () => {
    const protector = new SafeStorageMasterKeyProtector({
      isEncryptionAvailable: () => true,
      encryptString: () => Buffer.from([1]),
      decryptString: () => "not base64",
    });

    await expect(protector.unprotect(new Uint8Array([1]))).rejects.toThrow(
      "invalid protected master key",
    );
  });
});
