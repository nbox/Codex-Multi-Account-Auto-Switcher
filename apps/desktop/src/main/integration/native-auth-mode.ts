import { accountId, type AccountId, type AccountRepository } from "@codex-switcher/core";
import {
  AccountEnrollmentError,
  extractOAuthIdentity,
  type AccountEnrollmentResult,
  type AccountEnrollmentService,
  type AccountIdentityCredential,
  type AccountMetadataReconciler,
  type OAuthIdentity,
} from "@codex-switcher/auth";
import { atomicWriteFile } from "@codex-switcher/platform-node";
import type { CredentialVault, OAuthCredentialSecret } from "@codex-switcher/storage";
import { safeStorage } from "electron";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const STATE_SCHEMA_VERSION = 1;
const MAX_AUTH_BYTES = 1024 * 1024;

export type IntegrationMode = "automatic-router" | "native-manual";
export type NativeAuthModeErrorCode =
  | "account-not-found"
  | "credential-incomplete"
  | "credential-store-unsupported"
  | "native-auth-missing"
  | "native-auth-drift"
  | "secure-storage-unavailable"
  | "recovery-required"
  | "operation-failed";

interface NativeAuthModeState {
  readonly schemaVersion: 1;
  readonly mode: IntegrationMode;
  readonly activeAccountId: string | null;
  readonly originalAuthCiphertext: string | null;
  readonly installedAuthSha256: string | null;
  readonly operation: "installing" | "restoring" | "removing-active" | null;
  readonly updatedAt: string;
}

export interface NativeAuthModeStatus {
  readonly mode: IntegrationMode;
  readonly activeAccountId: AccountId | null;
  readonly observedAccount: NativeAuthAccountObservation | null;
  readonly available: boolean;
  readonly errorCode: NativeAuthModeErrorCode | null;
}

export interface NativeAuthAccountObservation {
  readonly state: "matched" | "unmanaged";
  readonly accountId: AccountId | null;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly importAvailable: boolean;
}

export interface NativeAuthImportResult {
  readonly account: AccountEnrollmentResult["account"];
  readonly kind: AccountEnrollmentResult["kind"] | "matched";
}

export interface AccountBackgroundWorkControl {
  pause(): Promise<void>;
  resume(): void;
  resumeQuota(): void;
}

export interface NativeAuthSecureStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

export class NativeAuthModeError extends Error {
  public constructor(
    public readonly code: NativeAuthModeErrorCode,
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = "NativeAuthModeError";
  }
}

function initialState(now: () => Date): NativeAuthModeState {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    mode: "automatic-router",
    activeAccountId: null,
    originalAuthCiphertext: null,
    installedAuthSha256: null,
    operation: null,
    updatedAt: now().toISOString(),
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function nonemptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseNativeCredential(raw: string): {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly idToken: string;
  readonly providerAccountId: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new NativeAuthModeError("native-auth-drift", "Native auth JSON is invalid");
  }
  const root = record(parsed);
  const tokens = record(root?.["tokens"]);
  const accessToken = nonemptyString(tokens?.["access_token"]);
  const refreshToken = nonemptyString(tokens?.["refresh_token"]);
  const idToken = nonemptyString(tokens?.["id_token"]);
  const providerAccountId = nonemptyString(tokens?.["account_id"]);
  if (
    root?.["auth_mode"] !== "chatgpt" ||
    accessToken === null ||
    refreshToken === null ||
    idToken === null ||
    providerAccountId === null
  ) {
    throw new NativeAuthModeError(
      "native-auth-drift",
      "Native auth JSON does not contain a complete ChatGPT credential",
    );
  }
  return { accessToken, refreshToken, idToken, providerAccountId };
}

function jwtTimestamp(token: string, claim: "exp" | "iat"): string | undefined {
  const payload = token.split(".")[1];
  if (payload === undefined) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    const timestamp = record(decoded)?.[claim];
    return typeof timestamp === "number" && Number.isSafeInteger(timestamp) && timestamp > 0
      ? new Date(timestamp * 1_000).toISOString()
      : undefined;
  } catch {
    return undefined;
  }
}

function jwtExpiry(token: string): string | undefined {
  return jwtTimestamp(token, "exp");
}

