import type { RoutingEvent } from "@codex-switcher/core";
import type { RoutingEventSink } from "@codex-switcher/router";

const SUMMARY_CHANGING_EVENTS = new Set<RoutingEvent["kind"]>([
  "request-accepted",
  // The selector commits the accepted account before a response stream may
  // remain open for minutes. Notify the renderer at that commit boundary so
  // its active-account read model cannot lag behind a live failover.
  "active-account-changed",
  "request-completed",
  "request-cancelled",
  "request-interrupted",
  "request-failed",
]);

/**
 * Publishes a payload-free invalidation only after the corresponding routing
 * event has been persisted. Account identity and request details never cross
 * this notification boundary.
 */
export class UsageChangeRoutingEventSink implements RoutingEventSink {
  public constructor(
    private readonly delegate: RoutingEventSink,
    private readonly notify: () => void,
  ) {}

  public async append(event: RoutingEvent): Promise<void> {
    await this.delegate.append(event);
    if (!SUMMARY_CHANGING_EVENTS.has(event.kind)) return;
    try {
      this.notify();
    } catch {
      // UI invalidation must never replace a successfully persisted event.
    }
  }
}
