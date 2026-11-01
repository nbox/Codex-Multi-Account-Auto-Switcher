export type RouterTraceTransport = "http" | "websocket-http" | "native-prewarm";
/** Canonical route IDs, not inferred from request content or response events. */
export type RouterTraceRoute =
  | "responses"
  | "guardian"
  | "guardian-classifier"
  | "responses-compact"
  | "images-generations"
  | "images-edits"
  | "memories-trace-summarize"
  | "alpha-search"
  | "unknown";
export type RouterTraceFailureCategory =
  | "stale-anchor"
  | "authentication"
  | "rate-limit"
  | "capacity"
  | "upstream-server"
  | "invalid-request"
  | "transport"
  | "stream"
  | "deadline"
  | "cancelled"
  | "account-selection"
  | "unknown";
export type RouterTraceRequestKind =
  | "generation"
  | "ordinary-generation"
  | "compact-anchored-continuation"
  | "background-generation"
  | "anchored-background-continuation"
  | "remote-compaction"
  | "image-generation"
  | "image-edit"
  | "memory-summarize"
  | "standalone-search"
  | "prewarm"
  | "unknown";
export type RouterTracePhase =
  | "accepted"
  | "account-selection"
  | "upstream-connect"
  | "upstream-send"
  | "upstream-response"
  | "upstream-event"
  | "recovery-heartbeat"
  | "fallback"
  | "replay"
  | "terminal";

/**
 * Secret-free protocol telemetry. Producers must never attach request/response
 * bodies, headers, credentials, upstream response IDs, or account IDs.
 */
export interface RouterProtocolTraceEvent {
  readonly requestId: string;
  readonly transport: RouterTraceTransport;
  readonly route?: RouterTraceRoute;
  readonly requestKind: RouterTraceRequestKind;
  readonly phase: RouterTracePhase;
  readonly attempt?: number;
  /** Attempt ordinal within the selected account. */
  readonly accountAttempt?: number;
  readonly maxAttemptsPerAccount?: number;
  readonly maxAttempts?: number;
  /** Automatic account priority tier. It contains no account identity. */
  readonly routingPriority?: 1 | 2 | 3 | 4 | 5;
  readonly retryDelayMs?: number;
  readonly recoveryRemainingMs?: number;
  readonly retryReason?: string;
  readonly fallback?: boolean;
  readonly replay?: boolean;
  readonly eventType?: string;
  readonly sequenceNumber?: number;
  readonly upstreamStatus?: number;
  readonly upstreamErrorCode?: string;
  /** Recognized parameter name only; never the parameter's value. */
  readonly upstreamErrorParam?: string;
  /** Names and value kinds only; never upstream values or messages. */
  readonly upstreamFailureShape?: string;
  readonly failureCode?: string;
  readonly failureCategory?: RouterTraceFailureCategory;
  readonly accountChanged?: boolean;
  readonly turnStateDropped?: boolean;
}

export type RouterProtocolTraceSink = (event: RouterProtocolTraceEvent) => void;

export function emitRouterProtocolTrace(
  sink: RouterProtocolTraceSink | undefined,
  event: RouterProtocolTraceEvent,
): void {
  try {
    sink?.(event);
  } catch {
    // Diagnostics must never affect request routing.
  }
}
