import {
  accountId,
  AccountAlreadyExistsError,
  createAsyncMutex,
  DomainError,
  EntityNotFoundError,
  normalizeAccountEmail,
  accountIssueCodes,
  accountIssueSources,
  accountRoutingPriorities,
  RevisionConflictError,
  type AccountRepository,
  type AccountId,
  type AsyncMutex,
  type ManualPinRepository,
  type ManagedAccount,
  type AccountIssue,
  type AccountRoutingPriority,
  accountCredentialSources,
  type VersionedEntity,
} from "@codex-switcher/core";
import type { DatabaseSync, StatementResultingChanges } from "node:sqlite";

import { getConnection, type MetadataDatabase } from "../database/metadata-database.js";

type AccountRecord = VersionedEntity<ManagedAccount>;

function asError(value: unknown, message: string): Error {
  return value instanceof Error ? value : new Error(message, { cause: value });
}

function requiredString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new TypeError(`Account row has invalid ${key}`);
  return value;
}

function optionalString(row: Record<string, unknown>, key: string): string | undefined {
  const value = row[key];
  if (value === null) return undefined;
  if (typeof value !== "string") throw new TypeError(`Account row has invalid ${key}`);
  return value;
}

function booleanInteger(row: Record<string, unknown>, key: string): boolean {
  const value = row[key];
  if (value !== 0 && value !== 1) throw new TypeError(`Account row has invalid ${key}`);
  return value === 1;
}

function optionalBooleanInteger(row: Record<string, unknown>, key: string): boolean | undefined {
  const value = row[key];
  if (value === null) return undefined;
  if (value !== 0 && value !== 1) throw new TypeError(`Account row has invalid ${key}`);
  return value === 1;
}

function routingPriority(row: Record<string, unknown>): AccountRoutingPriority {
  const value = row["routing_priority"];
  if (
    typeof value !== "number" ||
    !accountRoutingPriorities.includes(value as AccountRoutingPriority)
  ) {
    throw new TypeError("Account row has invalid routing_priority");
  }
  return value as AccountRoutingPriority;
}

function decodeIssue(value: unknown): AccountIssue | undefined {
  if (value === null) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > 2_048) {
    throw new TypeError("Account row has invalid issue_json");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new TypeError("Account row has invalid issue_json");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError("Account row has invalid issue_json");
  }
  const record = parsed as Record<string, unknown>;
  const code = record["code"];
  const source = record["source"];
  const observedAt = record["observedAt"];
  const httpStatus = record["httpStatus"];
  const providerCode = record["providerCode"];
  if (
    typeof code !== "string" ||
    !accountIssueCodes.includes(code as AccountIssue["code"]) ||
    typeof source !== "string" ||
    !accountIssueSources.includes(source as AccountIssue["source"]) ||
    typeof observedAt !== "string" ||
    !isCanonicalTimestamp(observedAt) ||
    (httpStatus !== undefined &&
      (typeof httpStatus !== "number" ||
        !Number.isSafeInteger(httpStatus) ||
        httpStatus < 100 ||
        httpStatus > 599)) ||
    (providerCode !== undefined &&
      (typeof providerCode !== "string" ||
        providerCode.length === 0 ||
        providerCode.length > 128 ||
        !/^[A-Za-z0-9_.:-]+$/u.test(providerCode)))
  ) {
    throw new TypeError("Account row has invalid issue_json");
  }
  return {
    code: code as AccountIssue["code"],
    source: source as AccountIssue["source"],
    observedAt,
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(providerCode === undefined ? {} : { providerCode }),
  };
}

function encodeIssue(issue: AccountIssue | undefined): string | null {
  return issue === undefined ? null : JSON.stringify(issue);
}

function revisionNumber(row: Record<string, unknown>): number {
  const revision = row["revision"];
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new TypeError("Account row has invalid revision");
  }
  return revision;
}

function isCanonicalTimestamp(value: string): boolean {
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value;
}

