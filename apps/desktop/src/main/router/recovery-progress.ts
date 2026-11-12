import type { RouterProtocolTraceEvent } from "@codex-switcher/router";
import type { RouterRecoveryStatus } from "@codex-switcher/shared-ipc";

/** Ephemeral UI projection of existing trace events. It never schedules or retries work. */
export class RecoveryProgress {
  readonly #requests = new Map<string, RouterRecoveryStatus>();
  readonly #started = new Map<string, number>();

  public constructor(private readonly now: () => number = Date.now) {}

  public observe(event: RouterProtocolTraceEvent): void {
    const id = event.requestId;
    if (
      event.phase === "terminal" ||
      event.phase === "upstream-event" ||
      (event.phase === "upstream-response" &&
        event.upstreamStatus !== undefined &&
        event.upstreamStatus >= 200 &&
        event.upstreamStatus < 300 &&
        event.failureCategory === undefined &&
        (event.eventType === undefined || event.eventType.startsWith("previsible-release:")))
    ) {
      this.finish(id);
      return;
    }
    if (event.phase === "accepted") {
      // Bounded by active work in normal operation; also cap diagnostic-only producers.
      if (this.#started.size >= 1024) return;
      this.#started.set(id, this.now());
      return;
    }
    const previous = this.#requests.get(id);
    const recovering =
      event.phase === "replay" ||
      event.phase === "fallback" ||
      event.phase === "recovery-heartbeat";
    if (!recovering && (previous === undefined || event.phase !== "upstream-send")) return;
    const startedAt = this.#started.get(id);
    if (startedAt === undefined) return;
    const reason = event.failureCode ?? "";
    const category = event.failureCategory;
    this.#requests.set(id, {
      requestId: id,
      startedAt,
      attempt: Math.max(1, event.attempt ?? previous?.attempt ?? 1),
      phase: recovering ? "waiting" : "request",
      reason:
        category === "capacity" || reason.includes("capacity")
          ? "capacity"
          : category === "rate-limit" || reason === "rate-limit"
            ? "rate-limit"
            : category === "upstream-server" || reason === "server"
              ? "server"
              : category === "transport" || reason.includes("transport")
                ? "transport"
                : reason.includes("unavailable")
                  ? "unavailable"
                  : (previous?.reason ?? "unknown"),
      nextRetryAt:
        recovering && event.retryDelayMs !== undefined ? this.now() + event.retryDelayMs : null,
      deadlineAt:
        event.recoveryRemainingMs === undefined
          ? (previous?.deadlineAt ?? null)
          : this.now() + event.recoveryRemainingMs,
    });
  }

  public receivedHeaders(id: string, attempt: number | undefined): void {
    const current = this.#requests.get(id);
    if (current?.phase !== "request" || current.attempt !== attempt) return;
    this.#requests.set(id, { ...current, phase: "response" });
  }

  public finish(id: string): void {
    this.#requests.delete(id);
    this.#started.delete(id);
  }

  public snapshot(): RouterRecoveryStatus[] {
    return [...this.#requests.values()].slice(0, 16).map((entry) => ({ ...entry }));
  }

  public clear(): void {
    this.#requests.clear();
    this.#started.clear();
  }
}
