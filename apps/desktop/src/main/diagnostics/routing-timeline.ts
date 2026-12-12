import type { RouterProtocolTraceEvent } from "@codex-switcher/router";

import { safeRouterProtocolTraceDetails } from "./development-trace.js";

export const ROUTING_TIMELINE_CODE = "ROUTER_REQUEST_TRACE";
export const ROUTING_TIMELINE_LIMIT = 120;

const phases = new Set<RouterProtocolTraceEvent["phase"]>([
  "ingress",
  "accepted",
  "account-selection",
  "upstream-send",
  "upstream-headers",
  "upstream-response",
  "upstream-event",
  "fallback",
  "replay",
  "terminal",
  "downstream",
]);

const milestones = new Set([
  "http-finished",
  "http-closed",
  "previsible-release:visible-or-unknown-event",
  "previsible-release:invalid-event",
  "previsible-release:event-size-limit",
  "previsible-release:prefix-size-limit",
  "credential-refresh-retry",
  "failure:sse-error",
  "failure:sse-error-no-code",
]);

/** Use only safe, bounded milestones. Never forward a full event or log every SSE frame. */
export function routingTimelineDetails(
  event: RouterProtocolTraceEvent,
): Record<string, unknown> | null {
  if (
    event.route !== "responses" ||
    !phases.has(event.phase) ||
    (event.phase === "upstream-event" && event.eventType !== "failure:sse-error") ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(event.requestId)
  )
    return null;

  return {
    requestId: event.requestId,
    requestKind: event.requestKind,
    transport: event.transport,
    ...safeRouterProtocolTraceDetails(event),
    ...(event.accountSlot === undefined ? {} : { accountSlot: event.accountSlot }),
    ...(event.sendOrdinal === undefined ? {} : { sendOrdinal: event.sendOrdinal }),
    ...(event.downstreamStatus === undefined ? {} : { downstreamStatus: event.downstreamStatus }),
    ...(event.eventType !== undefined && milestones.has(event.eventType)
      ? { milestone: event.eventType }
      : {}),
  };
}