function validateAccount(account: ManagedAccount): void {
  if (
    account.email.trim().length === 0 ||
    account.normalizedEmail !== normalizeAccountEmail(account.email) ||
    !isCanonicalTimestamp(account.createdAt) ||
    !isCanonicalTimestamp(account.updatedAt) ||
    account.createdAt > account.updatedAt ||
    account.enabled !== (account.status !== "disabled") ||
    !accountRoutingPriorities.includes(account.routingPriority)
  ) {
    throw new DomainError("INVALID_DOMAIN_VALUE", "Account metadata is invalid");
  }
  for (const value of [
    account.displayName,
    account.plan,
    account.authProvider,
    account.providerAccountId,
    account.workspaceId,
    account.workspaceName,
    account.workspaceRole,
    account.lastAuthenticatedAt,
    account.lastSuccessfulRequestAt,
    account.issue?.providerCode,
  ]) {
    if (value !== undefined && value.trim().length === 0) {
      throw new DomainError("INVALID_DOMAIN_VALUE", "Optional account metadata must not be empty");
    }
  }
  for (const timestamp of [
    account.lastAuthenticatedAt,
    account.lastSuccessfulRequestAt,
    account.subscriptionStartedAt,
    account.subscriptionActiveUntil,
    account.subscriptionLastCheckedAt,
  ]) {
    if (timestamp !== undefined && !isCanonicalTimestamp(timestamp)) {
      throw new DomainError("INVALID_DOMAIN_VALUE", "Account timestamp is invalid");
    }
  }
  if (account.issue !== undefined) {
    decodeIssue(encodeIssue(account.issue));
  }
}

function decodeAccount(row: Record<string, unknown>): AccountRecord {
  const status = requiredString(row, "status");
  if (
    ![
      "unknown",
      "ready",
      "refreshing",
      "cooldown",
      "quota-exhausted",
      "reauth-required",
      "disabled",
      "error",
    ].includes(status)
  ) {
    throw new TypeError("Account row has invalid status");
  }
  const displayName = optionalString(row, "display_name");
  const plan = optionalString(row, "plan");
  const authProvider = optionalString(row, "auth_provider");
  const credentialSource = optionalString(row, "credential_source");
  if (
    credentialSource !== undefined &&
    !accountCredentialSources.includes(
      credentialSource as (typeof accountCredentialSources)[number],
    )
  ) {
    throw new TypeError("Account row has invalid credential_source");
  }
  const emailVerified = optionalBooleanInteger(row, "email_verified");
  const mfaRequired = optionalBooleanInteger(row, "mfa_required");
  const subscriptionStartedAt = optionalString(row, "subscription_started_at");
  const subscriptionActiveUntil = optionalString(row, "subscription_active_until");
  const subscriptionLastCheckedAt = optionalString(row, "subscription_last_checked_at");
  const providerAccountId = optionalString(row, "provider_account_id");
  const workspaceId = optionalString(row, "workspace_id");
  const workspaceName = optionalString(row, "workspace_name");
  const workspaceRole = optionalString(row, "workspace_role");
  const lastAuthenticatedAt = optionalString(row, "last_authenticated_at");
  const lastSuccessfulRequestAt = optionalString(row, "last_successful_request_at");
  const issue = decodeIssue(row["issue_json"]);
  const entity: ManagedAccount = {
    id: accountId(requiredString(row, "id")),
    email: requiredString(row, "email"),
    normalizedEmail: requiredString(row, "normalized_email"),
    ...(displayName === undefined ? {} : { displayName }),
    ...(plan === undefined ? {} : { plan }),
    ...(authProvider === undefined ? {} : { authProvider }),
    ...(credentialSource === undefined
      ? {}
      : { credentialSource: credentialSource as (typeof accountCredentialSources)[number] }),
    ...(emailVerified === undefined ? {} : { emailVerified }),
    ...(mfaRequired === undefined ? {} : { mfaRequired }),
    ...(subscriptionStartedAt === undefined ? {} : { subscriptionStartedAt }),
    ...(subscriptionActiveUntil === undefined ? {} : { subscriptionActiveUntil }),
    ...(subscriptionLastCheckedAt === undefined ? {} : { subscriptionLastCheckedAt }),
    ...(providerAccountId === undefined ? {} : { providerAccountId }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(workspaceName === undefined ? {} : { workspaceName }),
    ...(workspaceRole === undefined ? {} : { workspaceRole }),
    status: status as ManagedAccount["status"],
    ...(issue === undefined ? {} : { issue }),
    enabled: booleanInteger(row, "enabled"),
    manuallyPinned: booleanInteger(row, "manually_pinned"),
    routingPriority: routingPriority(row),
    createdAt: requiredString(row, "created_at"),
    updatedAt: requiredString(row, "updated_at"),
    ...(lastAuthenticatedAt === undefined ? {} : { lastAuthenticatedAt }),
    ...(lastSuccessfulRequestAt === undefined ? {} : { lastSuccessfulRequestAt }),
  };
  validateAccount(entity);
  return { entity, revision: revisionNumber(row) };
}

const ACCOUNT_COLUMNS = `
  id, email, normalized_email, display_name, plan, auth_provider, credential_source, email_verified, mfa_required,
  subscription_started_at, subscription_active_until, subscription_last_checked_at,
  provider_account_id, workspace_id, workspace_name, workspace_role,
  status, enabled, manually_pinned, routing_priority, created_at, updated_at,
  last_authenticated_at, last_successful_request_at, revision, issue_json
`;

function findByIdSync(connection: DatabaseSync, id: string): AccountRecord | null {
  const row = connection.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?`).get(id);
  return row === undefined ? null : decodeAccount(row);
}

function findByNormalizedEmailSync(
  connection: DatabaseSync,
  normalizedEmail: string,
): AccountRecord | null {
  const rows = connection
    .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE normalized_email = ?`)
    .all(normalizedEmail);
  // Email alone is no longer a complete identity once one user can have
  // personal and workspace entitlements. Never return an arbitrary row.
  if (rows.length !== 1) return null;
  return decodeAccount(rows[0]!);
}

