import { randomUUID } from "node:crypto";

import { CODEX_SWITCHER_ONE_RUN_HEADER, accountId, type AccountId } from "@codex-switcher/core";

import { tomlStringLiteral } from "../config/toml-binding.js";

const DEFAULT_PENDING_TTL_MS = 5 * 60_000;
const DEFAULT_RUN_TTL_MS = 24 * 60 * 60_000;
const DEFAULT_CAPACITY = 64;
const MAX_DEEP_LINK_LENGTH = 2_048;

export { CODEX_SWITCHER_ONE_RUN_HEADER };

interface PendingPin {
  readonly launchId: string;
  readonly accountId: AccountId;
  readonly expiresAt: number;
}

interface ActivePin {
  readonly runToken: string;
  readonly accountId: AccountId;
  readonly expiresAt: number;
}

export interface OneRunAccountPinGrant {
  readonly launchId: string;
  readonly accountId: AccountId;
  readonly deepLink: string;
  readonly expiresAt: number;
}

export interface OneRunAccountPinLease {
  readonly runToken: string;
  readonly accountId: AccountId;
  readonly expiresAt: number;
  release(): void;
}

export interface ParsedOneRunAccountPinDeepLink {
  readonly launchId: string;
  readonly accountId: AccountId;
}

export interface OneRunAccountPinRegistryOptions {
  readonly pendingTtlMs?: number;
  readonly runTtlMs?: number;
  readonly capacity?: number;
  readonly now?: () => number;
  readonly randomId?: () => string;
}

export type OneRunAccountPinErrorCode =
  | "capacity-exceeded"
  | "expired"
  | "invalid-account-id"
  | "invalid-deep-link"
  | "invalid-options"
  | "unknown-or-consumed";

export class OneRunAccountPinError extends Error {
  public constructor(
    public readonly code: OneRunAccountPinErrorCode,
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = "OneRunAccountPinError";
  }
}

function assertDuration(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new OneRunAccountPinError(
      "invalid-options",
      `${name} must be a safe integer from ${String(minimum)} through ${String(maximum)}`,
    );
  }
}

function parseAccountId(value: string): AccountId {
  try {
    return accountId(value);
  } catch (error) {
    throw new OneRunAccountPinError("invalid-account-id", "Account ID is not canonical", {
      cause: error,
    });
  }
}

function parseOpaqueId(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value)) {
    throw new OneRunAccountPinError("invalid-deep-link", "Launch identifier is not canonical");
  }
  return value;
}

function createDeepLink(launchId: string, selectedAccountId: AccountId): string {
  const url = new URL("codex-switcher://launch/codex");
  url.searchParams.set("account_id", selectedAccountId);
  url.searchParams.set("launch_id", launchId);
  return url.toString();
}

export function parseOneRunAccountPinDeepLink(raw: string): ParsedOneRunAccountPinDeepLink {
  if (raw.length === 0 || raw.length > MAX_DEEP_LINK_LENGTH) {
    throw new OneRunAccountPinError("invalid-deep-link", "Deep link length is invalid");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    throw new OneRunAccountPinError("invalid-deep-link", "Deep link is not a valid URL", {
      cause: error,
    });
  }
  const entries = [...url.searchParams.entries()];
  const accountValues = url.searchParams.getAll("account_id");
  const launchValues = url.searchParams.getAll("launch_id");
  if (
    url.protocol !== "codex-switcher:" ||
    url.hostname !== "launch" ||
    url.pathname !== "/codex" ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0 ||
    entries.length !== 2 ||
    accountValues.length !== 1 ||
    launchValues.length !== 1
  ) {
    throw new OneRunAccountPinError(
      "invalid-deep-link",
      "Deep link target or parameters are invalid",
    );
  }
  return {
    accountId: parseAccountId(accountValues[0] ?? ""),
    launchId: parseOpaqueId(launchValues[0] ?? ""),
  };
}