function nativeIdentity(credential: ReturnType<typeof parseNativeCredential>): OAuthIdentity {
  const extracted = extractOAuthIdentity(credential.accessToken, credential.idToken);
  if (
    extracted.providerAccountId !== undefined &&
    extracted.providerAccountId !== credential.providerAccountId
  ) {
    throw new NativeAuthModeError(
      "native-auth-drift",
      "Native auth account identity is inconsistent",
    );
  }
  return {
    ...extracted,
    confidence:
      extracted.email !== undefined &&
      (extracted.confidence === "unknown" || extracted.confidence === "low")
        ? "medium"
        : extracted.confidence,
    providerAccountId: credential.providerAccountId,
  };
}

function identityCanBeImported(identity: OAuthIdentity): boolean {
  return (
    identity.email !== undefined &&
    identity.normalizedEmail !== undefined &&
    identity.confidence !== "unknown" &&
    identity.confidence !== "low"
  );
}

function nativeAuthDocument(credential: OAuthCredentialSecret): string {
  if (
    credential.refreshToken === undefined ||
    credential.idToken === undefined ||
    credential.accountId === undefined
  ) {
    throw new NativeAuthModeError(
      "credential-incomplete",
      "A complete ChatGPT credential is required for native mode",
    );
  }
  return `${JSON.stringify(
    {
      OPENAI_API_KEY: null,
      auth_mode: "chatgpt",
      // `last_refresh` describes the token bundle, not the file installation.
      // Falling back to an old timestamp makes Codex validate opaque bundles
      // instead of incorrectly treating a potentially stale token as fresh.
      last_refresh: jwtTimestamp(credential.accessToken, "iat") ?? new Date(0).toISOString(),
      tokens: {
        id_token: credential.idToken,
        access_token: credential.accessToken,
        refresh_token: credential.refreshToken,
        account_id: credential.accountId,
      },
    },
    null,
    2,
  )}\n`;
}

function decodeState(value: unknown): NativeAuthModeState | null {
  const state = record(value);
  if (
    state?.["schemaVersion"] !== STATE_SCHEMA_VERSION ||
    (state["mode"] !== "automatic-router" && state["mode"] !== "native-manual") ||
    (state["activeAccountId"] !== null && typeof state["activeAccountId"] !== "string") ||
    (state["originalAuthCiphertext"] !== null &&
      typeof state["originalAuthCiphertext"] !== "string") ||
    (state["installedAuthSha256"] !== null && typeof state["installedAuthSha256"] !== "string") ||
    (state["operation"] !== null &&
      state["operation"] !== "installing" &&
      state["operation"] !== "restoring" &&
      state["operation"] !== "removing-active") ||
    typeof state["updatedAt"] !== "string"
  ) {
    return null;
  }
  return state as unknown as NativeAuthModeState;
}

interface ObservedNativeCredential {
  readonly raw: string;
  readonly digest: string;
  readonly credential: ReturnType<typeof parseNativeCredential>;
  readonly identity: OAuthIdentity;
  readonly accountId: AccountId | null;
}

export class NativeAuthModeManager {
  #state: NativeAuthModeState;
  #statusRead: Promise<NativeAuthModeStatus> | null = null;

  private constructor(
    private readonly options: {
      readonly statePath: string;
      readonly authPath: string;
      readonly configPath: string;
      readonly accounts: AccountRepository;
      readonly vault: CredentialVault;
      readonly enrollment?: Pick<AccountEnrollmentService, "importCredential">;
      readonly onImported?: (accountId: AccountId) => Promise<void>;
      readonly ensureFreshCredential?: (accountId: AccountId) => Promise<boolean>;
      readonly background: AccountBackgroundWorkControl;
      readonly metadata?: Pick<AccountMetadataReconciler, "reconcileAccount">;
      readonly secureStorage: NativeAuthSecureStorage;
      readonly platform: NodeJS.Platform;
      readonly now: () => Date;
      readonly writeFile: typeof atomicWriteFile;
      readonly removeFile: (target: string) => Promise<void>;
    },
    state: NativeAuthModeState,
  ) {
    this.#state = state;
  }

