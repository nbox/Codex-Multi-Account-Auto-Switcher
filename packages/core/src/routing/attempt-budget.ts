import type { AccountId } from "../domain/ids.js";

export const MAX_TOTAL_OUTBOUND_REQUEST_ATTEMPTS = 6;
export const MAX_STREAM_FAILOVERS = 1;
export const MAX_STREAM_FAILOVER_CANDIDATES = 2;

function boundedCount(value: number, minimum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.floor(value));
}

export function capStreamFailoverMax(value: number): number {
  return Math.min(MAX_STREAM_FAILOVERS, boundedCount(value, 0));
}

/** Bounds every outbound attempt for one logical request. */
export function computeOutboundRequestAttemptBudget(input: {
  readonly accountCount: number;
  readonly maxSameAccountRetries: number;
  readonly emptyResponseMaxRetries: number;
  readonly streamFailoverMax: number;
}): number {
  const accountCount = boundedCount(input.accountCount, 1);
  const sameAccount = boundedCount(input.maxSameAccountRetries, 0);
  const emptyResponse = boundedCount(input.emptyResponseMaxRetries, 0);
  const streamFailover = capStreamFailoverMax(input.streamFailoverMax);
  return Math.max(
    1,
    Math.min(
      accountCount + sameAccount + emptyResponse + streamFailover,
      MAX_TOTAL_OUTBOUND_REQUEST_ATTEMPTS,
    ),
  );
}

/** Keeps a primary account first and at most one distinct stable-ID alternate. */
export function buildStreamFailoverCandidateOrder(
  primaryAccountId: AccountId,
  accountIds: readonly AccountId[],
): readonly AccountId[] {
  const order: AccountId[] = [primaryAccountId];
  for (const accountId of accountIds) {
    if (order.includes(accountId)) continue;
    order.push(accountId);
    if (order.length >= MAX_STREAM_FAILOVER_CANDIDATES) break;
  }
  return order;
}
