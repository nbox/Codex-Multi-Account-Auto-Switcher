import {
  decodeJwtClaims,
  extractOAuthIdentity,
  type ImportOAuthCredential,
  type OAuthIdentity,
} from "@codex-switcher/auth";
import type { AccountCredentialSource } from "@codex-switcher/core";

const MAX_IMPORT_FILE_BYTES = 1 * 1024 * 1024;
const MAX_SECRET_LENGTH = 256 * 1024;

export interface CredentialImportCandidate {
  readonly source: AccountCredentialSource;
  readonly credential: ImportOAuthCredential;
  readonly identity: OAuthIdentity;
}

export class CredentialImportError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "CredentialImportError";
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_SECRET_LENGTH
    ? value
    : undefined;
}

function firstString(source: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = stringValue(source[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function expiryFromAccessToken(accessToken: string, now: Date): string {
  const exp = decodeJwtClaims(accessToken)?.["exp"];
  if (typeof exp === "number" && Number.isFinite(exp) && exp > 0) {
    return new Date(exp * 1_000).toISOString();
  }
  // A non-JWT access token has no trustworthy expiry. Mark it immediately
  // stale so the existing refresh coordinator performs a real refresh before use.
  return now.toISOString();
}

function withAccountId(identity: OAuthIdentity, accountId: string | undefined): OAuthIdentity {
  if (
    accountId !== undefined &&
    identity.providerAccountId !== undefined &&
    identity.providerAccountId !== accountId
  ) {
    throw new CredentialImportError("Credential account_id conflicts with the token identity");
  }
  if (accountId === undefined || identity.providerAccountId !== undefined) return identity;
  const selected = identity.workspaces.find((workspace) => workspace.id === accountId);
  const updated = { ...identity, providerAccountId: accountId };
  if (selected === undefined) Reflect.deleteProperty(updated, "workspace");
  return selected === undefined ? updated : { ...updated, workspace: selected };
}

function candidateFromTokenRecord(
  source: AccountCredentialSource,
  tokenRecord: Record<string, unknown>,
  now: Date,
  accountIdHint?: string,
): CredentialImportCandidate | null {
  const accessToken = firstString(tokenRecord, ["access_token", "accessToken"]);
  const refreshToken = firstString(tokenRecord, ["refresh_token", "refreshToken"]);
  const idToken = firstString(tokenRecord, ["id_token", "idToken"]);
  const accountId =
    firstString(tokenRecord, ["account_id", "accountId", "chatgpt_account_id"]) ?? accountIdHint;
  if (accessToken === undefined || refreshToken === undefined) return null;
  const identity = withAccountId(extractOAuthIdentity(accessToken, idToken), accountId);
  const selectedAccountId = accountId ?? identity.providerAccountId;
  return {
    source,
    credential: {
      accessToken,
      refreshToken,
      ...(idToken === undefined ? {} : { idToken }),
      expiresAt: expiryFromAccessToken(accessToken, now),
      ...(selectedAccountId === undefined ? {} : { accountId: selectedAccountId }),
    },
    identity,
  };
}

function parseDirectAuthFile(
  root: Record<string, unknown>,
  now: Date,
): CredentialImportCandidate[] {
  if (root["auth_mode"] !== "chatgpt") return [];
  const tokens = record(root["tokens"]);
  if (tokens === null) return [];
  const candidate = candidateFromTokenRecord("codex-auth-file", tokens, now);
  return candidate === null ? [] : [candidate];
}

function parseSub2ApiExport(root: Record<string, unknown>, now: Date): CredentialImportCandidate[] {
  const rawAccounts = Array.isArray(root["accounts"])
    ? root["accounts"]
    : Array.isArray(root["data"])
      ? root["data"]
      : [];
  const candidates: CredentialImportCandidate[] = [];
  for (const value of rawAccounts) {
    const account = record(value);
    if (account === null) continue;
    const nested = record(account["credentials"]) ?? record(account["tokens"]);
    const tokenRecord = nested ?? account;
    const accountId = firstString(account, ["account_id", "accountId", "chatgpt_account_id"]);
    const candidate = candidateFromTokenRecord("sub2api-oauth", tokenRecord, now, accountId);
    if (candidate !== null) candidates.push(candidate);
  }
  return candidates;
}

export function parseCredentialImportFile(
  raw: string,
  now = new Date(),
): CredentialImportCandidate[] {
  if (Buffer.byteLength(raw, "utf8") > MAX_IMPORT_FILE_BYTES) {
    throw new CredentialImportError("Credential file is too large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new CredentialImportError("Credential file is not valid JSON");
  }
  const root = record(parsed);
  if (root === null) throw new CredentialImportError("Credential file must contain a JSON object");
  const direct = parseDirectAuthFile(root, now);
  if (direct.length > 0) return direct;
  const sub2api = parseSub2ApiExport(root, now);
  if (sub2api.length > 0) return sub2api;
  throw new CredentialImportError(
    "No supported OAuth credentials found (expected Codex auth.json or a Sub2API OAuth export)",
  );
}
