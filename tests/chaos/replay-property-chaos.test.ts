import {
  accountId,
  classifyHttpFailure,
  classifyTransportFailure,
  classifyWebSocketTransportFailure,
  evaluateHttpFailover,
  evaluateReplaySafety,
  evaluateWebSocketFallback,
  observeReplay,
  type ReplayBarrier,
  type ReplayObservation,
  type ReplaySafetyState,
  type RequestLifecycle,
} from "../../packages/core/src/index.js";
import { runHttpStreamFailover } from "../../packages/router/src/index.js";
import { describe, expect, it } from "vitest";

const CASES = 4_096;
const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000711");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000712");
const LIFECYCLES: readonly RequestLifecycle[] = [
  "accepted",
  "selecting",
  "upstream-pending",
  "streaming-visible",
  "completed",
  "cancelled",
  "interrupted",
  "failed",
];
const OBSERVATIONS: readonly ReplayObservation[] = [
  "visible-output",
  "tool-observed",
  "side-effect-observed",
  "ambiguous",
];

class Random {
  private state = 0x27d4eb2d;

  public next(): number {
    let value = this.state;
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    this.state = value >>> 0;
    return this.state;
  }

  public bool(): boolean {
    return (this.next() & 1) === 1;
  }

  public pick<T>(values: readonly T[]): T {
    const value = values[this.next() % values.length];
    if (value === undefined) throw new RangeError("Chaos corpus cannot select an empty array");
    return value;
  }
}

function replayState(random: Random): ReplaySafetyState {
  let state: ReplaySafetyState = {
    lifecycle: random.pick(LIFECYCLES),
    barriers: [],
    ambiguous: false,
  };
  const observations = random.next() % 8;
  for (let index = 0; index < observations; index += 1) {
    const previousBarriers = state.barriers;
    const previousAmbiguous = state.ambiguous;
    state = observeReplay(state, random.pick(OBSERVATIONS));
    for (const barrier of previousBarriers) expect(state.barriers).toContain(barrier);
    if (previousAmbiguous) expect(state.ambiguous).toBe(true);
  }
  return state;
}

describe("chaos: replay and failure policy", () => {
  it("never re-enables replay after visible, tool, side-effect, terminal, or ambiguous state", () => {
    const random = new Random();
    for (let index = 0; index < CASES; index += 1) {
      const state = replayState(random);
      const decision = evaluateReplaySafety(state);
      const expectedEligible =
        !state.ambiguous &&
        state.barriers.length === 0 &&
        ["accepted", "selecting", "upstream-pending"].includes(state.lifecycle);
      expect(decision.eligible).toBe(expectedEligible);

      const blocked = observeReplay(state, random.pick(OBSERVATIONS));
      const blockedAgain = observeReplay(blocked, random.pick(OBSERVATIONS));
      expect(evaluateReplaySafety(blockedAgain).eligible).toBe(false);
    }
  });

  it("keeps HTTP and WebSocket retries bounded across random failure/event sequences", () => {
    const random = new Random();
    const httpFailures = [
      classifyTransportFailure("connection"),
      classifyTransportFailure("timeout"),
      classifyTransportFailure("cancelled"),
      classifyHttpFailure(401),
      classifyHttpFailure(429, 2_000),
      classifyHttpFailure(503),
    ].filter((failure) => failure !== null);
    const websocketFailures = [
      classifyWebSocketTransportFailure("connect"),
      classifyWebSocketTransportFailure("prepare-timeout"),
      classifyWebSocketTransportFailure("cancelled"),
    ];

    for (let index = 0; index < CASES; index += 1) {
      const state = replayState(random);
      const attemptsUsed = random.next() % 5;
      const maxAttempts = 1 + (random.next() % 4);
      const hasAlternateAccount = random.bool();
      const http = evaluateHttpFailover({
        failure: random.pick(httpFailures),
        lifecycle: state.lifecycle,
        replayBarriers: state.barriers,
        ambiguousState: state.ambiguous,
        attemptsUsed,
        maxAttempts,
        hasAlternateAccount,
      });
      if (http.action === "retry-next-account") {
        expect(evaluateReplaySafety(state).eligible).toBe(true);
        expect(attemptsUsed).toBeLessThan(maxAttempts);
        expect(hasAlternateAccount).toBe(true);
      }

      const continuityAccountRequired = random.bool();
      const canRetrySameAccount = random.bool();
      const websocket = evaluateWebSocketFallback({
        failure: random.pick(websocketFailures),
        lifecycle: state.lifecycle,
        replayBarriers: state.barriers,
        ambiguousState: state.ambiguous,
        attemptsUsed,
        maxAttempts,
        continuityAccountRequired,
        canRetrySameAccount,
        hasAlternateAccount,
      });
      if (websocket.action !== "stop") {
        expect(evaluateReplaySafety(state).eligible).toBe(true);
        expect(attemptsUsed).toBeLessThan(maxAttempts);
        if (continuityAccountRequired) {
          expect(websocket.action).toBe("retry-same-account");
          expect(canRetrySameAccount).toBe(true);
        }
      }
    }
  });

  it("never crosses a stream barrier or the two-attempt product cap", async () => {
    const random = new Random();
    for (let index = 0; index < 256; index += 1) {
      const barrier = random.pick<ReplayBarrier>([
        "visible-output",
        "tool-observed",
        "side-effect-observed",
      ]);
      let calls = 0;
      const result = await runHttpStreamFailover({
        primaryAccountId: ACCOUNT_A,
        candidateAccountIds: [ACCOUNT_B],
        maxAttempts: 99,
        signal: new AbortController().signal,
        attempt: () => {
          calls += 1;
          return Promise.resolve({
            kind: "failure",
            failure: classifyTransportFailure("connection"),
            lifecycle: "upstream-pending",
            replayBarriers: [barrier],
          });
        },
      });
      expect(result).toMatchObject({ kind: "failed", decision: { reason: "replay-blocked" } });
      expect(calls).toBe(1);
      expect(result.attempts.length).toBeLessThanOrEqual(2);
    }
  });
});
