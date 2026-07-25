import type { ReplayBarrier } from "../domain/routing.js";
import { InvalidStateTransitionError } from "../errors/domain-error.js";

export const requestLifecycleStates = [
  "accepted",
  "selecting",
  "upstream-pending",
  "streaming-visible",
  "completed",
  "cancelled",
  "interrupted",
  "failed",
] as const;

export type RequestLifecycle = (typeof requestLifecycleStates)[number];

const allowedTransitions = {
  accepted: ["selecting", "cancelled", "failed"],
  selecting: ["upstream-pending", "cancelled", "failed"],
  "upstream-pending": [
    "selecting",
    "streaming-visible",
    "completed",
    "cancelled",
    "interrupted",
    "failed",
  ],
  "streaming-visible": ["completed", "cancelled", "interrupted", "failed"],
  completed: [],
  cancelled: [],
  interrupted: [],
  failed: [],
} as const satisfies Record<RequestLifecycle, readonly RequestLifecycle[]>;

export function canTransitionRequestLifecycle(
  from: RequestLifecycle,
  to: RequestLifecycle,
): boolean {
  if (from === to) return true;
  return (allowedTransitions[from] as readonly RequestLifecycle[]).includes(to);
}

export function transitionRequestLifecycle(
  from: RequestLifecycle,
  to: RequestLifecycle,
): RequestLifecycle {
  if (!canTransitionRequestLifecycle(from, to)) {
    throw new InvalidStateTransitionError("request-lifecycle", from, to);
  }
  return to;
}

export function addReplayBarrier(
  current: readonly ReplayBarrier[],
  barrier: ReplayBarrier,
): readonly ReplayBarrier[] {
  return current.includes(barrier) ? current : [...current, barrier];
}

export function isAutomaticReplayEligible(
  lifecycle: RequestLifecycle,
  barriers: readonly ReplayBarrier[],
): boolean {
  return (
    barriers.length === 0 &&
    (lifecycle === "accepted" || lifecycle === "selecting" || lifecycle === "upstream-pending")
  );
}
