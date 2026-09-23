import { normalizeAccountEmail } from "@codex-switcher/core";

import { decodeJwtClaims, type JsonRecord } from "./jwt-claims.js";

const AUTH_CLAIM_PATH = "https://api.openai.com/auth";
const MAX_STRING_LENGTH = 1_024;
const MAX_EMAIL_LENGTH = 320;
const CANDIDATE_KEYS = ["organizations", "orgs", "accounts", "workspaces", "teams"] as const;

export type IdentitySource = "none" | "access-token" | "id-token" | "both";
export type IdentityConfidence = "unknown" | "low" | "medium" | "high";

export interface OAuthWorkspaceIdentity {
  readonly id: string;
  readonly isDefault?: boolean;
  readonly isPersonal?: boolean;
  readonly name?: string;
  readonly plan?: string;
  readonly role?: string;
  readonly source: "access-token" | "id-token";
}

export interface OAuthIdentity {
  readonly authProvider?: string;
  readonly claimsVerified: false;
  readonly confidence: IdentityConfidence;
  readonly displayName?: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly mfaRequired?: boolean;
  readonly normalizedEmail?: string;
  readonly plan?: string;
  readonly providerAccountId?: string;
  readonly providerSubject?: string;
  readonly source: IdentitySource;
  readonly subscriptionActiveUntil?: string;
  readonly subscriptionLastCheckedAt?: string;
  readonly subscriptionStartedAt?: string;
  readonly workspace?: OAuthWorkspaceIdentity;
  readonly workspaces: readonly OAuthWorkspaceIdentity[];
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown, maxLength = MAX_STRING_LENGTH): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : undefined;
}

function booleanValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return undefined;
}

function mfaRequiredValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (["yes", "true", "required"].includes(normalized)) return true;
  if (["no", "false", "optional", "not_required", "not-required"].includes(normalized)) {
    return false;
  }
  return undefined;
}

function timestampValue(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const parsed =
    typeof value === "number"
      ? value < 10_000_000_000
        ? value * 1_000
        : value
      : Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function emailValue(value: unknown): string | undefined {
  const email = stringValue(value, MAX_EMAIL_LENGTH);
  return email !== undefined && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) ? email : undefined;
}

function displayNameValue(value: unknown): string | undefined {
  const candidate = stringValue(value, 256)?.replace(/\s+/gu, " ").trim();
  if (
    candidate === undefined ||
    /[\u0000-\u001f\u007f]/u.test(candidate) ||
    emailValue(candidate) !== undefined
  ) {
    return undefined;
  }
  return candidate;
}

function nestedAuthClaim(claims: JsonRecord): JsonRecord | undefined {
  const auth = claims[AUTH_CLAIM_PATH];
  return isRecord(auth) ? auth : undefined;
}

