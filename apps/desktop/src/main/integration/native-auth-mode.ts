import {
  readCodexProfileIdentity,
  sameCodexProfile,
  isCodexProfileIdentity,
  hasCodexSwitcherBinding,
  planFileCredentialStore,
  type CodexProfileIdentity,
  assertNoPendingNativeProfileRepair,
} from "@codex-switcher/codex-integration";
import {
  accountId,
  assessQuotaSnapshot,
  classifyAccountPlan,
  createAsyncMutex,
  planQuotaCapacity,
  type AccountId,
  type AccountRepository,
  type AutomaticRoutingPolicyRepository,
  type QuotaSnapshotRepository,
} from "@codex-switcher/core";
import {
  AccountEnrollmentError,
  extractOAuthIdentity,
  selectBestWorkspaceIdentity,
  type AccountEnrollmentResult,
  type AccountEnrollmentService,
  type AccountIdentityCredential,
  type AccountMetadataReconciler,
  type OAuthIdentity,
} from "@codex-switcher/auth";
import { atomicWriteFile } from "@codex-switcher/platform-node";
import type { CredentialVault, OAuthCredentialSecret } from "@codex-switcher/storage";
import { safeStorage } from "electron";
import { createHash, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const STATE_SCHEMA_VERSION = 1;
const MAX_AUTH_BYTES = 1024 * 1024;

export type IntegrationMode = "automatic-router" | "native-manual";
export type NativeAuthModeErrorCode =
  | "account-not-found"
  | "credential-incomplete"
  | "credential-store-unsupported"
  | "file-store-policy-blocked"
  | "file-store-setup-failed"
  | "native-auth-missing"
  | "native-auth-drift"
  | "native-profile-changed"
  | "background-work-timeout"
  | "secure-storage-unavailable"
  | "recovery-required"
  | "operation-failed";

interface NativeAuthModeState {
  readonly schemaVersion: 1;
  readonly profileIdentity?: CodexProfileIdentity | null;
  readonly mode: IntegrationMode;
  readonly activeAccountId: string | null;
  /** Native login shown by Codex while model requests use the automatic router. */
  readonly interfaceAccountId?: string | null;
  readonly originalAuthCiphertext: string | null;
  readonly installedAuthSha256: string | null;
  /** Digest of the full vault secret last installed or accepted from auth.json. */
  readonly trustedVaultCredentialDigest?: string | null;
  readonly operation: "installing" | "restoring" | "removing-active" | null;
  readonly updatedAt: string;
}

export interface NativeAuthModeStatus {
  readonly mode: IntegrationMode;
  readonly activeAccountId: AccountId | null;
  readonly observedAccount: NativeAuthAccountObservation | null;
  readonly credentialConflict?: NativeCredentialConflict | null;
  readonly available: boolean;
  readonly errorCode: NativeAuthModeErrorCode | null;
  readonly profileAdoptionAvailable?: true;
  readonly fileStoreSetupAvailable?: true;
}

export interface NativeCredentialConflict {
  readonly accountId: AccountId;
  readonly displayName: string | null;
  readonly email: string | null;
  /** Opaque confirmation fingerprint; no credential material crosses IPC. */
  readonly observedAuthSha256: string;
  readonly savedCredentialSha256: string;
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

export interface NativeAuthModeDiagnosticContext {
  readonly transitionId: string;
  readonly operation: "activate-automatic" | "activate-native" | "remove-active-native";
}

export type NativeAuthModeDiagnosticStep =
  | "decrypt-backup-preflight"
  | "recover-backup-from-active-auth"
  | "prepare-account"
  | "pause-background-work"
  | "read-auth-file"
  | "synchronize-current-credential"
  | "encrypt-baseline"
  | "write-transition-journal"
  | "install-auth-file"
  | "remove-auth-file"
  | "commit-mode-state"
  | "compensate-auth-file"
  | "compensate-mode-state";

export interface NativeAuthModeStepDiagnostic extends NativeAuthModeDiagnosticContext {
  readonly step: NativeAuthModeDiagnosticStep;
  readonly state: "started" | "completed" | "failed";
  readonly durationMs?: number;
  readonly error?: unknown;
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

function hasProfileOwnership(state: NativeAuthModeState): boolean {
  return (
    state.operation !== null ||
    state.activeAccountId !== null ||
    state.interfaceAccountId != null ||
    state.originalAuthCiphertext !== null ||
    state.installedAuthSha256 !== null ||
    state.trustedVaultCredentialDigest != null
  );
}

function initialState(now: () => Date): NativeAuthModeState {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    mode: "automatic-router",
    activeAccountId: null,
    interfaceAccountId: null,
    originalAuthCiphertext: null,
    installedAuthSha256: null,
    trustedVaultCredentialDigest: null,
    operation: null,
    updatedAt: now().toISOString(),
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function vaultCredentialDigest(secret: OAuthCredentialSecret): string {
  // A positional encoding keeps optional fields unambiguous and excludes no
  // credential field from the trust boundary.
  return sha256(
    JSON.stringify([
      secret.accessToken,
      secret.refreshToken ?? null,
      secret.idToken ?? null,
      secret.expiresAt ?? null,
      secret.accountId ?? null,
      secret.workspaceId ?? null,
      secret.tokenVersion,
    ]),
  );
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
      "native-auth-missing",
      "Native Codex is signed out or its ChatGPT credential is incomplete",
    );
  }
  return { accessToken, refreshToken, idToken, providerAccountId };
}

function parseUsableNativeCredential(raw: string): ReturnType<typeof parseNativeCredential> | null {
  try {
    return parseNativeCredential(raw);
  } catch (error) {
    if (error instanceof NativeAuthModeError && error.code === "native-auth-missing") return null;
    throw error;
  }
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
  const selectedWorkspace = selectBestWorkspaceIdentity(
    extracted.workspaces,
    credential.providerAccountId,
  );
  const selected: OAuthIdentity = { ...extracted };
  if (selectedWorkspace === undefined) Reflect.deleteProperty(selected, "workspace");
  return {
    ...selected,
    confidence:
      extracted.email !== undefined &&
      (extracted.confidence === "unknown" || extracted.confidence === "low")
        ? "medium"
        : extracted.confidence,
    providerAccountId: credential.providerAccountId,
    ...(selectedWorkspace === undefined ? {} : { workspace: selectedWorkspace }),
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
    (state["profileIdentity"] !== undefined &&
      state["profileIdentity"] !== null &&
      !isCodexProfileIdentity(state["profileIdentity"])) ||
    (state["mode"] !== "automatic-router" && state["mode"] !== "native-manual") ||
    (state["activeAccountId"] !== null && typeof state["activeAccountId"] !== "string") ||
    (state["interfaceAccountId"] !== undefined &&
      state["interfaceAccountId"] !== null &&
      typeof state["interfaceAccountId"] !== "string") ||
    (state["originalAuthCiphertext"] !== null &&
      typeof state["originalAuthCiphertext"] !== "string") ||
    (state["installedAuthSha256"] !== null && typeof state["installedAuthSha256"] !== "string") ||
    (state["trustedVaultCredentialDigest"] !== undefined &&
      state["trustedVaultCredentialDigest"] !== null &&
      typeof state["trustedVaultCredentialDigest"] !== "string") ||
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
  // Keep the auth.json observation, vault update, and mode-state update together.
  readonly #credentialMutex = createAsyncMutex();
  // Only one stop/pause/resume transition may run at once. Pausing must happen
  // before acquiring #credentialMutex because an active quota probe may be
  // waiting for interfaceCredential() while background.pause() drains it.
  readonly #interfaceTransitionMutex = createAsyncMutex();

  private constructor(
    private readonly options: {
      readonly statePath: string;
      readonly codexHome: string;
      readonly getOpenedProfile: () => CodexProfileIdentity | null;
      readonly authPath: string;
      readonly configPath: string;
      readonly accounts: AccountRepository;
      readonly automaticPolicy?: AutomaticRoutingPolicyRepository;
      readonly quotaSnapshots?: QuotaSnapshotRepository;
      readonly vault: CredentialVault;
      readonly enrollment?: Pick<AccountEnrollmentService, "importCredential">;
      readonly onImported?: (accountId: AccountId) => Promise<void>;
      readonly ensureFreshCredential?: (accountId: AccountId) => Promise<boolean>;
      readonly ensureFreshNativeRestoreCredential?: (accountId: AccountId) => Promise<boolean>;
      readonly background: AccountBackgroundWorkControl;
      readonly metadata?: Pick<AccountMetadataReconciler, "reconcileAccount">;
      readonly secureStorage: NativeAuthSecureStorage;
      readonly platform: NodeJS.Platform;
      readonly now: () => Date;
      readonly writeFile: typeof atomicWriteFile;
      readonly removeFile: (target: string) => Promise<void>;
      readonly setProfileIdentity: (profile: CodexProfileIdentity) => void;
      readonly setOpenedProfile: (profile: CodexProfileIdentity) => void;
      readonly onDiagnosticStep?: (event: NativeAuthModeStepDiagnostic) => void;
    },
    state: NativeAuthModeState,
  ) {
    this.#state = state;
  }

  public static async open(options: {
    readonly dataDirectory: string;
    readonly codexHome: string;
    readonly accounts: AccountRepository;
    readonly automaticPolicy?: AutomaticRoutingPolicyRepository;
    readonly quotaSnapshots?: QuotaSnapshotRepository;
    readonly vault: CredentialVault;
    readonly enrollment?: Pick<AccountEnrollmentService, "importCredential">;
    readonly onImported?: (accountId: AccountId) => Promise<void>;
    readonly ensureFreshCredential?: (accountId: AccountId) => Promise<boolean>;
    readonly ensureFreshNativeRestoreCredential?: (accountId: AccountId) => Promise<boolean>;
    readonly background: AccountBackgroundWorkControl;
    readonly metadata?: Pick<AccountMetadataReconciler, "reconcileAccount">;
    readonly secureStorage?: NativeAuthSecureStorage;
    readonly platform?: NodeJS.Platform;
    readonly now?: () => Date;
    readonly writeFile?: typeof atomicWriteFile;
    readonly removeFile?: (target: string) => Promise<void>;
    readonly onDiagnosticStep?: (event: NativeAuthModeStepDiagnostic) => void;
  }): Promise<NativeAuthModeManager> {
    await assertNoPendingNativeProfileRepair(path.join(options.dataDirectory, "integration"));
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
    let openedProfile: CodexProfileIdentity | null = null;
    try {
      openedProfile = await readCodexProfileIdentity(options.codexHome);
    } catch {
      /* Status fails closed. */
    }
    // Only a state without credentials, baseline or installation intent is fresh.
    // Legacy ownership must be repaired explicitly; an account ID is not profile proof.
    if (state.profileIdentity == null && !hasProfileOwnership(state) && openedProfile !== null) {
      state = { ...state, profileIdentity: openedProfile };
    }
    const ownership = { current: state };
    const assertProfile = async () => {
      await assertNoPendingNativeProfileRepair(path.join(options.dataDirectory, "integration"));
      if (
        ownership.current.profileIdentity == null ||
        openedProfile === null ||
        !sameCodexProfile(ownership.current.profileIdentity, openedProfile) ||
        !sameCodexProfile(openedProfile, await readCodexProfileIdentity(options.codexHome))
      ) {
        throw new NativeAuthModeError(
          "native-profile-changed",
          "Codex profile changed; explicit profile reconciliation is required",
        );
      }
    };
    return new NativeAuthModeManager(
      {
        statePath,
        codexHome: options.codexHome,
        getOpenedProfile: () => openedProfile,
        authPath: path.join(options.codexHome, "auth.json"),
        configPath: path.join(options.codexHome, "config.toml"),
        accounts: options.accounts,
        ...(options.automaticPolicy === undefined
          ? {}
          : { automaticPolicy: options.automaticPolicy }),
        ...(options.quotaSnapshots === undefined ? {} : { quotaSnapshots: options.quotaSnapshots }),
        vault: options.vault,
        ...(options.enrollment === undefined ? {} : { enrollment: options.enrollment }),
        ...(options.onImported === undefined ? {} : { onImported: options.onImported }),
        ...(options.ensureFreshCredential === undefined
          ? {}
          : { ensureFreshCredential: options.ensureFreshCredential }),
        ...(options.ensureFreshNativeRestoreCredential === undefined
          ? {}
          : { ensureFreshNativeRestoreCredential: options.ensureFreshNativeRestoreCredential }),
        background: options.background,
        ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
        secureStorage: options.secureStorage ?? safeStorage,
        platform: options.platform ?? process.platform,
        now,
        writeFile: async (target, data, writeOptions) => {
          await assertProfile();
          await (options.writeFile ?? atomicWriteFile)(target, data, writeOptions);
          await assertProfile();
        },
        removeFile: async (target) => {
          await assertProfile();
          await (options.removeFile ?? fs.unlink)(target);
          await assertProfile();
        },
        setProfileIdentity: (profile) => {
          ownership.current = { ...ownership.current, profileIdentity: profile };
        },
        setOpenedProfile: (profile) => {
          openedProfile = profile;
        },
        ...(options.onDiagnosticStep === undefined
          ? {}
          : { onDiagnosticStep: options.onDiagnosticStep }),
      },
      state,
    );
  }

  public async assertProfileOwnership(): Promise<void> {
    if (this.#state.profileIdentity == null && this.#state.operation !== null) {
      throw new NativeAuthModeError("recovery-required", "Native mode recovery is required");
    }
    try {
      const expected = this.#state.profileIdentity;
      if (
        expected == null ||
        this.options.getOpenedProfile() === null ||
        !sameCodexProfile(expected, this.options.getOpenedProfile()!) ||
        !sameCodexProfile(expected, await readCodexProfileIdentity(this.options.codexHome))
      ) {
        throw new Error("Profile identity mismatch");
      }
    } catch {
      throw new NativeAuthModeError(
        "native-profile-changed",
        "Codex profile changed; explicit profile reconciliation is required",
      );
    }
  }

  public isNativeManual(): boolean {
    if (
      this.#state.profileIdentity == null ||
      this.options.getOpenedProfile() === null ||
      !sameCodexProfile(this.#state.profileIdentity, this.options.getOpenedProfile()!)
    )
      return true;
    return this.#state.mode === "native-manual" || this.#state.operation !== null;
  }

  public interfaceAccountId(): AccountId | null {
    return this.#state.mode === "automatic-router" &&
      this.#state.operation === null &&
      this.#state.interfaceAccountId !== null &&
      this.#state.interfaceAccountId !== undefined
      ? accountId(this.#state.interfaceAccountId)
      : null;
  }

  public ownsNativeRefreshToken(id: AccountId): boolean {
    if (this.#state.operation !== null) return true;
    return this.#state.mode === "native-manual"
      ? this.#state.activeAccountId === null || this.#state.activeAccountId === id
      : this.#state.interfaceAccountId === id;
  }

  /** Read state only: authorization has already committed a newer vault token. */
  public nativeCredentialOwnerAccountId(): AccountId | null {
    if (this.#state.operation !== null) return null;
    return this.#state.mode === "native-manual"
      ? this.#state.activeAccountId === null
        ? null
        : accountId(this.#state.activeAccountId)
      : this.interfaceAccountId();
  }

  /**
   * Keep a generic credential import outside the native login's commit window.
   * The mutation includes vault write, metadata commit and possible rollback.
   * Do not call public status() here: it reacquires this non-reentrant mutex.
   */
  public withInactiveNativeCredentialMutation<T>(
    id: AccountId,
    mutation: () => Promise<T>,
  ): Promise<T> {
    return this.#credentialMutex.runExclusive(async () => {
      if (this.#state.operation !== null) {
        throw new AccountEnrollmentError(
          "NATIVE_STATUS_UNAVAILABLE",
          "Native Codex credential recovery is required before replacing saved credentials",
        );
      }
      const status = await this.#readStatus();
      if (
        !status.available ||
        status.errorCode !== null ||
        status.observedAccount?.state === "unmanaged" ||
        (this.#state.mode === "automatic-router" && this.interfaceAccountId() === null)
      ) {
        throw new AccountEnrollmentError(
          "NATIVE_STATUS_UNAVAILABLE",
          "Native Codex credential ownership could not be verified",
        );
      }
      if (
        status.activeAccountId === id ||
        this.#state.activeAccountId === id ||
        this.#state.interfaceAccountId === id
      ) {
        throw new AccountEnrollmentError(
          "ACTIVE_NATIVE_ACCOUNT",
          "A credential file cannot replace the account currently used by Codex",
        );
      }
      return mutation();
    });
  }

  /** Stop local credential admission before closing its vault and metadata store. */
  public async close(): Promise<void> {
    this.#credentialMutex.close();
    await this.#credentialMutex.waitForIdle();
  }

  /** Admit only the current trusted native UI login, without synchronizing credentials. */
  public verifyInterfaceBearer(token: string, signal?: AbortSignal): Promise<boolean> {
    const candidate = Buffer.from(token, "utf8");
    if (
      candidate.length === 0 ||
      candidate.length > 8_192 ||
      /[\s\u0000-\u001f\u007f]/u.test(token)
    )
      return Promise.resolve(false);
    const matches = (expected: string): boolean => {
      const bytes = Buffer.from(expected, "utf8");
      return bytes.length === candidate.length && timingSafeEqual(candidate, bytes);
    };
    return this.#credentialMutex
      .runExclusive(async () => {
        signal?.throwIfAborted();
        const state = this.#state;
        const id = this.interfaceAccountId();
        if (id === null || !this.options.secureStorage.isEncryptionAvailable()) return false;
        await assertNoPendingNativeProfileRepair(
          path.join(path.dirname(this.options.statePath), "integration"),
        );
        if (!(await this.#configuredFileCredentialStoreSupported())) return false;
        // Reject unrelated requests before matching/decrypting the account pool.
        if (!matches(parseNativeCredential(await this.#readAuth(signal)).accessToken)) return false;
        const observed = await this.#observeCurrentCredential(signal);
        if (observed.accountId !== id || !matches(observed.credential.accessToken)) return false;
        const stored = await this.options.vault.get(id);
        signal?.throwIfAborted();
        if (stored?.accountId !== observed.credential.providerAccountId) return false;
        const storedDigest = vaultCredentialDigest(stored);
        const credentialChanged =
          stored.accessToken !== observed.credential.accessToken ||
          stored.refreshToken !== observed.credential.refreshToken ||
          stored.idToken !== observed.credential.idToken;
        // Codex may rotate its own bundle while the trusted vault remains unchanged.
        // A newer independent vault credential must never be admitted this way.
        if (credentialChanged && state.trustedVaultCredentialDigest !== storedDigest) return false;
        const expiry =
          jwtExpiry(observed.credential.accessToken) ??
          (credentialChanged ? undefined : stored.expiresAt);
        const latest = await this.options.vault.get(id);
        if (latest === null || vaultCredentialDigest(latest) !== storedDigest) return false;
        if ((await this.options.accounts.findById(id)) === null) return false;
        if (sha256(await this.#readAuth(signal)) !== observed.digest) return false;
        await this.assertProfileOwnership();
        await assertNoPendingNativeProfileRepair(
          path.join(path.dirname(this.options.statePath), "integration"),
        );
        signal?.throwIfAborted();
        return (
          this.#state === state &&
          this.interfaceAccountId() === id &&
          expiry !== undefined &&
          Date.parse(expiry) > this.options.now().getTime()
        );
      }, signal)
      .catch(() => false);
  }

  /** Codex owns this credential while it is the native or interface login. */
  public interfaceCredential(
    id: AccountId,
    signal?: AbortSignal,
  ): Promise<
    | {
        accessToken: string;
        providerAccountId: string;
      }
    | null
    | undefined
  > {
    // Abort queued admission, but keep an active operation locked until its
    // actual disk/vault work settles. Callers may bound their own wait.
    return this.#credentialMutex.runExclusive(() => this.#interfaceCredential(id, signal), signal);
  }

  async #interfaceCredential(
    id: AccountId,
    signal?: AbortSignal,
  ): Promise<
    | {
        accessToken: string;
        providerAccountId: string;
      }
    | null
    | undefined
  > {
    signal?.throwIfAborted();
    if (this.#state.operation !== null) return null;
    const nativeId =
      this.#state.mode === "native-manual"
        ? this.#state.activeAccountId === null
          ? null
          : accountId(this.#state.activeAccountId)
        : this.interfaceAccountId();
    if (nativeId !== id)
      return this.#state.mode === "native-manual" && nativeId === null ? null : undefined;
    const observed = await this.#observeCurrentCredential(signal);
    signal?.throwIfAborted();
    if (observed.accountId !== id) {
      throw new NativeAuthModeError("native-auth-drift", "Native interface account changed");
    }
    await this.#synchronizeObservedCredential(observed, signal);
    signal?.throwIfAborted();
    const expiry = jwtExpiry(observed.credential.accessToken);
    if (expiry !== undefined && Date.parse(expiry) <= this.options.now().getTime()) return null;
    return {
      accessToken: observed.credential.accessToken,
      providerAccountId: observed.credential.providerAccountId,
    };
  }

  public async synchronizeInterfaceCredential(): Promise<void> {
    const id = this.interfaceAccountId();
    if (id !== null) await this.interfaceCredential(id);
  }

  /** Keep a paid native UI login when possible, without sacrificing the quota reserve. */
  public async selectInterfaceAccount(excludedAccountId?: AccountId): Promise<AccountId> {
    const candidates: Array<{
      id: AccountId;
      priority: number;
      remaining: number | null;
      paid: boolean;
    }> = [];
    const policy = await this.options.automaticPolicy?.get();
    const poolMode = policy?.accountPoolMode ?? "compatible";
    const customIds = new Set(policy?.customAccountIds ?? []);
    for (const { entity } of await this.options.accounts.list()) {
      if (entity.id === excludedAccountId) continue;
      if (!entity.enabled || entity.status !== "ready") continue;
      if (poolMode === "custom" && !customIds.has(entity.id)) continue;
      if (
        (poolMode === "paid" || poolMode === "free") &&
        classifyAccountPlan(entity.plan) !== poolMode
      )
        continue;
      const stored = await this.options.vault.get(entity.id);
      if (
        stored?.accountId === undefined ||
        stored.refreshToken === undefined ||
        stored.idToken === undefined
      )
        continue;
      const snapshot = await this.options.quotaSnapshots?.latestForAccount(entity.id);
      const assessment = assessQuotaSnapshot(snapshot, this.options.now());
      const plan = snapshot === null || snapshot === undefined ? null : planQuotaCapacity(snapshot);
      if (assessment.state === "fresh" && plan?.availability === "exhausted") continue;
      candidates.push({
        id: entity.id,
        priority: entity.routingPriority,
        remaining: assessment.state === "fresh" ? (plan?.effectiveRemainingPercent ?? null) : null,
        paid: classifyAccountPlan(entity.plan) === "paid",
      });
    }
    if (candidates.length === 0) {
      throw new NativeAuthModeError(
        "credential-incomplete",
        "No usable native interface account is available",
      );
    }
    candidates.sort((a, b) => {
      const tier = (remaining: number | null): number =>
        remaining !== null && remaining >= 10 ? 0 : remaining !== null && remaining > 0 ? 1 : 2;
      const tierDifference = tier(a.remaining) - tier(b.remaining);
      if (tierDifference !== 0) return tierDifference;
      if (a.paid !== b.paid) return a.paid ? -1 : 1;
      if (tier(a.remaining) === 1) return (b.remaining ?? 0) - (a.remaining ?? 0);
      return (
        a.priority - b.priority ||
        (b.remaining ?? 0) - (a.remaining ?? 0) ||
        a.id.localeCompare(b.id)
      );
    });
    return candidates[0]!.id;
  }

  #traceDiagnostic(event: NativeAuthModeStepDiagnostic): void {
    try {
      this.options.onDiagnosticStep?.(event);
    } catch {
      // Diagnostics must never alter credential mutation or recovery behavior.
    }
  }

  async #diagnosticStep<T>(
    context: NativeAuthModeDiagnosticContext | undefined,
    step: NativeAuthModeDiagnosticStep,
    action: () => Promise<T> | T,
  ): Promise<T> {
    if (context === undefined) return action();
    const startedAt = Date.now();
    this.#traceDiagnostic({ ...context, step, state: "started" });
    try {
      const result = await action();
      this.#traceDiagnostic({
        ...context,
        step,
        state: "completed",
        durationMs: Math.max(0, Date.now() - startedAt),
      });
      return result;
    } catch (error) {
      this.#traceDiagnostic({
        ...context,
        step,
        state: "failed",
        durationMs: Math.max(0, Date.now() - startedAt),
        error,
      });
      throw error;
    }
  }

  #diagnosticStepSync<T>(
    context: NativeAuthModeDiagnosticContext | undefined,
    step: NativeAuthModeDiagnosticStep,
    action: () => T,
  ): T {
    if (context === undefined) return action();
    const startedAt = Date.now();
    this.#traceDiagnostic({ ...context, step, state: "started" });
    try {
      const result = action();
      this.#traceDiagnostic({
        ...context,
        step,
        state: "completed",
        durationMs: Math.max(0, Date.now() - startedAt),
      });
      return result;
    } catch (error) {
      this.#traceDiagnostic({
        ...context,
        step,
        state: "failed",
        durationMs: Math.max(0, Date.now() - startedAt),
        error,
      });
      throw error;
    }
  }

  public status(options: { readonly readOnly?: true } = {}): Promise<NativeAuthModeStatus> {
    // Renderer polling observes trust without enrolling token rotations. The
    // existing credential/transition paths retain explicit synchronization.
    if (options.readOnly === true) {
      return this.#credentialMutex.runExclusive(() => this.#readStatus(true));
    }
    if (this.#statusRead !== null) return this.#statusRead;
    const read = this.#credentialMutex
      .runExclusive(() => this.#readStatus())
      .finally(() => {
        if (this.#statusRead === read) this.#statusRead = null;
      });
    this.#statusRead = read;
    return read;
  }

  /**
   * Explicitly adopts the current Codex profile after a device-id-only drift.
   * This records ownership in Switcher state only; it never rewrites auth,
   * config, chat history, or backups.
   */
  public async adoptCurrentNativeProfile(
    options: { readonly allowManagedBinding?: true } = {},
  ): Promise<void> {
    await this.#credentialMutex.runExclusive(async () => {
      await assertNoPendingNativeProfileRepair(
        path.join(path.dirname(this.options.statePath), "integration"),
      );
      if (
        this.#state.operation !== null ||
        this.options.getOpenedProfile() === null ||
        this.#state.profileIdentity === null ||
        this.#state.profileIdentity === undefined
      ) {
        throw new NativeAuthModeError(
          "recovery-required",
          "Native profile adoption is unavailable",
        );
      }
      const currentProfile = await readCodexProfileIdentity(this.options.codexHome);
      if (
        currentProfile.realPath !== this.#state.profileIdentity.realPath ||
        currentProfile.inode !== this.#state.profileIdentity.inode ||
        currentProfile.device === this.#state.profileIdentity.device
      ) {
        throw new NativeAuthModeError(
          "native-profile-changed",
          "Only a device-id-only profile change can be adopted",
        );
      }
      const config = await fs.readFile(this.options.configPath, "utf8").catch((error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      });
      if (hasCodexSwitcherBinding(config) && options.allowManagedBinding !== true) {
        throw new NativeAuthModeError(
          "native-auth-drift",
          "Remove the managed Codex binding before adopting this profile",
        );
      }
      const observed = await this.#observeCurrentCredentialUnchecked();
      if (observed.accountId === null) {
        throw new NativeAuthModeError(
          "native-auth-drift",
          "Current Codex sign-in does not match exactly one saved account",
        );
      }
      const stored = await this.#validateProfileAdoptionCredential(observed);
      if (
        !sameCodexProfile(currentProfile, await readCodexProfileIdentity(this.options.codexHome))
      ) {
        throw new NativeAuthModeError(
          "native-profile-changed",
          "Codex profile changed during adoption",
        );
      }
      if ((await this.#readAuthFileUnchecked()) !== observed.raw) {
        throw new NativeAuthModeError("native-auth-drift", "Codex sign-in changed during adoption");
      }
      const nextState: NativeAuthModeState = {
        ...this.#state,
        profileIdentity: currentProfile,
        // Profile adoption only updates the physical identity of an already
        // trusted Codex directory. It must not turn automatic routing into
        // native-manual mode or discard its interface-account baseline.
        ...(this.#state.mode === "automatic-router"
          ? {
              mode: "automatic-router" as const,
              activeAccountId: null,
            }
          : {
              mode: "native-manual" as const,
              activeAccountId: observed.accountId,
              interfaceAccountId: null,
            }),
        installedAuthSha256: observed.digest,
        trustedVaultCredentialDigest: vaultCredentialDigest(stored),
        operation: null,
        updatedAt: this.options.now().toISOString(),
      };
      await atomicWriteFile(this.options.statePath, `${JSON.stringify(nextState, null, 2)}\n`, {
        platform: this.options.platform,
      });
      this.options.setProfileIdentity(currentProfile);
      this.#state = nextState;
    });
  }

  async #readStatus(readOnly = false): Promise<NativeAuthModeStatus> {
    await assertNoPendingNativeProfileRepair(
      path.join(path.dirname(this.options.statePath), "integration"),
    );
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
    try {
      await this.assertProfileOwnership();
    } catch {
      if (await this.#refreshOpenedProfileIfStateMatches()) {
        try {
          await this.assertProfileOwnership();
        } catch {
          return this.#profileChangedStatus();
        }
      } else {
        return this.#profileChangedStatus();
      }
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
        ...(secureStorageAvailable && (await this.#canPrepareFileStore())
          ? { fileStoreSetupAvailable: true as const }
          : {}),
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
      const interfaceId = this.interfaceAccountId();
      if (interfaceId !== null) {
        try {
          const observed = await this.#observeCurrentCredential();
          if (observed.accountId !== interfaceId) {
            throw new NativeAuthModeError("native-auth-drift", "Native interface account changed");
          }
          if (readOnly) await this.#validateObservedCredential(observed);
          else await this.#synchronizeObservedCredential(observed);
          return {
            mode: this.#state.mode,
            activeAccountId: interfaceId,
            observedAccount: {
              state: "matched",
              accountId: interfaceId,
              displayName: observed.identity.displayName ?? null,
              email: observed.identity.email ?? null,
              importAvailable: false,
            },
            available: true,
            errorCode: null,
          };
        } catch (error) {
          return {
            mode: this.#state.mode,
            activeAccountId: interfaceId,
            observedAccount: null,
            available: false,
            errorCode: error instanceof NativeAuthModeError ? error.code : "operation-failed",
          };
        }
      }
      return {
        mode: this.#state.mode,
        activeAccountId: null,
        observedAccount: null,
        available: storeSupported,
        errorCode: storeSupported
          ? null
          : this.options.platform === "win32"
            ? "native-auth-missing"
            : "credential-store-unsupported",
      };
    }
    let observed: ObservedNativeCredential | undefined;
    try {
      observed = await this.#observeCurrentCredential();
      if (observed.accountId !== null) {
        if (readOnly) await this.#validateObservedCredential(observed);
        else await this.#synchronizeObservedCredential(observed);
      }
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
      const errorCode = error instanceof NativeAuthModeError ? error.code : "operation-failed";
      const credentialConflict =
        errorCode === "native-auth-drift" && observed !== undefined
          ? await this.#describeCredentialConflict(observed)
          : null;
      const canRestoreSignedOutSession =
        secureStorageAvailable && errorCode === "native-auth-missing";
      return {
        mode: this.#state.mode,
        activeAccountId:
          credentialConflict !== null ||
          canRestoreSignedOutSession ||
          this.#state.activeAccountId === null
            ? null
            : accountId(this.#state.activeAccountId),
        observedAccount: null,
        credentialConflict,
        // A missing/incomplete current auth.json means Codex is signed out. It
        // does not make the encrypted saved accounts unusable: selecting one
        // is the recovery action that installs a complete credential again.
        available: canRestoreSignedOutSession,
        errorCode,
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

  async #describeCredentialConflict(
    observed: ObservedNativeCredential,
  ): Promise<NativeCredentialConflict | null> {
    if (observed.accountId === null) return null;
    let stored: OAuthCredentialSecret | null;
    try {
      stored = await this.options.vault.get(observed.accountId);
    } catch {
      return null;
    }
    if (stored?.accountId !== observed.credential.providerAccountId) return null;
    if (
      stored.accessToken === observed.credential.accessToken &&
      stored.refreshToken === observed.credential.refreshToken &&
      stored.idToken === observed.credential.idToken
    )
      return null;
    return {
      accountId: observed.accountId,
      displayName: observed.identity.displayName ?? null,
      email: observed.identity.email ?? null,
      observedAuthSha256: observed.digest,
      savedCredentialSha256: vaultCredentialDigest(stored),
    };
  }

  async #confirmedCredentialConflict(
    rawAccountId: string,
    expectedAuthSha256: string,
    expectedSavedSha256: string,
    requireSavedDigest = true,
  ): Promise<{ observed: ObservedNativeCredential; stored: OAuthCredentialSecret }> {
    if (this.#state.mode !== "native-manual" || this.#state.operation !== null) {
      throw new NativeAuthModeError("operation-failed", "Native manual mode is not ready");
    }
    const id = accountId(rawAccountId);
    const observed = await this.#observeCurrentCredential();
    if (observed.accountId !== id || observed.digest !== expectedAuthSha256) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "Native sign-in changed after confirmation",
      );
    }
    const stored = await this.options.vault.get(id);
    if (stored === null || stored.accountId !== observed.credential.providerAccountId) {
      throw new NativeAuthModeError("native-auth-drift", "Native auth identity changed");
    }
    if (requireSavedDigest && vaultCredentialDigest(stored) !== expectedSavedSha256) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "Saved credential changed after confirmation",
      );
    }
    return { observed, stored };
  }

  /** Explicitly trust the sign-in currently shown by Codex; never run from status polling. */
  public async adoptNativeCredentialConflict(
    rawAccountId: string,
    expectedAuthSha256: string,
    expectedSavedSha256: string,
  ): Promise<void> {
    await this.#pauseBackground();
    try {
      await this.#credentialMutex.runExclusive(async () => {
        const { observed, stored } = await this.#confirmedCredentialConflict(
          rawAccountId,
          expectedAuthSha256,
          expectedSavedSha256,
        );
        const id = accountId(rawAccountId);
        const credentialChanged =
          stored.accessToken !== observed.credential.accessToken ||
          stored.refreshToken !== observed.credential.refreshToken ||
          stored.idToken !== observed.credential.idToken;
        if (!credentialChanged) {
          await this.#synchronizeObservedCredential(observed);
          return;
        }
        const expiresAt = jwtExpiry(observed.credential.accessToken) ?? stored.expiresAt;
        const next: OAuthCredentialSecret = {
          accessToken: observed.credential.accessToken,
          refreshToken: observed.credential.refreshToken,
          idToken: observed.credential.idToken,
          ...(expiresAt === undefined ? {} : { expiresAt }),
          accountId: observed.credential.providerAccountId,
          ...(stored.workspaceId === undefined ? {} : { workspaceId: stored.workspaceId }),
          tokenVersion: stored.tokenVersion + 1,
        };
        await this.assertProfileOwnership();
        await assertNoPendingNativeProfileRepair(
          path.join(path.dirname(this.options.statePath), "integration"),
        );
        if (!(await this.options.vault.putIfUnchanged(id, stored, next))) {
          throw new NativeAuthModeError(
            "native-auth-drift",
            "Stored credential changed after confirmation",
          );
        }
        await this.#writeState({
          ...this.#state,
          activeAccountId: id,
          installedAuthSha256: observed.digest,
          trustedVaultCredentialDigest: vaultCredentialDigest(next),
          updatedAt: this.options.now().toISOString(),
        });
        await this.options.metadata?.reconcileAccount(id, {
          accessToken: observed.credential.accessToken,
          idToken: observed.credential.idToken,
          accountId: observed.credential.providerAccountId,
        });
      });
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  /** Replace a conflicting Codex login with the saved credential while Codex is stopped. */
  public async restoreSavedNativeCredentialWhileStopped(
    rawAccountId: string,
    expectedAuthSha256: string,
    expectedSavedSha256: string,
  ): Promise<void> {
    const id = accountId(rawAccountId);
    await this.#confirmedCredentialConflict(id, expectedAuthSha256, expectedSavedSha256);
    await this.#prepareStoredCredential(id);
    await this.#pauseBackground();
    try {
      await this.#credentialMutex.runExclusive(async () => {
        const { observed } = await this.#confirmedCredentialConflict(
          id,
          expectedAuthSha256,
          expectedSavedSha256,
          false,
        );
        const latest = await this.options.vault.get(id);
        if (latest?.accountId !== observed.credential.providerAccountId) {
          throw new NativeAuthModeError("native-auth-drift", "Saved credential changed identity");
        }
        const nextAuth = nativeAuthDocument(latest);
        const beforeState = this.#state;
        const beforeAuth = observed.raw;
        try {
          await this.#writeState({
            ...beforeState,
            operation: "installing",
            updatedAt: this.options.now().toISOString(),
          });
          await this.options.writeFile(this.options.authPath, nextAuth, {
            platform: this.options.platform,
          });
          await this.#writeState({
            ...beforeState,
            activeAccountId: id,
            installedAuthSha256: sha256(nextAuth),
            trustedVaultCredentialDigest: vaultCredentialDigest(latest),
            operation: null,
            updatedAt: this.options.now().toISOString(),
          });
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
                "Saved credential compensation failed",
                {
                  cause: new AggregateError([error, compensationError]),
                },
              );
            }
          }
          throw error;
        }
      });
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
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
    const observed = await this.#credentialMutex.runExclusive(async () => {
      if (this.#state.mode !== "native-manual" || this.#state.operation !== null) {
        throw new NativeAuthModeError("native-auth-drift", "Native mode changed during import");
      }
      const current = await this.#observeCurrentCredential();
      if (current.accountId !== null) await this.#synchronizeObservedCredential(current);
      return current;
    });
    if (observed.accountId !== null) {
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
      await this.assertProfileOwnership();
      await assertNoPendingNativeProfileRepair(
        path.join(path.dirname(this.options.statePath), "integration"),
      );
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
        // Native Codex has already authenticated this credential. Its token
        // rotation must synchronize into the local vault without triggering
        // the manual-import replacement safeguard.
        allowCredentialReplacement: true,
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
    await this.#credentialMutex.runExclusive(async () => {
      if (this.#state.mode !== "native-manual" || this.#state.operation !== null) {
        throw new NativeAuthModeError("native-auth-drift", "Native mode changed during import");
      }
      const current = await this.#observeCurrentCredential();
      if (
        current.credential.providerAccountId === observed.credential.providerAccountId &&
        current.accountId === result.account.entity.id
      ) {
        await this.#synchronizeObservedCredential(current);
      }
    });
    await this.options.onImported?.(result.account.entity.id).catch(() => undefined);
    return result;
  }

  public async activateAccountWhileStopped(
    rawAccountId: string,
    diagnostic?: NativeAuthModeDiagnosticContext,
  ): Promise<void> {
    const prepared = await this.#diagnosticStep(diagnostic, "prepare-account", () =>
      this.#prepareAccount(rawAccountId, "stopped-native-mutation"),
    );
    const preparedState = this.#state;
    await this.#diagnosticStep(diagnostic, "pause-background-work", () => this.#pauseBackground());
    try {
      await this.#credentialMutex.runExclusive(async () => {
        if (
          this.#state.operation !== null ||
          this.#state.mode !== preparedState.mode ||
          this.#state.activeAccountId !== preparedState.activeAccountId ||
          this.#state.interfaceAccountId !== preparedState.interfaceAccountId
        ) {
          throw new NativeAuthModeError(
            "recovery-required",
            "Native mode changed during activation",
          );
        }
        let beforeState = this.#state;
        let beforeAuth: string | null = null;
        try {
          beforeAuth = await this.#diagnosticStep(diagnostic, "read-auth-file", () =>
            this.#readAuthForReplacement(),
          );
          let originalAuthCiphertext = this.#state.originalAuthCiphertext;
          if (this.#state.mode === "native-manual") {
            if (beforeAuth !== null && parseUsableNativeCredential(beforeAuth) !== null) {
              await this.#diagnosticStep(diagnostic, "synchronize-current-credential", () =>
                this.#synchronizeCurrentCredential(),
              );
            }
          } else {
            if (beforeAuth === null) {
              throw new NativeAuthModeError("native-auth-missing", "Native auth file is missing");
            }
            parseNativeCredential(beforeAuth);
            if (this.interfaceAccountId() !== null) {
              await this.#diagnosticStep(diagnostic, "synchronize-current-credential", () =>
                this.#synchronizeCurrentCredential(),
              );
            }
            originalAuthCiphertext ??= this.#diagnosticStepSync(
              diagnostic,
              "encrypt-baseline",
              () => this.options.secureStorage.encryptString(beforeAuth!).toString("base64"),
            );
          }
          // A native sync may have committed a newer vault token and trust
          // digest. Compensation must restore that post-sync state, not the
          // stale snapshot taken before synchronization.
          beforeState = this.#state;
          // The preparation occurred before background work stopped. Codex may
          // have rotated the selected credential during the drain, so install the
          // latest vault value after synchronizing the current native login.
          const selected = await this.options.vault.get(prepared.id);
          if (selected === null) {
            throw new NativeAuthModeError("credential-incomplete", "Account credential is missing");
          }
          const nextAuth = nativeAuthDocument(selected);
          if (originalAuthCiphertext === null) {
            originalAuthCiphertext = this.#diagnosticStepSync(diagnostic, "encrypt-baseline", () =>
              this.options.secureStorage.encryptString(nextAuth).toString("base64"),
            );
          }
          await this.#diagnosticStep(diagnostic, "write-transition-journal", () =>
            this.#writeState({
              ...this.#state,
              originalAuthCiphertext,
              operation: "installing",
              updatedAt: this.options.now().toISOString(),
            }),
          );
          await this.#diagnosticStep(diagnostic, "install-auth-file", () =>
            this.options.writeFile(this.options.authPath, nextAuth, {
              platform: this.options.platform,
            }),
          );
          await this.#diagnosticStep(diagnostic, "commit-mode-state", () =>
            this.#writeState({
              schemaVersion: STATE_SCHEMA_VERSION,
              mode: "native-manual",
              activeAccountId: prepared.id,
              interfaceAccountId: null,
              originalAuthCiphertext,
              installedAuthSha256: sha256(nextAuth),
              trustedVaultCredentialDigest: vaultCredentialDigest(selected),
              operation: null,
              updatedAt: this.options.now().toISOString(),
            }),
          );
        } catch (error) {
          if (this.#state.operation !== null) {
            try {
              if (beforeAuth === null) {
                await this.#diagnosticStep(diagnostic, "compensate-auth-file", () =>
                  this.options.removeFile(this.options.authPath).catch((removeError: unknown) => {
                    if ((removeError as NodeJS.ErrnoException).code !== "ENOENT") throw removeError;
                  }),
                );
              } else {
                await this.#diagnosticStep(diagnostic, "compensate-auth-file", () =>
                  this.options.writeFile(this.options.authPath, beforeAuth!, {
                    platform: this.options.platform,
                  }),
                );
              }
              await this.#diagnosticStep(diagnostic, "compensate-mode-state", () =>
                this.#writeState(beforeState),
              );
            } catch (compensationError) {
              throw new NativeAuthModeError(
                "recovery-required",
                "Native auth compensation failed",
                {
                  cause: new AggregateError(
                    [
                      error instanceof Error ? error : new Error("Native auth activation failed"),
                      compensationError instanceof Error
                        ? compensationError
                        : new Error("Native auth compensation failed"),
                    ],
                    "Native auth activation and compensation failed",
                  ),
                },
              );
            }
          }
          throw error;
        }
      });
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  public async preflightAccount(rawAccountId: string): Promise<void> {
    await this.#prepareAccount(rawAccountId, "preflight");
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
      await this.#prepareStoredCredential(replacementId, "preflight");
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
    diagnostic?: NativeAuthModeDiagnosticContext,
  ): Promise<void> {
    const id = accountId(rawAccountId);
    const replacement =
      rawReplacementAccountId === null
        ? null
        : await this.#prepareStoredCredential(
            accountId(rawReplacementAccountId),
            "stopped-native-mutation",
          );
    if (replacement?.id === id) {
      throw new NativeAuthModeError(
        "operation-failed",
        "The replacement account must be different",
      );
    }

    await this.#diagnosticStep(diagnostic, "pause-background-work", () => this.#pauseBackground());
    try {
      await this.#credentialMutex.runExclusive(async () => {
        if (
          this.#state.mode !== "native-manual" ||
          this.#state.activeAccountId !== id ||
          this.#state.operation !== null
        ) {
          throw new NativeAuthModeError(
            "native-auth-drift",
            "The active native Codex account changed",
          );
        }
        const beforeState = this.#state;
        let beforeAuth: string | null = null;
        try {
          const observed = await this.#diagnosticStep(diagnostic, "read-auth-file", () =>
            this.#observeCurrentCredential(),
          );
          if (observed.accountId !== id) {
            throw new NativeAuthModeError(
              "native-auth-drift",
              "The active native Codex account changed",
            );
          }
          beforeAuth = observed.raw;
          await this.#diagnosticStep(diagnostic, "synchronize-current-credential", () =>
            this.#synchronizeObservedCredential(observed),
          );
          await this.#diagnosticStep(diagnostic, "write-transition-journal", () =>
            this.#writeState({
              ...this.#state,
              operation: "removing-active",
              updatedAt: this.options.now().toISOString(),
            }),
          );

          if (replacement === null) {
            await this.#diagnosticStep(diagnostic, "remove-auth-file", () =>
              this.options.removeFile(this.options.authPath),
            );
            await this.#diagnosticStep(diagnostic, "commit-mode-state", () =>
              this.#writeState({
                schemaVersion: STATE_SCHEMA_VERSION,
                mode: "native-manual",
                activeAccountId: null,
                originalAuthCiphertext: null,
                installedAuthSha256: null,
                trustedVaultCredentialDigest: null,
                operation: null,
                updatedAt: this.options.now().toISOString(),
              }),
            );
          } else {
            // Preparation happened before the drain; an OAuth refresh may have
            // committed a newer replacement credential in the meantime.
            const latestReplacement = await this.options.vault.get(replacement.id);
            if (latestReplacement?.accountId !== replacement.providerAccountId) {
              throw new NativeAuthModeError(
                "native-auth-drift",
                "Replacement credential changed identity",
              );
            }
            const nextAuth = nativeAuthDocument(latestReplacement);
            await this.#diagnosticStep(diagnostic, "install-auth-file", () =>
              this.options.writeFile(this.options.authPath, nextAuth, {
                platform: this.options.platform,
              }),
            );
            const originalAuthCiphertext = this.#diagnosticStepSync(
              diagnostic,
              "encrypt-baseline",
              () => this.options.secureStorage.encryptString(nextAuth).toString("base64"),
            );
            await this.#diagnosticStep(diagnostic, "commit-mode-state", () =>
              this.#writeState({
                schemaVersion: STATE_SCHEMA_VERSION,
                mode: "native-manual",
                activeAccountId: replacement.id,
                originalAuthCiphertext,
                installedAuthSha256: sha256(nextAuth),
                trustedVaultCredentialDigest: vaultCredentialDigest(latestReplacement),
                operation: null,
                updatedAt: this.options.now().toISOString(),
              }),
            );
          }
        } catch (error) {
          if (beforeAuth !== null && this.#state.operation !== null) {
            try {
              await this.#diagnosticStep(diagnostic, "compensate-auth-file", () =>
                this.options.writeFile(this.options.authPath, beforeAuth!, {
                  platform: this.options.platform,
                }),
              );
              await this.#diagnosticStep(diagnostic, "compensate-mode-state", () =>
                this.#writeState(beforeState),
              );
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
        }
      });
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
    if (this.nativeCredentialOwnerAccountId() !== id) return false;
    await this.#prepareStoredCredential(id);
    await this.#pauseBackground();
    try {
      return await this.#credentialMutex.runExclusive(async () => {
        if (this.nativeCredentialOwnerAccountId() !== id) return false;
        const latest = await this.options.vault.get(id);
        if (latest?.accountId === undefined) {
          throw new NativeAuthModeError("credential-incomplete", "Account credential is missing");
        }
        const nextAuth = nativeAuthDocument(latest);
        const beforeState = this.#state;
        let beforeAuth: string | null = null;
        try {
          beforeAuth = await this.#readAuthForReplacement();
          if (beforeAuth !== null) {
            let current: ReturnType<typeof parseNativeCredential> | null = null;
            try {
              current = parseNativeCredential(beforeAuth);
            } catch {
              // An explicit successful OAuth flow can restore a signed-out file.
            }
            if (current !== null && current.providerAccountId !== latest.accountId) {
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
          await this.options.writeFile(this.options.authPath, nextAuth, {
            platform: this.options.platform,
          });
          await this.#writeState({
            ...beforeState,
            ...(beforeState.mode === "native-manual"
              ? { activeAccountId: id }
              : { interfaceAccountId: id }),
            installedAuthSha256: sha256(nextAuth),
            trustedVaultCredentialDigest: vaultCredentialDigest(latest),
            operation: null,
            updatedAt: this.options.now().toISOString(),
          });
          return true;
        } catch (error) {
          if (this.#state.operation !== null) {
            try {
              if (beforeAuth === null) {
                await this.options
                  .removeFile(this.options.authPath)
                  .catch((removeError: unknown) => {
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
      });
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  async #prepareAccount(
    rawAccountId: string,
    purpose: "preflight" | "stopped-native-mutation",
  ): Promise<{
    readonly id: AccountId;
    readonly nextAuth: string;
  }> {
    await this.assertProfileOwnership();
    const prepared = await this.#prepareStoredCredential(accountId(rawAccountId), purpose);
    const current = await this.#readAuthForReplacement();
    if (current === null) {
      if (this.#state.mode !== "native-manual") {
        throw new NativeAuthModeError("native-auth-missing", "Native auth file is missing");
      }
    } else {
      const parsed = parseUsableNativeCredential(current);
      if (parsed === null && this.#state.mode !== "native-manual") {
        throw new NativeAuthModeError(
          "native-auth-missing",
          "Native Codex is signed out or its ChatGPT credential is incomplete",
        );
      }
    }
    return { id: prepared.id, nextAuth: prepared.nextAuth };
  }

  async #prepareStoredCredential(
    id: AccountId,
    purpose: "preflight" | "stopped-native-mutation" | "normal" = "normal",
  ): Promise<{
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
    await this.assertProfileOwnership();
    const ownedByRunningNativeCodex =
      (this.#state.mode === "native-manual" && this.#state.activeAccountId === id) ||
      this.interfaceAccountId() === id;
    const nativeInactive = this.#state.mode === "native-manual" && !ownedByRunningNativeCodex;
    // Preflight runs while Codex may still be live. The stopped action verifies
    // native ownership again and refreshes this one inactive account there.
    const skipRefreshUntilStopped = nativeInactive && purpose === "preflight";
    const ensureFresh =
      nativeInactive && purpose === "stopped-native-mutation"
        ? (this.options.ensureFreshNativeRestoreCredential ?? this.options.ensureFreshCredential)
        : this.options.ensureFreshCredential;
    if (
      !ownedByRunningNativeCodex &&
      !skipRefreshUntilStopped &&
      ensureFresh !== undefined &&
      !(await ensureFresh(id))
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

  public async restoreAutomaticWhileStopped(
    diagnostic?: NativeAuthModeDiagnosticContext,
  ): Promise<void> {
    if (this.#state.mode === "automatic-router" && this.#state.operation === null) {
      this.options.background.resume();
      return;
    }
    let original: string;
    try {
      original = this.#diagnosticStepSync(diagnostic, "decrypt-backup-preflight", () =>
        this.#readOriginalCredentialBackup(),
      );
    } catch (backupError) {
      original = await this.#diagnosticStep(diagnostic, "recover-backup-from-active-auth", () =>
        this.#recoverOriginalCredentialBackup(backupError),
      );
    }
    // A stale original credential may need a provider refresh. Finish that
    // refresh before pause() closes refresh admission for the native mutation.
    const originalAccountId =
      this.#state.mode === "native-manual" && this.#state.operation === null
        ? await this.#prepareFreshOriginalCredential(original, true)
        : null;
    const originalBackupCiphertext = this.#state.originalAuthCiphertext;
    await this.#diagnosticStep(diagnostic, "pause-background-work", () => this.#pauseBackground());
    try {
      await this.#credentialMutex.runExclusive(() =>
        this.#restoreAutomaticUnderCredentialLock(
          original,
          originalAccountId,
          originalBackupCiphertext,
          diagnostic,
        ),
      );
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  async #restoreAutomaticUnderCredentialLock(
    originalBackup: string,
    originalAccountId: AccountId | null,
    originalBackupCiphertext: string | null,
    diagnostic?: NativeAuthModeDiagnosticContext,
  ): Promise<void> {
    if (this.#state.operation !== null) {
      throw new NativeAuthModeError("recovery-required", "Native mode recovery is required");
    }
    if (
      this.#state.mode !== "native-manual" ||
      this.#state.originalAuthCiphertext !== originalBackupCiphertext
    ) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "Native auth baseline changed before restore",
      );
    }
    const beforeState = this.#state;
    let original = originalBackup;
    let beforeAuth: string | null | undefined;
    try {
      beforeAuth = await this.#diagnosticStep(diagnostic, "read-auth-file", () =>
        this.#readAuthForReplacement(),
      );
      if (this.#state.mode === "native-manual" && this.#state.operation === null) {
        // The backup belongs to the credential that was active before native
        // mode.  If it is also the currently installed account, syncing the
        // current auth.json first could overwrite a newer vault credential
        // with an older local refresh-token bundle.  Resolve the backup from
        // the vault before any synchronization and only sync a different
        // currently active native account.
        const originalCredential = parseNativeCredential(original);
        if (beforeAuth !== null) {
          const currentCredential = parseUsableNativeCredential(beforeAuth);
          if (currentCredential !== null) {
            const current = await this.#observeCurrentCredential();
            if (current.credential.providerAccountId !== originalCredential.providerAccountId) {
              await this.#diagnosticStep(diagnostic, "synchronize-current-credential", () =>
                this.#synchronizeObservedCredential(current),
              );
            }
          }
        }
        original = await this.#readPreparedOriginalCredential(original, originalAccountId);
      }
      await this.#diagnosticStep(diagnostic, "write-transition-journal", () =>
        this.#writeState({
          ...this.#state,
          operation: "restoring",
          updatedAt: this.options.now().toISOString(),
        }),
      );
      await this.#diagnosticStep(diagnostic, "install-auth-file", () =>
        this.options.writeFile(this.options.authPath, original, {
          platform: this.options.platform,
        }),
      );
      await this.#diagnosticStep(diagnostic, "commit-mode-state", () =>
        this.#writeState(initialState(this.options.now)),
      );
    } catch (error) {
      if (this.#state.operation !== null && beforeAuth !== undefined) {
        try {
          const authToRestore = beforeAuth;
          await this.#diagnosticStep(diagnostic, "compensate-auth-file", () =>
            authToRestore === null
              ? this.options.removeFile(this.options.authPath).catch((removeError: unknown) => {
                  if ((removeError as NodeJS.ErrnoException).code !== "ENOENT") throw removeError;
                })
              : this.options.writeFile(this.options.authPath, authToRestore, {
                  platform: this.options.platform,
                }),
          );
          await this.#diagnosticStep(diagnostic, "compensate-mode-state", () =>
            this.#writeState(beforeState),
          );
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

  /** Install the UI login only while Codex is stopped; keep the prior baseline encrypted. */
  public activateInterfaceAccountWhileStopped(rawAccountId: string): Promise<void> {
    return this.#interfaceTransitionMutex.runExclusive(() =>
      this.#activateInterfaceAccountWhileStopped(rawAccountId),
    );
  }

  async #activateInterfaceAccountWhileStopped(rawAccountId: string): Promise<void> {
    if (this.#state.mode !== "automatic-router" || this.#state.operation !== null) {
      throw new NativeAuthModeError("recovery-required", "Automatic mode is not ready");
    }
    const id = accountId(rawAccountId);
    if (this.interfaceAccountId() === id) await this.interfaceCredential(id);
    const prepared = await this.#prepareStoredCredential(id);
    await this.#pauseBackground();
    try {
      await this.#credentialMutex.runExclusive(async () => {
        if (this.#state.mode !== "automatic-router" || this.#state.operation !== null) {
          throw new NativeAuthModeError("recovery-required", "Automatic mode is not ready");
        }
        const beforeState = this.#state;
        let beforeAuth: string | null | undefined;
        try {
          beforeAuth = await this.#readAuthForReplacement();
          if (this.interfaceAccountId() !== null && beforeAuth !== null) {
            const observed = await this.#observeCurrentCredential();
            if (observed.accountId !== this.interfaceAccountId()) {
              throw new NativeAuthModeError(
                "native-auth-drift",
                "Native interface account changed",
              );
            }
            await this.#synchronizeObservedCredential(observed);
          }
          const selected = await this.options.vault.get(prepared.id);
          if (selected === null) {
            throw new NativeAuthModeError("credential-incomplete", "Account credential is missing");
          }
          const nextAuth = nativeAuthDocument(selected);
          const originalAuthCiphertext =
            this.#state.originalAuthCiphertext ??
            (beforeAuth === null
              ? null
              : this.options.secureStorage.encryptString(beforeAuth).toString("base64"));
          await this.#writeState({
            ...this.#state,
            originalAuthCiphertext,
            operation: "installing",
            updatedAt: this.options.now().toISOString(),
          });
          await this.options.writeFile(this.options.authPath, nextAuth, {
            platform: this.options.platform,
          });
          await this.#writeState({
            ...this.#state,
            mode: "automatic-router",
            activeAccountId: null,
            interfaceAccountId: id,
            installedAuthSha256: sha256(nextAuth),
            trustedVaultCredentialDigest: vaultCredentialDigest(selected),
            operation: null,
            updatedAt: this.options.now().toISOString(),
          });
        } catch (error) {
          if (this.#state.operation !== null && beforeAuth !== undefined) {
            try {
              if (beforeAuth === null) {
                await this.options
                  .removeFile(this.options.authPath)
                  .catch((removeError: unknown) => {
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
                "Interface auth compensation failed",
                {
                  cause: new AggregateError(
                    [error, compensationError],
                    "Interface auth transition failed",
                  ),
                },
              );
            }
          }
          throw error;
        }
      });
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  public restoreAutomaticBaselineWhileStopped(exactUnlaunched = false): Promise<void> {
    return this.#interfaceTransitionMutex.runExclusive(() =>
      this.#restoreAutomaticBaselineWhileStopped(exactUnlaunched),
    );
  }

  async #restoreAutomaticBaselineWhileStopped(exactUnlaunched: boolean): Promise<void> {
    if (this.#state.mode !== "automatic-router" || this.#state.operation !== null) {
      throw new NativeAuthModeError("recovery-required", "Automatic mode is not ready");
    }
    if (this.interfaceAccountId() === null) return;
    const interfaceIdBefore = this.interfaceAccountId();
    const originalBefore =
      this.#state.originalAuthCiphertext === null ? null : this.#readOriginalCredentialBackup();
    // Refresh while the automatic-mode scheduler still admits work; pause()
    // then drains any accepted rotation before auth.json is changed.
    const originalAccountId =
      originalBefore === null || exactUnlaunched
        ? null
        : await this.#prepareFreshOriginalCredential(originalBefore);
    await this.#pauseBackground();
    try {
      await this.#credentialMutex.runExclusive(async () => {
        if (this.#state.mode !== "automatic-router" || this.#state.operation !== null) {
          throw new NativeAuthModeError("recovery-required", "Automatic mode is not ready");
        }
        if (this.interfaceAccountId() !== interfaceIdBefore) {
          throw new NativeAuthModeError("native-auth-drift", "Native interface account changed");
        }
        const original =
          this.#state.originalAuthCiphertext === null ? null : this.#readOriginalCredentialBackup();
        if (original !== originalBefore) {
          throw new NativeAuthModeError("native-auth-drift", "Native auth baseline changed");
        }
        const beforeState = this.#state;
        let beforeAuth: string | null | undefined;
        try {
          beforeAuth = await this.#readAuthForReplacement();
          const interfaceId = this.interfaceAccountId();
          if (exactUnlaunched) {
            if (beforeAuth === null || sha256(beforeAuth) !== beforeState.installedAuthSha256) {
              throw new NativeAuthModeError(
                "native-auth-drift",
                "Codex sign-in changed during setup",
              );
            }
          } else if (interfaceId !== null) await this.#interfaceCredential(interfaceId);
          const freshOriginal =
            original === null || exactUnlaunched
              ? original
              : await this.#readPreparedOriginalCredential(original, originalAccountId);
          await this.#writeState({
            ...this.#state,
            operation: "restoring",
            updatedAt: this.options.now().toISOString(),
          });
          if (freshOriginal === null) {
            await this.options.removeFile(this.options.authPath).catch((removeError: unknown) => {
              if ((removeError as NodeJS.ErrnoException).code !== "ENOENT") throw removeError;
            });
          } else {
            await this.options.writeFile(this.options.authPath, freshOriginal, {
              platform: this.options.platform,
            });
          }
          await this.#writeState(initialState(this.options.now));
        } catch (error) {
          if (this.#state.operation !== null && beforeAuth !== undefined) {
            try {
              if (beforeAuth === null) await this.options.removeFile(this.options.authPath);
              else
                await this.options.writeFile(this.options.authPath, beforeAuth, {
                  platform: this.options.platform,
                });
              await this.#writeState(beforeState);
            } catch (compensationError) {
              throw new NativeAuthModeError(
                "recovery-required",
                "Interface baseline compensation failed",
                {
                  cause: new AggregateError(
                    [error, compensationError],
                    "Interface baseline restore failed",
                  ),
                },
              );
            }
          }
          throw error;
        }
      });
    } finally {
      this.#resumeBackgroundAfterMutation();
    }
  }

  /**
   * Returns the newest credential for the account that owned auth.json before
   * native mode was activated.  The encrypted backup is deliberately only a
   * recovery identity/last-known value; restoring it verbatim can resurrect a
   * refresh token that was rotated while Codex was using another account.
   */
  async #prepareFreshOriginalCredential(
    original: string,
    nativeRestore = false,
  ): Promise<AccountId | null> {
    const observed = parseNativeCredential(original);
    const matched = await this.#matchStoredAccount(
      observed,
      nativeIdentity(observed),
      original,
      false,
    );
    const ensureFresh =
      nativeRestore && this.options.ensureFreshNativeRestoreCredential !== undefined
        ? this.options.ensureFreshNativeRestoreCredential
        : this.options.ensureFreshCredential;
    if (matched === null || ensureFresh === undefined) {
      return null;
    }
    if (!(await ensureFresh(matched))) {
      throw new NativeAuthModeError(
        "credential-incomplete",
        "The original native Codex credential could not be refreshed",
      );
    }
    return matched;
  }

  async #readPreparedOriginalCredential(
    original: string,
    matched: AccountId | null,
  ): Promise<string> {
    if (matched === null) return original;
    const observed = parseNativeCredential(original);
    const fresh = await this.options.vault.get(matched);
    if (fresh === null || fresh.accountId !== observed.providerAccountId) {
      throw new NativeAuthModeError(
        "credential-incomplete",
        "The refreshed original native Codex credential is unavailable",
      );
    }
    return nativeAuthDocument(fresh);
  }

  /**
   * Verifies the encrypted native baseline before Codex is stopped. The same
   * validation is repeated during the mutation, but this preflight keeps an
   * unreadable backup from causing an avoidable restart.
   */
  public async preflightAutomaticRestore(
    diagnostic?: NativeAuthModeDiagnosticContext,
  ): Promise<void> {
    await this.assertProfileOwnership();
    if (this.#state.mode === "automatic-router" && this.#state.operation === null) return;
    if (this.#state.operation !== null) {
      throw new NativeAuthModeError("recovery-required", "Native mode recovery is required");
    }
    try {
      this.#diagnosticStepSync(diagnostic, "decrypt-backup-preflight", () =>
        this.#readOriginalCredentialBackup(),
      );
    } catch (backupError) {
      await this.#diagnosticStep(diagnostic, "recover-backup-from-active-auth", () =>
        this.#verifiedActiveAuthForBackupRecovery(backupError),
      );
    }
  }

  async #verifiedActiveAuthForBackupRecovery(
    backupError: unknown,
  ): Promise<ObservedNativeCredential> {
    if (
      this.#state.mode !== "native-manual" ||
      this.#state.operation !== null ||
      this.#state.activeAccountId === null ||
      !this.options.secureStorage.isEncryptionAvailable()
    ) {
      throw backupError;
    }
    try {
      const observed = await this.#observeCurrentCredential();
      const expectedAccountId = accountId(this.#state.activeAccountId);
      if (observed.accountId !== expectedAccountId) {
        throw new NativeAuthModeError(
          "native-auth-drift",
          "Current native auth does not match the active managed account",
        );
      }
      return observed;
    } catch (recoveryError) {
      throw new NativeAuthModeError(
        "recovery-required",
        "Original native credential backup is unreadable and current auth cannot replace it",
        {
          cause: new AggregateError(
            [
              backupError instanceof Error
                ? backupError
                : new Error("Original native credential backup is unreadable"),
              recoveryError instanceof Error
                ? recoveryError
                : new Error("Current native credential could not be verified"),
            ],
            "Native credential backup recovery failed",
          ),
        },
      );
    }
  }

  async #recoverOriginalCredentialBackup(backupError: unknown): Promise<string> {
    const observed = await this.#verifiedActiveAuthForBackupRecovery(backupError);
    try {
      const originalAuthCiphertext = this.options.secureStorage
        .encryptString(observed.raw)
        .toString("base64");
      await this.#writeState({
        ...this.#state,
        originalAuthCiphertext,
        installedAuthSha256: observed.digest,
        updatedAt: this.options.now().toISOString(),
      });
      return observed.raw;
    } catch (recoveryError) {
      throw new NativeAuthModeError(
        "recovery-required",
        "Current native auth could not be stored as the new recovery baseline",
        {
          cause: new AggregateError(
            [
              backupError instanceof Error
                ? backupError
                : new Error("Original native credential backup is unreadable"),
              recoveryError instanceof Error
                ? recoveryError
                : new Error("Replacement native credential backup could not be persisted"),
            ],
            "Native credential backup replacement failed",
          ),
        },
      );
    }
  }

  #readOriginalCredentialBackup(): string {
    const encrypted = this.#state.originalAuthCiphertext;
    if (encrypted === null) {
      throw new NativeAuthModeError(
        "recovery-required",
        "Original native credential backup is unavailable",
      );
    }
    if (!this.options.secureStorage.isEncryptionAvailable()) {
      throw new NativeAuthModeError(
        "secure-storage-unavailable",
        "OS-backed encryption is unavailable",
      );
    }
    try {
      const original = this.options.secureStorage.decryptString(Buffer.from(encrypted, "base64"));
      parseNativeCredential(original);
      return original;
    } catch (error) {
      throw new NativeAuthModeError(
        "recovery-required",
        "Original native credential backup cannot be decrypted or validated",
        { cause: error },
      );
    }
  }

  async #pauseBackground(): Promise<void> {
    await this.assertProfileOwnership();
    try {
      await this.options.background.pause();
    } catch (error) {
      const timedOut =
        error instanceof Error && error.message === "Account background work did not stop in time";
      throw new NativeAuthModeError(
        timedOut ? "background-work-timeout" : "operation-failed",
        timedOut
          ? "Account background work did not stop before the integration transition"
          : "Account background work could not be paused",
        { cause: error },
      );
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

  async #observeCurrentCredential(signal?: AbortSignal): Promise<ObservedNativeCredential> {
    signal?.throwIfAborted();
    const raw = await this.#readAuth(signal);
    signal?.throwIfAborted();
    const credential = parseNativeCredential(raw);
    const identity = nativeIdentity(credential);
    return {
      raw,
      digest: sha256(raw),
      credential,
      identity,
      accountId: await this.#matchStoredAccount(credential, identity, raw, true, signal),
    };
  }

  async #observeCurrentCredentialUnchecked(): Promise<ObservedNativeCredential> {
    const raw = await this.#readAuthFileUnchecked();
    const credential = parseNativeCredential(raw);
    const identity = nativeIdentity(credential);
    return {
      raw,
      digest: sha256(raw),
      credential,
      identity,
      accountId: await this.#matchStoredAccount(credential, identity, raw, false),
    };
  }

  async #readAuthFileUnchecked(): Promise<string> {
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

  async #canAdoptCurrentProfile(): Promise<boolean> {
    try {
      if (
        this.#state.operation !== null ||
        this.options.getOpenedProfile() === null ||
        this.#state.profileIdentity === null ||
        this.#state.profileIdentity === undefined
      )
        return false;
      const current = await readCodexProfileIdentity(this.options.codexHome);
      if (
        current.realPath !== this.#state.profileIdentity.realPath ||
        current.inode !== this.#state.profileIdentity.inode ||
        current.device === this.#state.profileIdentity.device
      )
        return false;
      const observed = await this.#observeCurrentCredentialUnchecked();
      await this.#validateProfileAdoptionCredential(observed);
      return true;
    } catch {
      return false;
    }
  }

  async #validateProfileAdoptionCredential(observed: ObservedNativeCredential) {
    const stored =
      observed.accountId === null ? null : await this.options.vault.get(observed.accountId);
    if (stored === null || stored.accountId !== observed.credential.providerAccountId) {
      throw new NativeAuthModeError("native-auth-drift", "Saved account identity does not match");
    }
    if (
      this.#state.mode === "automatic-router" &&
      (this.#state.interfaceAccountId !== observed.accountId ||
        this.#state.installedAuthSha256 !== observed.digest ||
        stored.accessToken !== observed.credential.accessToken ||
        stored.refreshToken !== observed.credential.refreshToken ||
        stored.idToken !== observed.credential.idToken)
    ) {
      // Device adoption must not broaden trust or re-enroll stale credentials.
      throw new NativeAuthModeError(
        "native-auth-drift",
        "The automatic interface credential changed",
      );
    }
    return stored;
  }

  async #refreshOpenedProfileIfStateMatches(): Promise<boolean> {
    try {
      const expected = this.#state.profileIdentity;
      if (expected === null || expected === undefined) return false;
      const current = await readCodexProfileIdentity(this.options.codexHome);
      if (!sameCodexProfile(expected, current)) return false;
      this.options.setOpenedProfile(current);
      return true;
    } catch {
      return false;
    }
  }

  async #profileChangedStatus(): Promise<NativeAuthModeStatus> {
    const profileAdoptionAvailable = await this.#canAdoptCurrentProfile();
    return {
      mode: this.#state.mode,
      activeAccountId: null,
      observedAccount: null,
      available: false,
      errorCode: "native-profile-changed",
      ...(profileAdoptionAvailable ? { profileAdoptionAvailable: true } : {}),
    };
  }

  async #matchStoredAccount(
    credential: ReturnType<typeof parseNativeCredential>,
    identity: OAuthIdentity,
    raw: string,
    allowInstalledTieBreak: boolean,
    signal?: AbortSignal,
  ): Promise<AccountId | null> {
    signal?.throwIfAborted();
    let contextCount = 0;
    const matches: Array<{
      readonly accountId: AccountId;
      readonly score: number;
    }> = [];
    for (const { entity } of await this.options.accounts.list()) {
      signal?.throwIfAborted();
      const stored = await this.options.vault.get(entity.id);
      signal?.throwIfAborted();
      if (stored?.accountId !== credential.providerAccountId) continue;
      contextCount += 1;

      // `tokens.account_id` identifies the provider context, not always the
      // person using it. Team/K12 credentials can therefore share one account
      // id while carrying distinct email/subject claims. Matching only on the
      // context made every such pool look like native-auth-drift and disabled
      // all native account actions. Prefer cryptographic material and stable
      // user claims, while retaining a unique-context fallback for legacy
      // credentials whose JWT claims are unavailable.
      let storedIdentity: OAuthIdentity | null = null;
      try {
        storedIdentity = extractOAuthIdentity(stored.accessToken, stored.idToken);
      } catch {
        // A malformed historical token must not prevent other candidates from
        // being considered; the selected credential is still validated below.
      }
      const exactCredential =
        stored.accessToken === credential.accessToken &&
        stored.refreshToken === credential.refreshToken &&
        stored.idToken === credential.idToken;
      if (
        !exactCredential &&
        identity.providerSubject !== undefined &&
        storedIdentity?.providerSubject !== undefined &&
        storedIdentity.providerSubject !== identity.providerSubject
      ) {
        continue;
      }
      const subjectMatch =
        identity.providerSubject !== undefined &&
        storedIdentity?.providerSubject === identity.providerSubject;
      // When old tokens are opaque, the persisted email is still evidence
      // against assigning a different person's native login to this row.
      const savedEmail =
        storedIdentity?.normalizedEmail ??
        (entity.normalizedEmail.length > 0 ? entity.normalizedEmail : undefined);
      if (
        !exactCredential &&
        !subjectMatch &&
        identity.normalizedEmail !== undefined &&
        savedEmail !== undefined &&
        savedEmail !== identity.normalizedEmail
      ) {
        continue;
      }
      const emailMatch =
        identity.normalizedEmail !== undefined &&
        (storedIdentity?.normalizedEmail === identity.normalizedEmail ||
          entity.normalizedEmail === identity.normalizedEmail);
      const score = exactCredential ? 3 : subjectMatch ? 2 : emailMatch ? 1 : 0;
      matches.push({ accountId: entity.id, score });
    }

    if (matches.length === 0) return null;
    if (matches.length === 1 && (contextCount === 1 || matches[0]!.score > 0)) {
      return matches[0]!.accountId;
    }
    const highestScore = Math.max(...matches.map((candidate) => candidate.score));
    const best = matches.filter((candidate) => candidate.score === highestScore);
    if (best.length === 1 && highestScore > 0) return best[0]!.accountId;

    // The persisted account is only a tie-breaker for the currently installed
    // file, never for the original backup. When neither proves ownership,
    // changing auth.json must fail closed rather than pick an arbitrary user.
    const active = allowInstalledTieBreak
      ? best.find(
          (candidate) =>
            candidate.accountId ===
              (this.#state.mode === "native-manual"
                ? this.#state.activeAccountId
                : this.#state.interfaceAccountId) &&
            this.#state.installedAuthSha256 === sha256(raw),
        )
      : undefined;
    if (active !== undefined) return active.accountId;
    throw new NativeAuthModeError(
      "native-auth-drift",
      "Multiple local accounts match the native Codex identity",
    );
  }

  async #validateObservedCredential(observed: ObservedNativeCredential, signal?: AbortSignal) {
    await this.assertProfileOwnership();
    await assertNoPendingNativeProfileRepair(
      path.join(path.dirname(this.options.statePath), "integration"),
    );
    signal?.throwIfAborted();
    if (observed.accountId === null) {
      throw new NativeAuthModeError("account-not-found", "Observed account was not found");
    }
    if (
      this.#state.mode === "automatic-router" &&
      this.#state.interfaceAccountId !== null &&
      this.#state.interfaceAccountId !== undefined &&
      observed.accountId !== this.#state.interfaceAccountId
    ) {
      throw new NativeAuthModeError("native-auth-drift", "Native interface account changed");
    }
    const stored = await this.options.vault.get(observed.accountId);
    signal?.throwIfAborted();
    await this.assertProfileOwnership();
    if (
      stored === null ||
      stored.accountId === undefined ||
      stored.accountId !== observed.credential.providerAccountId
    ) {
      throw new NativeAuthModeError("native-auth-drift", "Native auth identity changed");
    }
    const installedAccountId =
      this.#state.mode === "native-manual"
        ? this.#state.activeAccountId
        : this.#state.interfaceAccountId;
    const trustedDigest =
      installedAccountId === observed.accountId
        ? this.#state.trustedVaultCredentialDigest
        : undefined;
    const storedDigest = vaultCredentialDigest(stored);
    const credentialChanged =
      stored.accessToken !== observed.credential.accessToken ||
      stored.refreshToken !== observed.credential.refreshToken ||
      stored.idToken !== observed.credential.idToken;
    if (trustedDigest === undefined || trustedDigest === null) {
      // Legacy state has no proof that a newer vault credential was not
      // enrolled while this auth.json was installed. It can be adopted only
      // when the complete native token bundle already equals the vault.
      if (credentialChanged) {
        throw new NativeAuthModeError(
          "native-auth-drift",
          "Native auth is not the trusted vault credential",
        );
      }
    } else if (trustedDigest !== storedDigest && credentialChanged) {
      throw new NativeAuthModeError(
        "native-auth-drift",
        "Stored credential changed outside native auth",
      );
    }
    return { stored, installedAccountId, trustedDigest, storedDigest, credentialChanged };
  }

  async #synchronizeObservedCredential(
    observed: ObservedNativeCredential,
    signal?: AbortSignal,
  ): Promise<void> {
    const { stored, installedAccountId, trustedDigest, storedDigest, credentialChanged } =
      await this.#validateObservedCredential(observed, signal);
    if (observed.accountId === null) {
      throw new NativeAuthModeError("account-not-found", "Observed account was not found");
    }
    const storedAccountId = stored.accountId;
    if (storedAccountId === undefined) {
      throw new NativeAuthModeError("native-auth-drift", "Stored credential has no account id");
    }
    if (
      installedAccountId === observed.accountId &&
      this.#state.installedAuthSha256 === observed.digest &&
      trustedDigest === storedDigest
    )
      return;
    let nextDigest = storedDigest;
    if (credentialChanged) {
      const expiresAt = jwtExpiry(observed.credential.accessToken) ?? stored.expiresAt;
      const next: OAuthCredentialSecret = {
        accessToken: observed.credential.accessToken,
        refreshToken: observed.credential.refreshToken,
        idToken: observed.credential.idToken,
        ...(expiresAt === undefined ? {} : { expiresAt }),
        accountId: storedAccountId,
        ...(stored.workspaceId === undefined ? {} : { workspaceId: stored.workspaceId }),
        tokenVersion: stored.tokenVersion + 1,
      };
      signal?.throwIfAborted();
      await this.assertProfileOwnership();
      await assertNoPendingNativeProfileRepair(
        path.join(path.dirname(this.options.statePath), "integration"),
      );
      const committed = await this.options.vault.putIfUnchanged(observed.accountId, stored, next);
      signal?.throwIfAborted();
      if (!committed) {
        throw new NativeAuthModeError(
          "native-auth-drift",
          "Stored credential changed during native synchronization",
        );
      }
      nextDigest = vaultCredentialDigest(next);
    }
    signal?.throwIfAborted();
    await this.#writeState({
      ...this.#state,
      ...(this.#state.mode === "native-manual"
        ? { activeAccountId: observed.accountId }
        : { interfaceAccountId: observed.accountId }),
      installedAuthSha256: observed.digest,
      trustedVaultCredentialDigest: nextDigest,
      updatedAt: this.options.now().toISOString(),
    });
    signal?.throwIfAborted();
    if (credentialChanged) {
      const identityCredential: AccountIdentityCredential = {
        accessToken: observed.credential.accessToken,
        idToken: observed.credential.idToken,
        accountId: observed.credential.providerAccountId,
      };
      await this.options.metadata?.reconcileAccount(observed.accountId, identityCredential);
    }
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

  async #canPrepareFileStore(): Promise<boolean> {
    if (
      this.options.platform !== "win32" ||
      this.#state.mode !== "automatic-router" ||
      hasProfileOwnership(this.#state)
    )
      return false;
    try {
      const stat = await fs.lstat(this.options.configPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) return false;
      const config = await fs.readFile(this.options.configPath, "utf8");
      const plan = planFileCredentialStore(config);
      return plan !== null && plan !== config;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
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
    await this.assertProfileOwnership();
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

  async #readAuth(signal?: AbortSignal): Promise<string> {
    await this.assertProfileOwnership();
    signal?.throwIfAborted();
    let stat;
    try {
      stat = await fs.lstat(this.options.authPath);
    } catch {
      throw new NativeAuthModeError("native-auth-missing", "Native auth file is missing");
    }
    signal?.throwIfAborted();
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > MAX_AUTH_BYTES) {
      throw new NativeAuthModeError("native-auth-drift", "Native auth path is unsafe");
    }
    return fs.readFile(this.options.authPath, "utf8");
  }

  async #writeState(state: NativeAuthModeState): Promise<void> {
    await this.assertProfileOwnership();
    await assertNoPendingNativeProfileRepair(
      path.join(path.dirname(this.options.statePath), "integration"),
    );
    state = { ...state, profileIdentity: this.options.getOpenedProfile() };
    await this.options.writeFile(this.options.statePath, `${JSON.stringify(state, null, 2)}\n`, {
      platform: this.options.platform,
    });
    this.#state = state;
  }
}
