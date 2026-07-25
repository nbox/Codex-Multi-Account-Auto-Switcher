import type { AccountId } from "@codex-switcher/core";

const DEFAULT_TTL_MS = 20 * 60 * 1_000;
const DEFAULT_MAX_ENTRIES = 512;
const MAX_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_SESSION_KEY_LENGTH = 256;
const MAX_RESPONSE_ID_LENGTH = 512;
const MAX_ENTRIES = 4_096;

export interface SessionAffinityOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

export interface SessionAffinityReadOptions {
  readonly now?: number;
  readonly isAccountEligible?: (accountId: AccountId) => boolean;
}

export interface SessionAffinityWriteOptions {
  readonly now?: number;
  readonly writeVersion?: number;
}

export interface SessionResponseAnchor {
  readonly accountId: AccountId;
  readonly responseId: string;
}

interface SessionAffinityEntry {
  readonly accountId: AccountId;
  readonly expiresAt: number;
  readonly lastResponseId?: string;
  readonly updatedAt: number;
  readonly writeVersion: number;
}

function boundedInteger(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${label} must be an integer from ${minimum} through ${maximum}`);
  }
  return value;
}

function validNow(value: number): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError("Affinity clock value is invalid");
  return value;
}

function normalizeSessionKey(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SESSION_KEY_LENGTH) return null;
  return trimmed;
}

function normalizeResponseId(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_RESPONSE_ID_LENGTH) return null;
  return trimmed;
}

/**
 * Single-process session affinity. Entries are created only by an explicit
 * `remember` call, which callers must perform after upstream acceptance.
 * Account health and routing policy remain outside this storage primitive.
 */
export class SessionAffinityStore {
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #now: () => number;
  readonly #entries = new Map<string, SessionAffinityEntry>();
  #writeVersionCounter = 0;

  public constructor(options: SessionAffinityOptions = {}) {
    this.#ttlMs = boundedInteger(
      options.ttlMs ?? DEFAULT_TTL_MS,
      1_000,
      MAX_TTL_MS,
      "Affinity TTL",
    );
    this.#maxEntries = boundedInteger(
      options.maxEntries ?? DEFAULT_MAX_ENTRIES,
      1,
      MAX_ENTRIES,
      "Affinity capacity",
    );
    this.#now = options.now ?? Date.now;
    validNow(this.#now());
  }

  public get size(): number {
    return this.#entries.size;
  }

  public getPreferredAccountId(
    sessionKey: string | null | undefined,
    options: SessionAffinityReadOptions = {},
  ): AccountId | null {
    const key = normalizeSessionKey(sessionKey);
    if (key === null) return null;
    const now = validNow(options.now ?? this.#now());
    const entry = this.#entries.get(key);
    if (entry === undefined) return null;
    if (entry.expiresAt <= now) {
      this.#entries.delete(key);
      return null;
    }
    if (options.isAccountEligible !== undefined && !options.isAccountEligible(entry.accountId)) {
      this.#entries.delete(key);
      return null;
    }
    return entry.accountId;
  }

  public remember(
    sessionKey: string | null | undefined,
    accountId: AccountId,
    options: SessionAffinityWriteOptions = {},
  ): boolean {
    return this.rememberWithVersion(sessionKey, accountId, options);
  }

  public rememberWithVersion(
    sessionKey: string | null | undefined,
    accountId: AccountId,
    options: SessionAffinityWriteOptions = {},
  ): boolean {
    const key = normalizeSessionKey(sessionKey);
    if (key === null) return false;
    const now = validNow(options.now ?? this.#now());
    const writeVersion = this.#normalizeWriteVersion(options.writeVersion);
    const existing = this.#entries.get(key);
    if (
      existing !== undefined &&
      existing.expiresAt > now &&
      existing.writeVersion > writeVersion
    ) {
      return false;
    }
    this.#setEntry(key, {
      accountId,
      expiresAt: now + this.#ttlMs,
      ...(existing?.lastResponseId === undefined || existing.accountId !== accountId
        ? {}
        : { lastResponseId: existing.lastResponseId }),
      updatedAt: now,
      writeVersion,
    });
    return true;
  }

  public getLastResponseId(
    sessionKey: string | null | undefined,
    now = this.#now(),
  ): string | null {
    const key = normalizeSessionKey(sessionKey);
    if (key === null) return null;
    const entry = this.#entries.get(key);
    if (entry === undefined) return null;
    const current = validNow(now);
    if (entry.expiresAt <= current) {
      this.#entries.delete(key);
      return null;
    }
    return entry.lastResponseId ?? null;
  }

  public getResponseAnchor(
    sessionKey: string | null | undefined,
    now = this.#now(),
  ): SessionResponseAnchor | null {
    const key = normalizeSessionKey(sessionKey);
    if (key === null) return null;
    const entry = this.#entries.get(key);
    if (entry === undefined) return null;
    const current = validNow(now);
    if (entry.expiresAt <= current) {
      this.#entries.delete(key);
      return null;
    }
    if (entry.lastResponseId === undefined) return null;
    return { accountId: entry.accountId, responseId: entry.lastResponseId };
  }

  public updateLastResponseId(
    sessionKey: string | null | undefined,
    accountId: AccountId,
    responseId: string | null | undefined,
    options: SessionAffinityWriteOptions = {},
  ): boolean {
    const key = normalizeSessionKey(sessionKey);
    const normalizedResponseId = normalizeResponseId(responseId);
    if (key === null || normalizedResponseId === null) return false;
    const now = validNow(options.now ?? this.#now());
    const entry = this.#entries.get(key);
    if (entry === undefined) return false;
    if (entry.expiresAt <= now) {
      this.#entries.delete(key);
      return false;
    }
    if (entry.accountId !== accountId) return false;
    const writeVersion = this.#normalizeWriteVersion(options.writeVersion);
    if (entry.writeVersion > writeVersion) return false;
    this.#setEntry(key, {
      ...entry,
      expiresAt: now + this.#ttlMs,
      lastResponseId: normalizedResponseId,
      updatedAt: now,
      writeVersion,
    });
    return true;
  }

  public forgetSession(sessionKey: string | null | undefined): boolean {
    const key = normalizeSessionKey(sessionKey);
    return key !== null && this.#entries.delete(key);
  }

  public forgetAccount(accountId: AccountId): number {
    let removed = 0;
    for (const [key, entry] of this.#entries) {
      if (entry.accountId === accountId) {
        this.#entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public prune(now = this.#now()): number {
    const current = validNow(now);
    let removed = 0;
    for (const [key, entry] of this.#entries) {
      if (entry.expiresAt <= current) {
        this.#entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public clear(): void {
    this.#entries.clear();
  }

  #setEntry(key: string, entry: SessionAffinityEntry): void {
    if (this.#entries.size >= this.#maxEntries && !this.#entries.has(key)) {
      let oldestKey: string | undefined;
      let oldestTimestamp = Number.POSITIVE_INFINITY;
      for (const [candidateKey, candidate] of this.#entries) {
        if (candidate.updatedAt < oldestTimestamp) {
          oldestKey = candidateKey;
          oldestTimestamp = candidate.updatedAt;
        }
      }
      if (oldestKey !== undefined) this.#entries.delete(oldestKey);
    }
    this.#entries.set(key, entry);
  }

  #normalizeWriteVersion(value: number | undefined): number {
    if (value !== undefined) {
      const normalized = boundedInteger(
        value,
        0,
        Number.MAX_SAFE_INTEGER,
        "Affinity write version",
      );
      this.#writeVersionCounter = Math.max(this.#writeVersionCounter, normalized);
      return normalized;
    }
    if (this.#writeVersionCounter >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError("Affinity write version exhausted");
    }
    this.#writeVersionCounter += 1;
    return this.#writeVersionCounter;
  }
}