function firstString(
  records: readonly (JsonRecord | undefined)[],
  keys: readonly string[],
): string | undefined {
  for (const record of records) {
    if (record === undefined) continue;
    for (const key of keys) {
      const value = stringValue(record[key]);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function firstDisplayName(records: readonly (JsonRecord | undefined)[]): string | undefined {
  for (const record of records) {
    if (record === undefined) continue;
    for (const key of ["name", "display_name", "chatgpt_user_name"] as const) {
      const candidate = displayNameValue(record[key]);
      if (candidate !== undefined) return candidate;
    }
    const givenName = displayNameValue(record["given_name"]);
    const familyName = displayNameValue(record["family_name"]);
    const combined = displayNameValue(
      [givenName, familyName].filter((value): value is string => value !== undefined).join(" "),
    );
    if (combined !== undefined) return combined;
  }
  return undefined;
}

function normalizeCandidateList(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return [];
  for (const key of [
    "data",
    "items",
    "accounts",
    "organizations",
    "workspaces",
    "teams",
  ] as const) {
    if (Array.isArray(value[key])) return value[key];
  }
  return [];
}

function workspaceFromRecord(
  record: JsonRecord,
  source: "access-token" | "id-token",
): OAuthWorkspaceIdentity | undefined {
  const id = firstString(
    [record],
    [
      "account_id",
      "accountId",
      "chatgpt_account_id",
      "organization_id",
      "org_id",
      "workspace_id",
      "team_id",
      "id",
    ],
  );
  if (id === undefined) return undefined;
  const name = firstString(
    [record],
    ["name", "display_name", "title", "organization_name", "workspace_name", "team_name", "slug"],
  );
  const plan = firstString([record], ["plan_type", "plan", "tier", "kind", "type"]);
  const role = firstString([record], ["role", "membership_role", "user_role"]);
  const defaultValue = booleanValue(
    record["is_default"] ??
      record["isDefault"] ??
      record["default"] ??
      record["primary"] ??
      record["is_active"] ??
      record["isActive"] ??
      record["current"],
  );
  const personalValue = booleanValue(
    record["is_personal"] ?? record["isPersonal"] ?? record["personal"],
  );
  return {
    ...(defaultValue === undefined ? {} : { isDefault: defaultValue }),
    ...(name === undefined ? {} : { name }),
    ...(personalValue === undefined ? {} : { isPersonal: personalValue }),
    ...(plan === undefined ? {} : { plan }),
    ...(role === undefined ? {} : { role }),
    id,
    source,
  };
}

function candidatesFromClaims(
  claims: JsonRecord,
  source: "access-token" | "id-token",
): OAuthWorkspaceIdentity[] {
  const records = [claims, nestedAuthClaim(claims)].filter(
    (value): value is JsonRecord => value !== undefined,
  );
  const candidates: OAuthWorkspaceIdentity[] = [];
  for (const record of records) {
    for (const key of CANDIDATE_KEYS) {
      for (const item of normalizeCandidateList(record[key])) {
        if (!isRecord(item)) continue;
        const candidate = workspaceFromRecord(item, source);
        if (candidate !== undefined) candidates.push(candidate);
      }
    }
  }
  return candidates;
}

function uniqueCandidates(candidates: readonly OAuthWorkspaceIdentity[]): OAuthWorkspaceIdentity[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.source}:${candidate.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function selectBestWorkspaceIdentity(
  candidates: readonly OAuthWorkspaceIdentity[],
  providerAccountId?: string,
): OAuthWorkspaceIdentity | undefined {
  if (providerAccountId !== undefined) {
    return candidates.find((candidate) => candidate.id === providerAccountId);
  }
  return (
    candidates.find((candidate) => candidate.isDefault === true && candidate.isPersonal !== true) ??
    candidates.find((candidate) => candidate.isDefault === true) ??
    candidates.find((candidate) => candidate.source === "id-token") ??
    candidates.find((candidate) => candidate.isPersonal !== true) ??
    candidates[0]
  );
}

function sourceForClaims(
  accessClaims: JsonRecord | null,
  idClaims: JsonRecord | null,
): IdentitySource {
  if (accessClaims !== null && idClaims !== null) return "both";
  if (idClaims !== null) return "id-token";
  if (accessClaims !== null) return "access-token";
  return "none";
}

export function extractOAuthIdentity(accessToken?: string, idToken?: string): OAuthIdentity {
  const accessClaims = decodeJwtClaims(accessToken);
  const idClaims = decodeJwtClaims(idToken);
  const idRecords = [
    idClaims ?? undefined,
    idClaims === null ? undefined : nestedAuthClaim(idClaims),
  ];
  const accessRecords = [
    accessClaims ?? undefined,
    accessClaims === null ? undefined : nestedAuthClaim(accessClaims),
  ];
  const records = [...idRecords, ...accessRecords];
  const accessAccountId = firstString(accessRecords, [
    "chatgpt_account_id",
    "account_id",
    "accountId",
  ]);
  const idAccountId = firstString(idRecords, ["chatgpt_account_id", "account_id", "accountId"]);
  // The access token is sent upstream. Never borrow plan or subscription
  // metadata from an ID token that names a different selected account.
  const providerAccountId = accessAccountId ?? idAccountId;
  const scopeRecords =
    accessAccountId === undefined
      ? records
      : [...accessRecords, ...(idAccountId === accessAccountId ? idRecords : [])];
  const directEmail = records
    .map((record) => (record === undefined ? undefined : emailValue(record["email"])))
    .find((value) => value !== undefined);
  const nestedEmail = firstString(records, ["chatgpt_user_email", "email", "preferred_username"]);
  const resolvedEmail = emailValue(directEmail ?? nestedEmail);
  const displayName =
    firstDisplayName([idClaims ?? undefined, accessClaims ?? undefined]) ??
    [
      idClaims === null ? undefined : nestedAuthClaim(idClaims),
      accessClaims === null ? undefined : nestedAuthClaim(accessClaims),
    ]
      .map((record) =>
        record === undefined ? undefined : displayNameValue(record["chatgpt_user_name"]),
      )
      .find((value) => value !== undefined);
  const plan = firstString(scopeRecords, ["chatgpt_plan_type", "plan_type"]);
  const authProvider = firstString(records, ["auth_provider", "chatgpt_auth_provider"]);
  const emailVerified = [idClaims, accessClaims]
    .filter((value): value is JsonRecord => value !== null)
    .map((record) => booleanValue(record["email_verified"]))
    .find((value) => value !== undefined);
  const mfaRequired = [idClaims, accessClaims]
    .filter((value): value is JsonRecord => value !== null)
    .map((record) => {
      const mfa = record["https://api.openai.com/mfa"];
      return isRecord(mfa) ? mfaRequiredValue(mfa["required"]) : undefined;
    })
    .find((value) => value !== undefined);
  const subscriptionStartedAt = scopeRecords
    .map((record) => timestampValue(record?.["chatgpt_subscription_active_start"]))
    .find((value) => value !== undefined);
  const subscriptionActiveUntil = scopeRecords
    .map((record) => timestampValue(record?.["chatgpt_subscription_active_until"]))
    .find((value) => value !== undefined);
  const subscriptionLastCheckedAt = scopeRecords
    .map((record) => timestampValue(record?.["chatgpt_subscription_last_checked"]))
    .find((value) => value !== undefined);
  const providerSubject = firstString(records, ["sub"]);
  const workspaces = uniqueCandidates([
    ...(accessClaims === null ? [] : candidatesFromClaims(accessClaims, "access-token")),
    ...(idClaims === null ? [] : candidatesFromClaims(idClaims, "id-token")),
  ]);
  // The direct account id is the context selected in the provider workspace
  // picker. The workspace list is only a catalog: when several contexts exist
  // and none is selected, a default flag is not sufficient enrollment evidence.
  const workspace =
    providerAccountId === undefined && new Set(workspaces.map((candidate) => candidate.id)).size > 1
      ? undefined
      : selectBestWorkspaceIdentity(workspaces, providerAccountId);
  const confidence: IdentityConfidence =
    providerSubject !== undefined && resolvedEmail !== undefined
      ? "high"
      : providerAccountId !== undefined && resolvedEmail !== undefined
        ? "medium"
        : providerSubject !== undefined ||
            providerAccountId !== undefined ||
            resolvedEmail !== undefined
          ? "low"
          : "unknown";
  return {
    ...(authProvider === undefined ? {} : { authProvider }),
    claimsVerified: false,
    confidence,
    ...(displayName === undefined ? {} : { displayName }),
    ...(resolvedEmail === undefined
      ? {}
      : { email: resolvedEmail, normalizedEmail: normalizeAccountEmail(resolvedEmail) }),
    ...(emailVerified === undefined ? {} : { emailVerified }),
    ...(mfaRequired === undefined ? {} : { mfaRequired }),
    ...(plan === undefined ? {} : { plan }),
    ...(providerAccountId === undefined ? {} : { providerAccountId }),
    ...(providerSubject === undefined ? {} : { providerSubject }),
    source: sourceForClaims(accessClaims, idClaims),
    ...(subscriptionActiveUntil === undefined ? {} : { subscriptionActiveUntil }),
    ...(subscriptionLastCheckedAt === undefined ? {} : { subscriptionLastCheckedAt }),
    ...(subscriptionStartedAt === undefined ? {} : { subscriptionStartedAt }),
    ...(workspace === undefined ? {} : { workspace }),
    workspaces,
  };
}
