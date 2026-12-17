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
export type RouterTraceUpstreamDetailKind =
  | "unsupported-parameter"
  | "missing-required-parameter"
  | "context-too-large"
  | "invalid-encrypted-content"
  | "unknown";
export type RouterTraceUpstreamDetailField =
  | "previous_response_id"
  | "model"
  | "input"
  | "tools"
  | "instructions"
  | "max_output_tokens"
  | "response_format"
  | "background"
  | "store"
  | "stream"
  | "include"
  | "prompt_cache_key"
  | "parallel_tool_calls"
  | "reasoning"
  | "text"
  | "temperature"
  | "top_p"
  | "truncation"
  | "service_tier"
  | "generate";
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
  | "ingress"
  | "accepted"
  | "account-selection"
  | "upstream-connect"
  | "upstream-send"
  | "upstream-headers"
  | "upstream-response"
  | "upstream-event"
  | "recovery-heartbeat"
  | "fallback"
  | "replay"
  | "terminal"
  | "downstream";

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
  /** Request-local ordinal; not derived from the account ID. */
  readonly accountSlot?: number;
  readonly sendOrdinal?: number;
  readonly maxAttemptsPerAccount?: number;
  readonly maxAttempts?: number;
  /** Automatic account priority tier. It contains no account identity. */
  readonly routingPriority?: 1 | 2 | 3 | 4 | 5;
  readonly retryDelayMs?: number;
  /** Provider Retry-After hint retained for diagnostics; never a secret. */
  readonly providerRetryAfterMs?: number;
  readonly attemptDurationMs?: number;
  readonly recoveryRemainingMs?: number;
  readonly retryReason?: string;
  readonly fallback?: boolean;
  readonly replay?: boolean;
  readonly eventType?: string;
  readonly sequenceNumber?: number;
  readonly upstreamStatus?: number;
  readonly downstreamStatus?: number;
  readonly upstreamErrorCode?: string;
  /** Recognized parameter name only; never the parameter's value. */
  readonly upstreamErrorParam?: string;
  /** Local WebSocket rejection, before the upstream account pipeline. */
  readonly localRequestRejection?: {
    readonly stage: "parse-message" | "prepare-body" | "materialize-body" | "prepare-request";
    readonly reason: string;
    /** Safe top-level WebSocket message type, when it can be parsed. */
    readonly messageType?: string;
    readonly ingressBytes: number;
    readonly storage: "memory" | "file";
  };
  /** Names and value kinds only; never upstream values or messages. */
  readonly upstreamFailureShape?: string;
  /** Exact-template diagnostic only; never used to classify failures or authorize retries. */
  readonly upstreamDetailKind?: RouterTraceUpstreamDetailKind;
  /** Allowlisted parameter from an exact detail template; never an arbitrary provider value. */
  readonly upstreamDetailField?: RouterTraceUpstreamDetailField;
  readonly failureCode?: string;
  readonly failureCategory?: RouterTraceFailureCategory;
  readonly accountChanged?: boolean;
  readonly turnStateDropped?: boolean;
  /** Conversion witnesses only; never metadata values or session identities. */
  readonly clientMetadataPresent?: boolean;
  readonly turnMetadataProjection?: "none" | "frame" | "handshake" | "rejected-frame";
  readonly turnMetadataSize?: "absent" | "le-8k" | "gt-8k";
  readonly clientRequestKind?: "absent" | "turn" | "prewarm" | "compaction" | "memory" | "other";
  readonly effectiveRequestKind?: "absent" | "turn" | "prewarm" | "compaction" | "memory" | "other";
  /** Whether opaque turn metadata changed on this local WebSocket connection. */
  readonly turnMetadataContinuity?: "unavailable" | "first" | "same" | "changed";
  /** Presence only; the response-chain identifier is never logged. */
  readonly previousResponseIdPresent?: boolean;
  readonly inputPresent?: boolean;
  readonly sessionKeySource?: "header" | "prompt-cache-key" | "none";
  readonly sessionKeyMatchesPromptCacheKey?: boolean;
  readonly responsesLite?: boolean;
  readonly streamBeforeInput?: boolean;
  /** Secret-free stream-finalization witness for a downstream/HTTP boundary. */
  readonly streamEnd?: "eof" | "error" | "cancelled";
  readonly streamBytes?: number;
  readonly streamEvents?: number;
  readonly terminalObserved?: boolean;
}

/** Development-only forensic evidence; never expose this through renderer status. */
export interface UpstreamSseFailureDiagnostic {
  readonly requestId: string;
  readonly attempt: number;
  readonly upstreamStatus: number;
  /** Complete failing SSE event data, including unknown fields. */
  readonly eventData: string;
}

/**
 * Development-only forensic capture for a local WebSocket message rejected
 * before it reaches an account or the upstream provider. This type is kept
 * separate from RouterProtocolTraceEvent so raw payloads cannot accidentally
 * enter the normal operational trace or a shareable diagnostic bundle.
 */
export interface LocalWebSocketMessageDiagnostic {
  readonly requestId: string;
  readonly transport: "websocket-http";
  readonly route: RouterTraceRoute;
  readonly stage: "parse-message" | "prepare-body" | "materialize-body" | "prepare-request";
  readonly reason: string;
  readonly messageType?: string;
  readonly ingressBytes: number;
  readonly storage: "memory" | "file";
  readonly complete: boolean;
  /** Full raw local protocol frame. Never include request headers here. */
  readonly rawBodyText?: string;
  readonly rawBodyBase64?: string;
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