  public static async open(options: {
    readonly dataDirectory: string;
    readonly codexHome: string;
    readonly accounts: AccountRepository;
    readonly vault: CredentialVault;
    readonly enrollment?: Pick<AccountEnrollmentService, "importCredential">;
    readonly onImported?: (accountId: AccountId) => Promise<void>;
    readonly ensureFreshCredential?: (accountId: AccountId) => Promise<boolean>;
    readonly background: AccountBackgroundWorkControl;
    readonly metadata?: Pick<AccountMetadataReconciler, "reconcileAccount">;
    readonly secureStorage?: NativeAuthSecureStorage;
    readonly platform?: NodeJS.Platform;
    readonly now?: () => Date;
    readonly writeFile?: typeof atomicWriteFile;
    readonly removeFile?: (target: string) => Promise<void>;
  }): Promise<NativeAuthModeManager> {
    const now = options.now ?? (() => new Date());
    const statePath = path.join(options.dataDirectory, "native-auth-mode.json");
    let state = initialState(now);
    try {
      const parsed = JSON.parse(await fs.readFile(statePath, "utf8")) as unknown;
      state = decodeState(parsed) ?? {
        ...initialState(now),
        operation: "installing",
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        state = { ...initialState(now), operation: "installing" };
      }
    }
    return new NativeAuthModeManager(
      {
        statePath,
        authPath: path.join(options.codexHome, "auth.json"),
        configPath: path.join(options.codexHome, "config.toml"),
        accounts: options.accounts,
        vault: options.vault,
        ...(options.enrollment === undefined ? {} : { enrollment: options.enrollment }),
        ...(options.onImported === undefined ? {} : { onImported: options.onImported }),
        ...(options.ensureFreshCredential === undefined
          ? {}
          : { ensureFreshCredential: options.ensureFreshCredential }),
        background: options.background,
        ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
        secureStorage: options.secureStorage ?? safeStorage,
        platform: options.platform ?? process.platform,
        now,
        writeFile: options.writeFile ?? atomicWriteFile,
        removeFile: options.removeFile ?? fs.unlink,
      },
      state,
    );
  }

  public isNativeManual(): boolean {
    return this.#state.mode === "native-manual" || this.#state.operation !== null;
  }

  public status(): Promise<NativeAuthModeStatus> {
    if (this.#statusRead !== null) return this.#statusRead;
    const read = this.#readStatus().finally(() => {
      if (this.#statusRead === read) this.#statusRead = null;
    });
    this.#statusRead = read;
    return read;
  }

  async #readStatus(): Promise<NativeAuthModeStatus> {
    if (this.#state.operation !== null) {
      return {
        mode: this.#state.mode,
        activeAccountId:
          this.#state.activeAccountId === null ? null : accountId(this.#state.activeAccountId),
        observedAccount: null,
        available: false,
        errorCode: "recovery-required",
      };
    }
    const secureStorageAvailable = this.options.secureStorage.isEncryptionAvailable();
    const storeConfigured = await this.#configuredFileCredentialStoreSupported();
    if (!storeConfigured) {
      return {
        mode: this.#state.mode,
        activeAccountId:
          this.#state.mode === "native-manual" && this.#state.activeAccountId !== null
            ? accountId(this.#state.activeAccountId)
            : null,
        observedAccount: null,
        available: false,
        errorCode: "credential-store-unsupported",
      };
    }
    if (this.#state.mode !== "native-manual") {
      if (!secureStorageAvailable) {
        return {
          mode: this.#state.mode,
          activeAccountId: null,
          observedAccount: null,
          available: false,
          errorCode: "secure-storage-unavailable",
        };
      }
      const storeSupported = await this.#fileCredentialStoreSupported();
      return {
        mode: this.#state.mode,
        activeAccountId: null,
        observedAccount: null,
        available: storeSupported,
        errorCode: storeSupported ? null : "credential-store-unsupported",
      };
    }
    let observed: ObservedNativeCredential;
    try {
      observed = await this.#observeCurrentCredential();
      if (observed.accountId !== null) await this.#synchronizeObservedCredential(observed);
    } catch (error) {
      if (
        error instanceof NativeAuthModeError &&
        error.code === "native-auth-missing" &&
        this.#state.activeAccountId === null
      ) {
        return {
          mode: "native-manual",
          activeAccountId: null,
          observedAccount: null,
          available: secureStorageAvailable,
          errorCode: secureStorageAvailable ? null : "secure-storage-unavailable",
        };
      }
      return {
        mode: this.#state.mode,
        activeAccountId:
          this.#state.activeAccountId === null ? null : accountId(this.#state.activeAccountId),
        observedAccount: null,
        available: false,
        errorCode: error instanceof NativeAuthModeError ? error.code : "operation-failed",
      };
    }
    return {
      mode: this.#state.mode,
      activeAccountId: observed.accountId,
      observedAccount: {
        state: observed.accountId === null ? "unmanaged" : "matched",
        accountId: observed.accountId,
        displayName: observed.identity.displayName ?? null,
        email: observed.identity.email ?? null,
        importAvailable:
          observed.accountId === null &&
          secureStorageAvailable &&
          this.options.enrollment !== undefined &&
          identityCanBeImported(observed.identity),
      },
      available: secureStorageAvailable,
      errorCode: secureStorageAvailable ? null : "secure-storage-unavailable",
    };
  }

