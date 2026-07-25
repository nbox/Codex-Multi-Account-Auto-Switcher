import type { AccountId } from "../domain/ids.js";

const MAX_SKIPS = 1_024;
const MAX_HINTS = 1_024;

export interface PoolSkip {
  readonly accountId: AccountId;
  readonly reason: string;
}

export interface PoolResetHint {
  readonly accountId: AccountId;
  readonly reason: "cooldown" | "quota-reset" | "refresh";
  readonly resetAt: string;
}

export interface PoolExhaustedResult {
  readonly kind: "pool-exhausted";
  readonly code: "no-eligible-account";
  readonly skipped: readonly PoolSkip[];
  readonly nextResetAt: string | null;
  readonly nextResetInMs: number | null;
}

export class PoolExhaustedError extends Error {
  readonly code = "NO_ELIGIBLE_ACCOUNT" as const;
  readonly result: PoolExhaustedResult;

  public constructor(result: PoolExhaustedResult) {
    super("No eligible account is available; review account status or wait for the next reset");
    this.name = "PoolExhaustedError";
    this.result = result;
  }
}

function validTimestamp(value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    throw new TypeError("Pool reset hint timestamp must be canonical");
  }
  return parsed;
}

/** Builds a bounded, secret-free error payload with the earliest actionable reset hint. */
export function createPoolExhaustedResult(input: {
  readonly skipped: readonly PoolSkip[];
  readonly resetHints?: readonly PoolResetHint[];
  readonly now: Date;
}): PoolExhaustedResult {
  if (input.skipped.length > MAX_SKIPS) throw new RangeError("Pool skip list is unbounded");
  if ((input.resetHints?.length ?? 0) > MAX_HINTS)
    throw new RangeError("Pool reset hints are unbounded");
  const nowMs = input.now.getTime();
  if (!Number.isFinite(nowMs)) throw new RangeError("Pool exhaustion time is invalid");
  const skipped: PoolSkip[] = [];
  const seen = new Set<AccountId>();
  for (const item of input.skipped) {
    if (seen.has(item.accountId)) throw new TypeError("Pool skip account IDs must be unique");
    if (
      item.reason.length === 0 ||
      item.reason.length > 96 ||
      /[\u0000-\u001f\u007f]/u.test(item.reason)
    ) {
      throw new TypeError("Pool skip reason is invalid");
    }
    seen.add(item.accountId);
    skipped.push({ accountId: item.accountId, reason: item.reason });
  }
  const futureHints = (input.resetHints ?? [])
    .map((hint) => ({ ...hint, timeMs: validTimestamp(hint.resetAt) }))
    .filter((hint) => hint.timeMs > nowMs)
    .sort((left, right) => left.timeMs - right.timeMs);
  const next = futureHints[0];
  return {
    kind: "pool-exhausted",
    code: "no-eligible-account",
    skipped,
    nextResetAt: next?.resetAt ?? null,
    nextResetInMs: next === undefined ? null : next.timeMs - nowMs,
  };
}