function findByIdentityScopeSync(
  connection: DatabaseSync,
  normalizedEmail: string,
  providerAccountId: string | undefined,
  excludeId?: string,
): AccountRecord | null {
  const row = connection
    .prepare(
      `SELECT ${ACCOUNT_COLUMNS} FROM accounts
         WHERE normalized_email = ? COLLATE NOCASE
           AND IFNULL(provider_account_id, IFNULL(workspace_id, '')) = IFNULL(?, '')
           AND (? IS NULL OR id <> ?)
         LIMIT 1`,
    )
    .get(
      normalizeAccountEmail(normalizedEmail),
      providerAccountId ?? null,
      excludeId ?? null,
      excludeId ?? null,
    );
  return row === undefined ? null : decodeAccount(row);
}

function changedRows(result: StatementResultingChanges): number {
  return typeof result.changes === "bigint" ? Number(result.changes) : result.changes;
}

function promiseFromSync<T>(operation: () => T): Promise<T> {
  try {
    return Promise.resolve(operation());
  } catch (error) {
    return Promise.reject(asError(error, "Account repository operation failed"));
  }
}

export class SqliteAccountRepository implements AccountRepository, ManualPinRepository {
  readonly #connection: DatabaseSync;

  public constructor(
    database: MetadataDatabase,
    private readonly writeMutex: AsyncMutex = createAsyncMutex(),
  ) {
    this.#connection = getConnection(database);
  }