  public async importCurrentAccount(): Promise<NativeAuthImportResult> {
    if (this.#state.mode !== "native-manual" || this.#state.operation !== null) {
      throw new NativeAuthModeError(
        "operation-failed",
        "A native Codex account can only be imported in native manual mode",
      );
    }
    if (!this.options.secureStorage.isEncryptionAvailable()) {
      throw new NativeAuthModeError(
        "secure-storage-unavailable",
        "OS-backed encryption is unavailable",
      );
    }
    if (!(await this.#configuredFileCredentialStoreSupported())) {
      throw new NativeAuthModeError(
        "credential-store-unsupported",
        "Codex is not using the file credential store",
      );
    }
    const observed = await this.#observeCurrentCredential();
    if (observed.accountId !== null) {
      await this.#synchronizeObservedCredential(observed);
      const existing = await this.options.accounts.findById(observed.accountId);
      if (existing === null) {
        throw new NativeAuthModeError("account-not-found", "Observed account was not found");
      }
      const marked =
        existing.entity.credentialSource === "codex-auth-file"
          ? existing
          : await this.options.accounts.update(
              {
                ...existing.entity,
                credentialSource: "codex-auth-file",
                updatedAt: this.options.now().toISOString(),
              },
              existing.revision,
            );
      return { account: marked, kind: "matched" };
    }
    if (this.options.enrollment === undefined || !identityCanBeImported(observed.identity)) {
      throw new NativeAuthModeError(
        "credential-incomplete",
        "Native auth identity is insufficient for import",
      );
    }
    let result: AccountEnrollmentResult;
    try {
      result = await this.options.enrollment.importCredential({
        credential: {
          accessToken: observed.credential.accessToken,
          refreshToken: observed.credential.refreshToken,
          idToken: observed.credential.idToken,
          expiresAt: jwtExpiry(observed.credential.accessToken) ?? this.options.now().toISOString(),
          accountId: observed.credential.providerAccountId,
          ...(observed.identity.workspace?.id === undefined
            ? {}
            : { workspaceId: observed.identity.workspace.id }),
        },
        identity: observed.identity,
        credentialSource: "codex-auth-file",
      });
    } catch (error) {
      if (error instanceof AccountEnrollmentError) {
        throw new NativeAuthModeError(
          error.code === "ROLLBACK_REQUIRED"
            ? "recovery-required"
            : error.code === "IDENTITY_INSUFFICIENT"
              ? "credential-incomplete"
              : "native-auth-drift",
          "Native Codex account could not be imported",
          { cause: error },
        );
      }
      throw error;
    }
    const current = await this.#observeCurrentCredential();
    if (
      current.credential.providerAccountId === observed.credential.providerAccountId &&
      current.accountId === result.account.entity.id
    ) {
      await this.#synchronizeObservedCredential(current);
    }
    await this.options.onImported?.(result.account.entity.id).catch(() => undefined);
    return result;
  }

  public async activateAccountWhileStopped(rawAccountId: string): Promise<void> {
    const prepared = await this.#prepareAccount(rawAccountId);
    const beforeState = this.#state;
    let beforeAuth: string | null = null;
    await this.options.background.pause();
    try {
      beforeAuth = await this.#readAuthForReplacement();
      let originalAuthCiphertext = this.#state.originalAuthCiphertext;
      if (this.#state.mode === "native-manual") {
        if (beforeAuth !== null) await this.#synchronizeCurrentCredential();
        else if (this.#state.activeAccountId !== null) {
          throw new NativeAuthModeError("native-auth-missing", "Native auth file is missing");
        }
      } else {
        if (beforeAuth === null) {
          throw new NativeAuthModeError("native-auth-missing", "Native auth file is missing");
        }
        parseNativeCredential(beforeAuth);
        originalAuthCiphertext = this.options.secureStorage
          .encryptString(beforeAuth)
          .toString("base64");
      }
      if (originalAuthCiphertext === null) {
        originalAuthCiphertext = this.options.secureStorage
          .encryptString(prepared.nextAuth)
          .toString("base64");
      }
      await this.#writeState({
        ...this.#state,
        originalAuthCiphertext,
        operation: "installing",
        updatedAt: this.options.now().toISOString(),
      });
      await this.options.writeFile(this.options.authPath, prepared.nextAuth, {
        platform: this.options.platform,
      });
      await this.#writeState({
        schemaVersion: STATE_SCHEMA_VERSION,
        mode: "native-manual",
        activeAccountId: prepared.id,
        originalAuthCiphertext,
        installedAuthSha256: sha256(prepared.nextAuth),
        operation: null,
        updatedAt: this.options.now().toISOString(),
      });
    } catch (error) {
      if (this.#state.operation !== null) {
        try {
          if (beforeAuth === null) {
            await this.options.removeFile(this.options.authPath).catch((removeError: unknown) => {
              if ((removeError as NodeJS.ErrnoException).code !== "ENOENT") throw removeError;
            });
          } else {
            await this.options.writeFile(this.options.authPath, beforeAuth, {
              platform: this.options.platform,
            });
          }
          await this.#writeState(beforeState);
        } catch (compensationError) {
          throw new NativeAuthModeError("recovery-required", "Native auth compensation failed", {
            cause: new AggregateError(
              [
                error instanceof Error ? error : new Error("Native auth activation failed"),
                compensationError instanceof Error
                  ? compensationError
                  : new Error("Native auth compensation failed"),
              ],
              "Native auth activation and compensation failed",
            ),
          });
        }
      }
      throw error;
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  public async preflightAccount(rawAccountId: string): Promise<void> {
    await this.#prepareAccount(rawAccountId);
  }

  public async preflightActiveAccountRemoval(
    rawAccountId: string,
    rawReplacementAccountId: string | null,
  ): Promise<void> {
    const id = accountId(rawAccountId);
    const status = await this.status();
    if (status.mode !== "native-manual" || status.activeAccountId !== id) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "The account is not the active native Codex account",
      );
    }
    if (rawReplacementAccountId !== null) {
      const replacementId = accountId(rawReplacementAccountId);
      if (replacementId === id) {
        throw new NativeAuthModeError(
          "operation-failed",
          "The replacement account must be different",
        );
      }
      await this.#prepareStoredCredential(replacementId);
    }
  }

  /**
   * Relinquishes an active native account before its Switcher profile is removed.
   * Codex must already be stopped. A replacement becomes the new native baseline;
   * without one Codex is deliberately signed out and native mode remains selected.
   */
  public async removeActiveAccountWhileStopped(
    rawAccountId: string,
    rawReplacementAccountId: string | null,
  ): Promise<void> {
    const id = accountId(rawAccountId);
    const replacement =
      rawReplacementAccountId === null
        ? null
        : await this.#prepareStoredCredential(accountId(rawReplacementAccountId));
    if (replacement?.id === id) {
      throw new NativeAuthModeError(
        "operation-failed",
        "The replacement account must be different",
      );
    }

    const beforeState = this.#state;
    let beforeAuth: string | null = null;
    await this.options.background.pause();
    try {
      const observed = await this.#observeCurrentCredential();
      if (observed.accountId !== id) {
        throw new NativeAuthModeError(
          "native-auth-drift",
          "The active native Codex account changed",
        );
      }
      beforeAuth = observed.raw;
      await this.#synchronizeObservedCredential(observed);
      await this.#writeState({
        ...this.#state,
        operation: "removing-active",
        updatedAt: this.options.now().toISOString(),
      });

      if (replacement === null) {
        await this.options.removeFile(this.options.authPath);
        await this.#writeState({
          schemaVersion: STATE_SCHEMA_VERSION,
          mode: "native-manual",
          activeAccountId: null,
          originalAuthCiphertext: null,
          installedAuthSha256: null,
          operation: null,
          updatedAt: this.options.now().toISOString(),
        });
      } else {
        await this.options.writeFile(this.options.authPath, replacement.nextAuth, {
          platform: this.options.platform,
        });
        await this.#writeState({
          schemaVersion: STATE_SCHEMA_VERSION,
          mode: "native-manual",
          activeAccountId: replacement.id,
          originalAuthCiphertext: this.options.secureStorage
            .encryptString(replacement.nextAuth)
            .toString("base64"),
          installedAuthSha256: sha256(replacement.nextAuth),
          operation: null,
          updatedAt: this.options.now().toISOString(),
        });
      }
    } catch (error) {
      if (beforeAuth !== null && this.#state.operation !== null) {
        try {
          await this.options.writeFile(this.options.authPath, beforeAuth, {
            platform: this.options.platform,
          });
          await this.#writeState(beforeState);
        } catch (compensationError) {
          throw new NativeAuthModeError(
            "recovery-required",
            "Active native account removal compensation failed",
            {
              cause: new AggregateError(
                [
                  error instanceof Error ? error : new Error("Active account removal failed"),
                  compensationError instanceof Error
                    ? compensationError
                    : new Error("Active account removal compensation failed"),
                ],
                "Active account removal and compensation failed",
              ),
            },
          );
        }
      }
      throw error;
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  /**
   * Installs a newly authorized credential for the account currently owned by
   * native mode. Codex must already be stopped by the caller. Unlike a normal
   * account switch, the stored OAuth result is authoritative here: syncing the
   * old auth.json first could overwrite a freshly rotated refresh token.
   */
  public async replaceAuthorizedActiveCredentialWhileStopped(
    rawAccountId: string,
  ): Promise<boolean> {
    const id = accountId(rawAccountId);
    if (this.#state.mode !== "native-manual") return false;
    const prepared = await this.#prepareStoredCredential(id);
    const beforeState = this.#state;
    let beforeAuth: string | null = null;
    await this.options.background.pause();
    try {
      beforeAuth = await this.#readAuthForReplacement();
      if (beforeAuth !== null) {
        let current: ReturnType<typeof parseNativeCredential> | null = null;
        try {
          current = parseNativeCredential(beforeAuth);
        } catch {
          // A logged-out or incomplete auth document is recoverable after an
          // explicit successful OAuth flow for the same active account.
        }
        if (current !== null && current.providerAccountId !== prepared.providerAccountId) {
          throw new NativeAuthModeError(
            "native-auth-drift",
            "Native auth belongs to a different account",
          );
        }
        if (current === null && this.#state.activeAccountId !== id) return false;
      }
      await this.#writeState({
        ...this.#state,
        operation: "installing",
        updatedAt: this.options.now().toISOString(),
      });
      await this.options.writeFile(this.options.authPath, prepared.nextAuth, {
        platform: this.options.platform,
      });
      await this.#writeState({
        ...beforeState,
        activeAccountId: id,
        installedAuthSha256: sha256(prepared.nextAuth),
        operation: null,
        updatedAt: this.options.now().toISOString(),
      });
      return true;
    } catch (error) {
      if (this.#state.operation !== null) {
        try {
          if (beforeAuth === null) {
            await this.options.removeFile(this.options.authPath).catch((removeError: unknown) => {
              if ((removeError as NodeJS.ErrnoException).code !== "ENOENT") throw removeError;
            });
          } else {
            await this.options.writeFile(this.options.authPath, beforeAuth, {
              platform: this.options.platform,
            });
          }
          await this.#writeState(beforeState);
        } catch (compensationError) {
          throw new NativeAuthModeError(
            "recovery-required",
            "Authorized native credential compensation failed",
            {
              cause: new AggregateError(
                [
                  error instanceof Error
                    ? error
                    : new Error("Authorized native credential installation failed"),
                  compensationError instanceof Error
                    ? compensationError
                    : new Error("Authorized native credential compensation failed"),
                ],
                "Authorized native credential installation and compensation failed",
              ),
            },
          );
        }
      }
      throw error;
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  async #prepareAccount(rawAccountId: string): Promise<{
    readonly id: AccountId;
    readonly nextAuth: string;
  }> {
    const prepared = await this.#prepareStoredCredential(accountId(rawAccountId));
    const current = await this.#readAuthForReplacement();
    if (current === null) {
      if (this.#state.mode !== "native-manual" || this.#state.activeAccountId !== null) {
        throw new NativeAuthModeError("native-auth-missing", "Native auth file is missing");
      }
    } else {
      parseNativeCredential(current);
    }
    return { id: prepared.id, nextAuth: prepared.nextAuth };
  }

  async #prepareStoredCredential(id: AccountId): Promise<{
    readonly id: AccountId;
    readonly nextAuth: string;
    readonly providerAccountId: string;
  }> {
    if (this.#state.operation !== null) {
      throw new NativeAuthModeError("recovery-required", "Native mode recovery is required");
    }
    if (!this.options.secureStorage.isEncryptionAvailable()) {
      throw new NativeAuthModeError(
        "secure-storage-unavailable",
        "OS-backed encryption is unavailable",
      );
    }
    if (!(await this.#configuredFileCredentialStoreSupported())) {
      throw new NativeAuthModeError(
        "credential-store-unsupported",
        "Codex is not using the file credential store",
      );
    }
    if ((await this.options.accounts.findById(id)) === null) {
      throw new NativeAuthModeError("account-not-found", "Account was not found");
    }
    const ownedByRunningNativeCodex =
      this.#state.mode === "native-manual" && this.#state.activeAccountId === id;
    if (
      !ownedByRunningNativeCodex &&
      this.options.ensureFreshCredential !== undefined &&
      !(await this.options.ensureFreshCredential(id))
    ) {
      throw new NativeAuthModeError(
        "credential-incomplete",
        "Account credential could not be refreshed",
      );
    }
    const selected = await this.options.vault.get(id);
    if (selected === null || selected.accountId === undefined) {
      throw new NativeAuthModeError("credential-incomplete", "Account credential is missing");
    }
    return {
      id,
      nextAuth: nativeAuthDocument(selected),
      providerAccountId: selected.accountId,
    };
  }

  public async restoreAutomaticWhileStopped(): Promise<void> {
    if (this.#state.mode === "automatic-router" && this.#state.operation === null) {
      this.options.background.resume();
      return;
    }
    const encrypted = this.#state.originalAuthCiphertext;
    if (encrypted === null || !this.options.secureStorage.isEncryptionAvailable()) {
      throw new NativeAuthModeError(
        "recovery-required",
        "Original native credential backup is unavailable",
      );
    }
    const beforeState = this.#state;
    await this.options.background.pause();
    const beforeAuth = await this.#readAuth();
    try {
      if (this.#state.mode === "native-manual" && this.#state.operation === null) {
        await this.#synchronizeCurrentCredential();
      }
      await this.#writeState({
        ...this.#state,
        operation: "restoring",
        updatedAt: this.options.now().toISOString(),
      });
      const original = this.options.secureStorage.decryptString(Buffer.from(encrypted, "base64"));
      parseNativeCredential(original);
      await this.options.writeFile(this.options.authPath, original, {
        platform: this.options.platform,
      });
      await this.#writeState(initialState(this.options.now));
    } catch (error) {
      if (this.#state.operation !== null) {
        try {
          await this.options.writeFile(this.options.authPath, beforeAuth, {
            platform: this.options.platform,
          });
          await this.#writeState(beforeState);
        } catch (compensationError) {
          throw new NativeAuthModeError(
            "recovery-required",
            "Native auth restoration compensation failed",
            {
              cause: new AggregateError(
                [
                  error instanceof Error ? error : new Error("Native auth restoration failed"),
                  compensationError instanceof Error
                    ? compensationError
                    : new Error("Native auth restoration compensation failed"),
                ],
                "Native auth restoration and compensation failed",
              ),
            },
          );
        }
      }
      throw error;
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  #resumeBackgroundAfterMutation(): void {
    if (this.#state.operation !== null) return;
    if (this.#state.mode === "automatic-router") this.options.background.resume();
    else this.options.background.resumeQuota();
  }

  async #synchronizeCurrentCredential(): Promise<void> {
    const observed = await this.#observeCurrentCredential();
    if (observed.accountId === null) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "Native auth belongs to an account that has not been imported",
      );
    }
    await this.#synchronizeObservedCredential(observed);
  }

  async #observeCurrentCredential(): Promise<ObservedNativeCredential> {
    const raw = await this.#readAuth();
    const credential = parseNativeCredential(raw);
    const identity = nativeIdentity(credential);
    const matches: AccountId[] = [];
    for (const { entity } of await this.options.accounts.list()) {
      const stored = await this.options.vault.get(entity.id);
      if (stored?.accountId === credential.providerAccountId) matches.push(entity.id);
    }
    if (matches.length > 1) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "Multiple local accounts match the native Codex identity",
      );
    }
    return {
      raw,
      digest: sha256(raw),
      credential,
      identity,
      accountId: matches[0] ?? null,
    };
  }

  async #synchronizeObservedCredential(observed: ObservedNativeCredential): Promise<void> {
    if (observed.accountId === null) {
      throw new NativeAuthModeError("account-not-found", "Observed account was not found");
    }
    const stored = await this.options.vault.get(observed.accountId);
    if (
      stored === null ||
      stored.accountId === undefined ||
      stored.accountId !== observed.credential.providerAccountId
    ) {
      throw new NativeAuthModeError("native-auth-drift", "Native auth identity changed");
    }
    if (
      this.#state.activeAccountId === observed.accountId &&
      this.#state.installedAuthSha256 === observed.digest
    ) {
      return;
    }
    const credentialChanged =
      stored.accessToken !== observed.credential.accessToken ||
      stored.refreshToken !== observed.credential.refreshToken ||
      stored.idToken !== observed.credential.idToken;
    if (credentialChanged) {
      const expiresAt = jwtExpiry(observed.credential.accessToken) ?? stored.expiresAt;
      const identityCredential: AccountIdentityCredential = {
        accessToken: observed.credential.accessToken,
        idToken: observed.credential.idToken,
        accountId: observed.credential.providerAccountId,
      };
      await this.options.metadata?.reconcileAccount(observed.accountId, identityCredential);
      await this.options.vault.put(observed.accountId, {
        accessToken: observed.credential.accessToken,
        refreshToken: observed.credential.refreshToken,
        idToken: observed.credential.idToken,
        ...(expiresAt === undefined ? {} : { expiresAt }),
        accountId: stored.accountId,
        ...(stored.workspaceId === undefined ? {} : { workspaceId: stored.workspaceId }),
        tokenVersion: stored.tokenVersion + 1,
      });
    }
    await this.#writeState({
      ...this.#state,
      activeAccountId: observed.accountId,
      installedAuthSha256: observed.digest,
      updatedAt: this.options.now().toISOString(),
    });
  }

  async #fileCredentialStoreSupported(): Promise<boolean> {
    if (!(await this.#configuredFileCredentialStoreSupported())) return false;
    try {
      parseNativeCredential(await this.#readAuth());
      return true;
    } catch {
      return false;
    }
  }

  async #configuredFileCredentialStoreSupported(): Promise<boolean> {
    let config = "";
    try {
      config = await fs.readFile(this.options.configPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
    const assignments = config.match(/^\s*cli_auth_credentials_store\s*=/gmu) ?? [];
    const match =
      /^\s*cli_auth_credentials_store\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')\s*(?:#.*)?$/mu.exec(
        config,
      );
    if (assignments.length > 1 || (assignments.length === 1 && match === null)) return false;
    const store = match?.[1] ?? match?.[2];
    if (store === "keyring") return false;
    if (store !== undefined && store !== "file" && store !== "auto") return false;
    // Codex `auto` prefers the OS credential store when one is available. On
    // Windows that may be Credential Manager, which this manager cannot read or
    // replace through auth.json. Requiring an explicit file setting prevents a
    // successful-looking switch from leaving Codex on a different credential.
    if (this.options.platform === "win32" && store !== "file") return false;
    return true;
  }

  async #readAuthForReplacement(): Promise<string | null> {
    let stat;
    try {
      stat = await fs.lstat(this.options.authPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > MAX_AUTH_BYTES) {
      throw new NativeAuthModeError("native-auth-drift", "Native auth path is unsafe");
    }
    return fs.readFile(this.options.authPath, "utf8");
  }

  async #readAuth(): Promise<string> {
    let stat;
    try {
      stat = await fs.lstat(this.options.authPath);
    } catch {
      throw new NativeAuthModeError("native-auth-missing", "Native auth file is missing");
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > MAX_AUTH_BYTES) {
      throw new NativeAuthModeError("native-auth-drift", "Native auth path is unsafe");
    }
    return fs.readFile(this.options.authPath, "utf8");
  }

  async #writeState(state: NativeAuthModeState): Promise<void> {
    await this.options.writeFile(this.options.statePath, `${JSON.stringify(state, null, 2)}\n`, {
      platform: this.options.platform,
    });
    this.#state = state;
  }
}
