import { describe, expect, it, vi } from "vitest";

import {
  CURRENT_SAFE_STORAGE_APPLICATION_NAME,
  LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME,
  parseMigrationVaultDocument,
  parseNativeAuthModeDocument,
  prepareKeychainMigration,
  prepareNativeAuthBackupMigration,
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

const nativeAuthDocument = {
  schemaVersion: 1 as const,
  mode: "native-manual" as const,
  activeAccountId: "00000000-0000-4000-8000-000000000071",
  originalAuthCiphertext: Buffer.from("legacy-native-auth").toString("base64"),
  installedAuthSha256: "a".repeat(64),
  operation: null,
  updatedAt: "2026-09-09T00:00:00.000Z",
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

  it("accepts an existing native auth backup encrypted by the permanent identity", async () => {
    const invoke = vi.fn<MigrationHelperInvocation>(() => Promise.resolve({ state: "ready" }));

    await expect(prepareNativeAuthBackupMigration(nativeAuthDocument, invoke)).resolves.toEqual({
      state: "already-migrated",
    });
    expect(invoke).toHaveBeenCalledWith(
      "probe-native-auth",
      CURRENT_SAFE_STORAGE_APPLICATION_NAME,
      { ciphertext: nativeAuthDocument.originalAuthCiphertext },
    );
  });

  it("rewraps the independent native auth backup through the legacy identity", async () => {
    const replacement = Buffer.from("current-native-auth").toString("base64");
    const invoke = vi.fn<MigrationHelperInvocation>((mode, applicationName) => {
      if (mode === "probe-native-auth") return Promise.reject(new Error("current mismatch"));
      expect(mode).toBe("rewrap-native-auth");
      expect(applicationName).toBe(LEGACY_DEVELOPMENT_SAFE_STORAGE_APPLICATION_NAME);
      return Promise.resolve({ state: "wrapped", ciphertext: replacement });
    });

    await expect(prepareNativeAuthBackupMigration(nativeAuthDocument, invoke)).resolves.toEqual({
      state: "migration-required",
      document: { ...nativeAuthDocument, originalAuthCiphertext: replacement },
    });
  });

  it("skips native auth migration when there is no encrypted backup", async () => {
    const invoke = vi.fn<MigrationHelperInvocation>();

    await expect(
      prepareNativeAuthBackupMigration(
        { ...nativeAuthDocument, originalAuthCiphertext: null },
        invoke,
      ),
    ).resolves.toEqual({ state: "not-required" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("rejects malformed native auth mode state and helper output", async () => {
    expect(() => parseNativeAuthModeDocument("{}")).toThrow("unsupported structure");
    const invoke = vi.fn<MigrationHelperInvocation>((mode) =>
      mode === "probe-native-auth"
        ? Promise.reject(new Error("mismatch"))
        : Promise.resolve({ ciphertext: "not base64" }),
    );
    await expect(prepareNativeAuthBackupMigration(nativeAuthDocument, invoke)).rejects.toThrow(
      "invalid native auth ciphertext",
    );
  });
});
