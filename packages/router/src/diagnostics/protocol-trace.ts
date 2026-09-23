export type RouterTraceTransport = "http" | "websocket-http" | "native-prewarm";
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
  /** Names and value kinds only; never upstream values or messages. */
  readonly upstreamFailureShape?: string;
  readonly failureCode?: string;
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