  public list(): Promise<readonly AccountRecord[]> {
    return promiseFromSync(() =>
      this.#connection
        .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY created_at, id`)
        .all()
        .map(decodeAccount),
    );
  }

  public findById(id: ManagedAccount["id"]): Promise<AccountRecord | null> {
    return promiseFromSync(() => findByIdSync(this.#connection, id));
  }

  public findByNormalizedEmail(normalizedEmail: string): Promise<AccountRecord | null> {
    return promiseFromSync(() =>
      findByNormalizedEmailSync(this.#connection, normalizeAccountEmail(normalizedEmail)),
    );
  }

  public getGlobalManualPin(): Promise<AccountId | null> {
    return promiseFromSync(() => {
      const rows = this.#connection
        .prepare("SELECT id FROM accounts WHERE manually_pinned = 1 ORDER BY id LIMIT 2")
        .all();
      if (rows.length > 1) {
        throw new DomainError("INVALID_DOMAIN_VALUE", "Multiple global account pins exist");
      }
      const value = rows[0]?.["id"];
      return value === undefined ? null : accountId(requiredString({ id: value }, "id"));
    });
  }

  public setGlobalManualPin(id: AccountId | null, updatedAt: string): Promise<void> {
    return this.#write(() => {
      if (!isCanonicalTimestamp(updatedAt)) {
        throw new DomainError("INVALID_DOMAIN_VALUE", "Manual pin timestamp is invalid");
      }
      const target = id === null ? null : findByIdSync(this.#connection, accountId(id));
      if (id !== null && target === null) throw new EntityNotFoundError("Account");
      if (target?.entity.manuallyPinned === true) return;

      if (id === null) {
        this.#connection
          .prepare(
            `UPDATE accounts
                SET manually_pinned = 0, updated_at = ?, revision = revision + 1
              WHERE manually_pinned = 1`,
          )
          .run(updatedAt);
        return;
      }

      this.#connection
        .prepare(
          `UPDATE accounts
              SET manually_pinned = 0, updated_at = ?, revision = revision + 1
            WHERE manually_pinned = 1 AND id <> ?`,
        )
        .run(updatedAt, id);
      const result = this.#connection
        .prepare(
          `UPDATE accounts
              SET manually_pinned = 1, updated_at = ?, revision = revision + 1
            WHERE id = ? AND manually_pinned = 0`,
        )
        .run(updatedAt, id);
      if (changedRows(result) !== 1) throw new EntityNotFoundError("Account");
    });
  }

  public create(account: ManagedAccount): Promise<AccountRecord> {
    return this.#write(() => {
      validateAccount(account);
      if (
        findByIdSync(this.#connection, account.id) !== null ||
        findByIdentityScopeSync(
          this.#connection,
          account.normalizedEmail,
          account.providerAccountId ?? account.workspaceId,
        ) !== null
      ) {
        throw new AccountAlreadyExistsError();
      }
      try {
        this.#connection
          .prepare(
            `INSERT INTO accounts (
              id, email, normalized_email, display_name, plan,
              auth_provider, credential_source, email_verified, mfa_required,
              subscription_started_at, subscription_active_until, subscription_last_checked_at,
              provider_account_id, workspace_id, workspace_name, workspace_role,
              status, enabled, manually_pinned, routing_priority, created_at, updated_at,
              last_authenticated_at, last_successful_request_at, revision, issue_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          )
          .run(
            account.id,
            account.email,
            account.normalizedEmail,
            account.displayName ?? null,
            account.plan ?? null,
            account.authProvider ?? null,
            account.credentialSource ?? null,
            account.emailVerified === undefined ? null : account.emailVerified ? 1 : 0,
            account.mfaRequired === undefined ? null : account.mfaRequired ? 1 : 0,
            account.subscriptionStartedAt ?? null,
            account.subscriptionActiveUntil ?? null,
            account.subscriptionLastCheckedAt ?? null,
            account.providerAccountId ?? null,
            account.workspaceId ?? null,
            account.workspaceName ?? null,
            account.workspaceRole ?? null,
            account.status,
            account.enabled ? 1 : 0,
            account.manuallyPinned ? 1 : 0,
            account.routingPriority,
            account.createdAt,
            account.updatedAt,
            account.lastAuthenticatedAt ?? null,
            account.lastSuccessfulRequestAt ?? null,
            encodeIssue(account.issue),
          );
      } catch (error) {
        if (
          findByIdSync(this.#connection, account.id) !== null ||
          findByIdentityScopeSync(
            this.#connection,
            account.normalizedEmail,
            account.providerAccountId ?? account.workspaceId,
          ) !== null
        ) {
          throw new AccountAlreadyExistsError();
        }
        throw asError(error, "Account insert failed");
      }
      return findByIdSync(this.#connection, account.id) ?? this.#missing();
    });
  }

