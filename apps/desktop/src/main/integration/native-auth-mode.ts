import { accountId, type AccountId, type AccountRepository } from "@codex-switcher/core";
import type { AccountIdentityCredential, AccountMetadataReconciler } from "@codex-switcher/auth";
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
  readonly operation: "installing" | "restoring" | null;
  readonly updatedAt: string;
}

export interface NativeAuthModeStatus {
  readonly mode: IntegrationMode;
  readonly activeAccountId: AccountId | null;
  readonly available: boolean;
  readonly errorCode: NativeAuthModeErrorCode | null;
}

export interface AccountBackgroundWorkControl {
  pause(): Promise<void>;
  resume(): void;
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

function jwtExpiry(token: string): string | undefined {
  const payload = token.split(".")[1];
  if (payload === undefined) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    const exp = record(decoded)?.["exp"];
    return typeof exp === "number" && Number.isSafeInteger(exp) && exp > 0
      ? new Date(exp * 1_000).toISOString()
      : undefined;
  } catch {
    return undefined;
  }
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
      last_refresh: new Date().toISOString(),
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
      state["operation"] !== "restoring") ||
    typeof state["updatedAt"] !== "string"
  ) {
    return null;
  }
  return state as unknown as NativeAuthModeState;
}

export class NativeAuthModeManager {
  #state: NativeAuthModeState;

  private constructor(
    private readonly options: {
      readonly statePath: string;
      readonly authPath: string;
      readonly configPath: string;
      readonly accounts: AccountRepository;
      readonly vault: CredentialVault;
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

  public async status(): Promise<NativeAuthModeStatus> {
    if (this.#state.operation !== null) {
      return {
        mode: this.#state.mode,
        activeAccountId:
          this.#state.activeAccountId === null ? null : accountId(this.#state.activeAccountId),
        available: false,
        errorCode: "recovery-required",
      };
    }
    const storeSupported = await this.#fileCredentialStoreSupported();
    return {
      mode: this.#state.mode,
      activeAccountId:
        this.#state.activeAccountId === null ? null : accountId(this.#state.activeAccountId),
      available: this.options.secureStorage.isEncryptionAvailable() && storeSupported,
      errorCode: this.options.secureStorage.isEncryptionAvailable()
        ? storeSupported
          ? null
          : "credential-store-unsupported"
        : "secure-storage-unavailable",
    };
  }

  public async activateAccountWhileStopped(rawAccountId: string): Promise<void> {
    const prepared = await this.#prepareAccount(rawAccountId);
    const beforeState = this.#state;
    let beforeAuth: string | null = null;
    await this.options.background.pause();
    try {
      beforeAuth = await this.#readAuth();
      let originalAuthCiphertext = this.#state.originalAuthCiphertext;
      if (this.#state.mode === "native-manual") await this.#synchronizeCurrentCredential();
      else {
        parseNativeCredential(beforeAuth);
        originalAuthCiphertext = this.options.secureStorage
          .encryptString(beforeAuth)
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
      if (beforeAuth !== null && this.#state.operation !== null) {
        try {
          await this.options.writeFile(this.options.authPath, beforeAuth, {
            platform: this.options.platform,
          });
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
      if (beforeState.mode === "automatic-router" && this.#state.operation === null) {
        this.options.background.resume();
      }
      throw error;
    }
  }

  public async preflightAccount(rawAccountId: string): Promise<void> {
    await this.#prepareAccount(rawAccountId);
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
    if (this.#state.mode !== "native-manual" || this.#state.activeAccountId !== id) return false;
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
    }
  }

  async #prepareAccount(rawAccountId: string): Promise<{
    readonly id: AccountId;
    readonly nextAuth: string;
  }> {
    const prepared = await this.#prepareStoredCredential(accountId(rawAccountId));
    await this.#readAuth().then(parseNativeCredential);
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
      this.options.background.resume();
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
    }
  }

  async #synchronizeCurrentCredential(): Promise<void> {
    if (this.#state.activeAccountId === null) {
      throw new NativeAuthModeError("recovery-required", "Active native account is missing");
    }
    const currentRaw = await this.#readAuth();
    const current = parseNativeCredential(currentRaw);
    const activeId = accountId(this.#state.activeAccountId);
    const stored = await this.options.vault.get(activeId);
    if (
      stored === null ||
      stored.accountId === undefined ||
      stored.accountId !== current.providerAccountId
    ) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "Native auth belongs to a different account",
      );
    }
    if (
      this.#state.installedAuthSha256 !== null &&
      sha256(currentRaw) === this.#state.installedAuthSha256
    ) {
      return;
    }
    const expiresAt = jwtExpiry(current.accessToken) ?? stored.expiresAt;
    const identityCredential: AccountIdentityCredential = {
      accessToken: current.accessToken,
      idToken: current.idToken,
      accountId: current.providerAccountId,
    };
    await this.options.metadata?.reconcileAccount(activeId, identityCredential);
    await this.options.vault.put(activeId, {
      accessToken: current.accessToken,
      refreshToken: current.refreshToken,
      idToken: current.idToken,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(stored.accountId === undefined ? {} : { accountId: stored.accountId }),
      ...(stored.workspaceId === undefined ? {} : { workspaceId: stored.workspaceId }),
      tokenVersion: stored.tokenVersion + 1,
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