export function createOneRunAccountPinConfigArguments(runToken: string): readonly string[] {
  const canonicalToken = parseOpaqueId(runToken);
  return [
    "-c",
    `model_providers.codex-switcher.http_headers.${CODEX_SWITCHER_ONE_RUN_HEADER}=${tomlStringLiteral(canonicalToken)}`,
  ];
}

export class OneRunAccountPinRegistry {
  private readonly pendingTtlMs: number;
  private readonly runTtlMs: number;
  private readonly capacity: number;
  private readonly now: () => number;
  private readonly randomId: () => string;
  private readonly pending = new Map<string, PendingPin>();
  private readonly active = new Map<string, ActivePin>();

  public constructor(options: OneRunAccountPinRegistryOptions = {}) {
    this.pendingTtlMs = options.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
    this.runTtlMs = options.runTtlMs ?? DEFAULT_RUN_TTL_MS;
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
    this.now = options.now ?? Date.now;
    this.randomId = options.randomId ?? randomUUID;
    assertDuration("pendingTtlMs", this.pendingTtlMs, 1_000, 15 * 60_000);
    assertDuration("runTtlMs", this.runTtlMs, 1_000, 48 * 60 * 60_000);
    assertDuration("capacity", this.capacity, 1, 1_024);
  }

  public issue(value: string): OneRunAccountPinGrant {
    const selectedAccountId = parseAccountId(value);
    const now = this.now();
    this.prune(now);
    if (this.pending.size + this.active.size >= this.capacity) {
      throw new OneRunAccountPinError(
        "capacity-exceeded",
        "Too many one-run launches are pending or active",
      );
    }
    const launchId = this.uniqueId(this.pending);
    const pin: PendingPin = {
      launchId,
      accountId: selectedAccountId,
      expiresAt: now + this.pendingTtlMs,
    };
    this.pending.set(launchId, pin);
    return {
      ...pin,
      deepLink: createDeepLink(launchId, selectedAccountId),
    };
  }

  public claim(deepLink: string): OneRunAccountPinLease {
    const parsed = parseOneRunAccountPinDeepLink(deepLink);
    const now = this.now();
    const pin = this.pending.get(parsed.launchId);
    if (pin === undefined) {
      this.prune(now);
      throw new OneRunAccountPinError(
        "unknown-or-consumed",
        "One-run launch is unknown or has already been consumed",
      );
    }
    if (pin.expiresAt <= now) {
      this.pending.delete(parsed.launchId);
      throw new OneRunAccountPinError("expired", "One-run launch has expired");
    }
    if (pin.accountId !== parsed.accountId) {
      throw new OneRunAccountPinError("invalid-deep-link", "Deep link account does not match");
    }
    this.pending.delete(parsed.launchId);
    this.prune(now);
    const runToken = this.uniqueId(this.active);
    const active: ActivePin = {
      runToken,
      accountId: pin.accountId,
      expiresAt: now + this.runTtlMs,
    };
    this.active.set(runToken, active);
    let released = false;
    return {
      ...active,
      release: () => {
        if (released) return;
        released = true;
        if (this.active.get(runToken) === active) this.active.delete(runToken);
      },
    };
  }

  public resolve(runToken: string): AccountId | null {
    let canonical: string;
    try {
      canonical = parseOpaqueId(runToken);
    } catch {
      return null;
    }
    const now = this.now();
    const active = this.active.get(canonical);
    if (active === undefined) return null;
    if (active.expiresAt <= now) {
      this.active.delete(canonical);
      return null;
    }
    return active.accountId;
  }

  private uniqueId<T>(target: ReadonlyMap<string, T>): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = parseOpaqueId(this.randomId());
      if (!target.has(candidate) && !this.pending.has(candidate) && !this.active.has(candidate)) {
        return candidate;
      }
    }
    throw new OneRunAccountPinError(
      "capacity-exceeded",
      "Unable to allocate a unique one-run identifier",
    );
  }

  private prune(now: number): void {
    for (const [launchId, pin] of this.pending) {
      if (pin.expiresAt <= now) this.pending.delete(launchId);
    }
    for (const [runToken, pin] of this.active) {
      if (pin.expiresAt <= now) this.active.delete(runToken);
    }
  }
}