  public update(account: ManagedAccount, expectedRevision: number): Promise<AccountRecord> {
    return this.#write(() => {
      validateAccount(account);
      this.#validateRevision(expectedRevision);
      const current = findByIdSync(this.#connection, account.id);
      if (current === null) throw new EntityNotFoundError("Account");
      if (current.revision !== expectedRevision) {
        throw new RevisionConflictError("Account", expectedRevision, current.revision);
      }
      if (current.entity.createdAt !== account.createdAt) {
        throw new DomainError("INVALID_DOMAIN_VALUE", "Account creation time is immutable");
      }
      const duplicate = findByIdentityScopeSync(
        this.#connection,
        account.normalizedEmail,
        account.providerAccountId ?? account.workspaceId,
        account.id,
      );
      if (duplicate !== null) {
        throw new AccountAlreadyExistsError();
      }

      const result = this.#connection
        .prepare(
          `UPDATE accounts SET
            email = ?, normalized_email = ?, display_name = ?, plan = ?,
            auth_provider = ?, credential_source = ?, email_verified = ?, mfa_required = ?,
            subscription_started_at = ?, subscription_active_until = ?,
            subscription_last_checked_at = ?, provider_account_id = ?, workspace_id = ?,
            workspace_name = ?,
            workspace_role = ?, status = ?, enabled = ?,
            manually_pinned = ?, routing_priority = ?, updated_at = ?, last_authenticated_at = ?,
            last_successful_request_at = ?, issue_json = ?, revision = revision + 1
           WHERE id = ? AND revision = ?`,
        )
        .run(
          account.email,
          account.normalizedEmail,
          account.displayName ?? null,
          account.plan ?? null,
          account.authProvider ?? null,
          account.credentialSource ?? null,
          account.emailVerified === undefined ? null : account.emailVerified ? 1 : 0,
          account.mfaRequired === undefined ? null : account.mfaRequired ? 1 : 0,
          account.subscriptionStartedAt ?? null,
          account.subscriptionActiveUntil ?? null,
          account.subscriptionLastCheckedAt ?? null,
          account.providerAccountId ?? null,
          account.workspaceId ?? null,
          account.workspaceName ?? null,
          account.workspaceRole ?? null,
          account.status,
          account.enabled ? 1 : 0,
          account.manuallyPinned ? 1 : 0,
          account.routingPriority,
          account.updatedAt,
          account.lastAuthenticatedAt ?? null,
          account.lastSuccessfulRequestAt ?? null,
          encodeIssue(account.issue),
          account.id,
          expectedRevision,
        );
      if (changedRows(result) !== 1) {
        const latest = findByIdSync(this.#connection, account.id);
        if (latest === null) throw new EntityNotFoundError("Account");
        throw new RevisionConflictError("Account", expectedRevision, latest.revision);
      }
      return findByIdSync(this.#connection, account.id) ?? this.#missing();
    });
  }

  public remove(id: ManagedAccount["id"], expectedRevision: number): Promise<boolean> {
    return this.#write(() => {
      this.#validateRevision(expectedRevision);
      const current = findByIdSync(this.#connection, id);
      if (current === null) return false;
      if (current.revision !== expectedRevision) {
        throw new RevisionConflictError("Account", expectedRevision, current.revision);
      }
      const result = this.#connection
        .prepare("DELETE FROM accounts WHERE id = ? AND revision = ?")
        .run(id, expectedRevision);
      if (changedRows(result) !== 1) {
        const latest = findByIdSync(this.#connection, id);
        if (latest === null) return false;
        throw new RevisionConflictError("Account", expectedRevision, latest.revision);
      }
      return true;
    });
  }

  #write<T>(operation: () => T): Promise<T> {
    return this.writeMutex.runExclusive(() => {
      this.#connection.exec("BEGIN IMMEDIATE");
      try {
        const result = operation();
        this.#connection.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          this.#connection.exec("ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError(
            [
              asError(error, "Account transaction failed"),
              asError(rollbackError, "Account transaction rollback failed"),
            ],
            "Account transaction and rollback both failed",
          );
        }
        throw asError(error, "Account transaction failed");
      }
    });
  }

  #validateRevision(revision: number): void {
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new DomainError("INVALID_DOMAIN_VALUE", "Expected revision must be non-negative");
    }
  }

  #missing(): never {
    throw new EntityNotFoundError("Account");
  }
}
