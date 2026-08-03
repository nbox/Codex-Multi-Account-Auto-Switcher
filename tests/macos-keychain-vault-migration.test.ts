import { describe, expect, it, vi } from "vitest";

import {
  CURRENT_SAFE_STORAGE_APPLICATION_NAME,
  LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME,
  parseMigrationVaultDocument,
  prepareKeychainMigration,
  type MigrationHelperInvocation,
} from "../scripts/migrate-macos-development-keychain.mjs";

const document = {
  schemaVersion: 1 as const,
  keyVersion: 1 as const,
  protectedMasterKey: Buffer.from("legacy-wrapper").toString("base64"),
  keyCheck: {
    version: 1,
    algorithm: "aes-256-gcm",
    nonce: Buffer.alloc(12).toString("base64"),
    ciphertext: Buffer.from("key-check").toString("base64"),
    authTag: Buffer.alloc(16).toString("base64"),
  },
  records: {
    account: {
      version: 1,
      algorithm: "aes-256-gcm",
      nonce: "unchanged",
      ciphertext: "unchanged",
      authTag: "unchanged",
    },
  },
};

describe("macOS development Keychain migration", () => {
  it("accepts the existing vault without rewriting it when the permanent identity opens it", async () => {
    const invoke = vi.fn<MigrationHelperInvocation>(() => Promise.resolve({ state: "ready" }));

    await expect(prepareKeychainMigration(document, invoke)).resolves.toEqual({
      state: "already-migrated",
    });
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith(
      "probe",
      CURRENT_SAFE_STORAGE_APPLICATION_NAME,
      expect.objectContaining({ protectedMasterKey: document.protectedMasterKey }),
    );
  });

  it("rewraps only the master-key envelope through the legacy identity", async () => {
    const replacement = Buffer.from("current-wrapper").toString("base64");
    const invoke = vi.fn<MigrationHelperInvocation>((mode, applicationName) => {
      if (mode === "probe") return Promise.reject(new Error("current identity mismatch"));
      expect(applicationName).toBe(LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME);
      return Promise.resolve({ state: "wrapped", protectedMasterKey: replacement });
    });

    await expect(prepareKeychainMigration(document, invoke)).resolves.toEqual({
      state: "migration-required",
      document: { ...document, protectedMasterKey: replacement },
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed vaults and helper output before any file write", async () => {
    expect(() => parseMigrationVaultDocument("{}")).toThrow("unsupported structure");
    const invoke = vi.fn<MigrationHelperInvocation>((mode) =>
      mode === "probe"
        ? Promise.reject(new Error("mismatch"))
        : Promise.resolve({ protectedMasterKey: "not base64" }),
    );
    await expect(prepareKeychainMigration(document, invoke)).rejects.toThrow(
      "invalid protected key",
    );
  });
});
