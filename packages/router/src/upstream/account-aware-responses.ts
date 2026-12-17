import {
  classifyUpstreamFailure,
  classifyTransportFailure,
  evaluateHttpFailover,
  boundedRecoveryTimeout,
  boundedRetryInterval,
  boundedRetrySetting,
  DEFAULT_MAX_RETRY_ATTEMPTS,
  DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  MAX_RETRY_ATTEMPTS,
  MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  MAX_PROVIDER_RETRY_AFTER_MS,
  MAX_LONG_RECOVERY_RETRY_AFTER_MS,
  boundedPoolRetryInterval,
  requestId,
  type AccountId,
  type AccountRoutingPriority,
  type CircuitFailureReason,
  type HttpFailure,
  type ResponseTokenUsage,
  type RoutingEvent,
} from "@codex-switcher/core";

import type {
  ProxyRequestBody,
  ResponsesProxyRequest,
  ResponsesProxyResponse,
} from "../server/loopback-proxy-server.js";
import type { CodexStreamingRouteId } from "../protocol/codex-unary-route.js";
import { isSafeUpstreamResponseHeader } from "./response-headers.js";
import { isReplayableJsonBody } from "../body/replayable-json-body.js";
import {
  analyzeFreshReplayInput,
  InMemoryFreshReplayContinuityStore,
  type FreshReplayContinuityPort,
} from "../sessions/fresh-replay-continuity.js";
import type { ResponseAnchorSource } from "../sessions/response-anchor.js";
import { planStaleAnchorRecovery } from "../sessions/stale-anchor-recovery.js";
import {
  emitRouterProtocolTrace,
  type RouterProtocolTraceSink,
  type UpstreamSseFailureDiagnostic,
  type RouterTraceFailureCategory,
  type RouterTraceTransport,
  type RouterTraceUpstreamDetailField,
  type RouterTraceUpstreamDetailKind,
} from "../diagnostics/protocol-trace.js";
import {
  classifyRequestTraceKind,
  routingOperationKind,
} from "../diagnostics/request-classification.js";
import { requestCancellationReason } from "../transport/request-cancellation.js";

export interface SelectedAccount {
  readonly accountId: AccountId;
  readonly providerAccountId: string;
  /** Secret-free routing metadata used only for diagnostics. */
  readonly routingPriority?: AccountRoutingPriority;
}

export interface AccountSelectionAcceptance {
  readonly requestId: string;
  readonly accountId: AccountId;
  readonly sessionKey?: string;
  readonly oneRunAccountId?: AccountId;
  readonly responseStatus: number;
}

export interface AccountSelectionFailure {
  readonly requestId: string;
  readonly accountId: AccountId;
  readonly reason: CircuitFailureReason;
  readonly cooldownMs?: number;
}

export interface AccountSelectionQuotaFailure {
  readonly requestId: string;
  readonly accountId: AccountId;
  readonly model: string;
  readonly kind: "rate-limit" | "quota-exhausted";
  readonly providerCode?: string;
  readonly cooldownMs?: number;
}

export interface AccountSelectionUnavailable {
  readonly reasonCode: string;
  /** A temporary blocker may keep a safe, pre-visible request waiting. */
  readonly temporary: boolean;
  /** At least one otherwise eligible account can recover via a quota probe. */
  readonly quotaExhausted?: true;
}

export interface AccountSelectionPort {
  select(input: {
    readonly requestId: string;
    readonly model: string;
    readonly sessionKey?: string;
    readonly oneRunAccountId?: AccountId;
    readonly requiredAccountId?: AccountId;
    readonly excludeAccountIds?: readonly AccountId[];
    /** A newer verified account-wide observation may supersede old per-model quota data. */
    readonly quotaRecovery?: true;
    /** Image and other non-catalog operations may only use persisted rejection evidence. */
    readonly modelCompatibility?: "catalog" | "observed-rejections-only";
    readonly signal: AbortSignal;
  }): Promise<SelectedAccount | null>;
  /** Returns and clears a bounded, secret-free reason for a null selection. */
  takeUnavailableReason?(requestId: string): string | undefined;
  /** Typed availability for bounded pool recovery; never inferred from reason text. */
  takeUnavailableState?(requestId: string): AccountSelectionUnavailable | undefined;
  recordAccepted?(acceptance: AccountSelectionAcceptance): void | Promise<void>;
  recordFailure?(failure: AccountSelectionFailure): void;
  /** Reports a provider-confirmed quota/rate-limit outcome to local health state. */
  recordQuotaFailure?(failure: AccountSelectionQuotaFailure): void | Promise<void>;
  recordModelUnsupported?(input: {
    readonly accountId: AccountId;
    readonly model: string;
    readonly providerCode?: string;
  }): void | Promise<void>;
}

export interface ResponseAnchorOwnershipPort {
  resolveOwner(responseId: string): Promise<AccountId | null>;
  recordOwner(input: {
    readonly responseId: string;
    readonly accountId: AccountId;
    readonly sessionKey?: string;
  }): Promise<void>;
}

export interface AccountCredentialPort {
  get(
    accountId: AccountId,
    options?: {
      readonly forceRefresh?: boolean;
      readonly signal?: AbortSignal;
      readonly trigger?: "request" | "upstream-unauthorized" | "native-switch";
    },
  ): Promise<{
    readonly accessToken: string;
    readonly providerAccountId: string;
  } | null>;
}

export interface AccountUpstreamRequest {
  readonly requestId: string;
  readonly accountId: AccountId;
  readonly providerAccountId: string;
  readonly accessToken: string;
  readonly model: string;
  readonly body: ProxyRequestBody;
  readonly headers: Readonly<Record<string, string>>;
  readonly sessionKey?: string;
  readonly signal: AbortSignal;
  readonly route?: CodexStreamingRouteId;
  /** Secret-free routing attempt context for bounded upstream budgets and diagnostics. */
  readonly attempt?: number;
  readonly sendOrdinal?: number;
  readonly remainingRecoveryMs?: number;
}

export interface AccountUpstreamPort {
  send(request: AccountUpstreamRequest): Promise<ResponsesProxyResponse>;
}

export interface RoutingEventSink {
  append(event: RoutingEvent): void | Promise<void>;
}

export interface ResponseTokenUsageSink {
  record(usage: ResponseTokenUsage): void | Promise<void>;
}

export interface AccountResponseMetadata {
  readonly accountId: AccountId;
  readonly model: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly observedAt: string;
}

export interface AccountResponseMetadataSink {
  observe(metadata: AccountResponseMetadata): void | Promise<void>;
}

function safeResponseMetadataHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
  if (headers === undefined) return {};
  return Object.fromEntries(
    Object.entries(headers)
      .map(([name, value]) => [name.trim().toLowerCase(), value] as const)
      .filter(([name, value]) => isSafeUpstreamResponseHeader(name) && value.length <= 8_192),
  );
}

function appendEvent(
  sink: RoutingEventSink | undefined,
  now: () => Date,
  input: {
    readonly requestId: string;
    readonly kind: RoutingEvent["kind"];
    readonly accountId?: AccountId;
    readonly reasonCode?: string;
    readonly operationKind?: RoutingEvent["operationKind"];
  },
): void {
  if (sink === undefined) return;
  try {
    const result = sink.append({
      requestId: requestId(input.requestId),
      kind: input.kind,
      ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
      occurredAt: now().toISOString(),
      ...(input.reasonCode === undefined ? {} : { reasonCode: input.reasonCode }),
      ...(input.operationKind === undefined ? {} : { operationKind: input.operationKind }),
    });
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // Observability must never replace a valid proxy result.
  }
}

function recordSelectionFailure(
  selector: AccountSelectionPort,
  requestIdValue: string,
  accountIdValue: AccountId,
  model: string,
  providerCode: string | null,
  failure: HttpFailure,
  decision: {
    readonly cooldownMs: number | null;
    readonly markRateLimited: boolean;
    readonly recordCircuitFailure: boolean;
  },
): Promise<void> | undefined {
  if (!decision.markRateLimited && !decision.recordCircuitFailure) return;
  const reason: CircuitFailureReason = decision.markRateLimited
    ? "rate-limit"
    : failure.kind === "network"
      ? "network"
      : "upstream";
  try {
    selector.recordFailure?.({
      requestId: requestIdValue,
      accountId: accountIdValue,
      reason,
      ...(decision.cooldownMs !== null && decision.cooldownMs > 0
        ? { cooldownMs: decision.cooldownMs }
        : {}),
    });
  } catch {
    // Circuit feedback is an optimization and cannot replace the upstream outcome.
  }
  if (failure.kind === "rate-limit" || failure.kind === "quota-exhausted") {
    try {
      if (selector.recordQuotaFailure === undefined) return undefined;
      const result = selector.recordQuotaFailure({
        requestId: requestIdValue,
        accountId: accountIdValue,
        model,
        kind: failure.kind,
        ...(providerCode === null ? {} : { providerCode }),
        ...(decision.cooldownMs !== null && decision.cooldownMs > 0
          ? { cooldownMs: decision.cooldownMs }
          : {}),
      });
      return Promise.resolve(result).catch(() => undefined);
    } catch {
      // Persisted health feedback must never replace the upstream outcome.
    }
  }
  return undefined;
}

interface ObservedResponseEvent {
  readonly responseId: string | null;
  readonly terminal: "completed" | "failed" | null;
  readonly failureCode: string | null;
  readonly completedOutput: readonly unknown[] | null;
  readonly tokenUsage: Omit<
    ResponseTokenUsage,
    "requestId" | "accountId" | "model" | "capturedAt"
  > | null;
}

const MAX_OBSERVED_SSE_EVENT_BYTES = 4 * 1024 * 1024;
const MAX_OVERSIZED_EVENT_PREFIX_BYTES = 8 * 1024;

function nonnegativeTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function tokenUsageFromResponse(
  response: Record<string, unknown>,
): ObservedResponseEvent["tokenUsage"] {
  const usage = response["usage"];
  if (typeof usage !== "object" || usage === null || Array.isArray(usage)) return null;
  const record = usage as Record<string, unknown>;
  const inputTokens = nonnegativeTokenCount(record["input_tokens"]);
  const outputTokens = nonnegativeTokenCount(record["output_tokens"]);
  const totalTokens = nonnegativeTokenCount(record["total_tokens"]);
  if (
    inputTokens === null ||
    outputTokens === null ||
    totalTokens === null ||
    totalTokens < inputTokens + outputTokens
  ) {
    return null;
  }
  const inputDetails = record["input_tokens_details"];
  const outputDetails = record["output_tokens_details"];
  const cachedInputTokens =
    typeof inputDetails === "object" && inputDetails !== null && !Array.isArray(inputDetails)
      ? (nonnegativeTokenCount((inputDetails as Record<string, unknown>)["cached_tokens"]) ?? 0)
      : 0;
  const reasoningOutputTokens =
    typeof outputDetails === "object" && outputDetails !== null && !Array.isArray(outputDetails)
      ? (nonnegativeTokenCount((outputDetails as Record<string, unknown>)["reasoning_tokens"]) ?? 0)
      : 0;
  if (cachedInputTokens > inputTokens || reasoningOutputTokens > outputTokens) return null;
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    totalTokens,
  };
}

function responseEventFromPayload(payload: unknown): ObservedResponseEvent | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const isEvent =
    record["type"] === "response.created" ||
    record["type"] === "response.completed" ||
    record["type"] === "response.failed" ||
    record["type"] === "response.incomplete" ||
    record["type"] === "error";
  const isCompleteResponse = record["object"] === "response";
  if (!isEvent && !isCompleteResponse) return null;
  const response = isEvent ? record["response"] : record;
  const responseRecord =
    typeof response === "object" && response !== null && !Array.isArray(response)
      ? (response as Record<string, unknown>)
      : {};
  const value = responseRecord["id"];
  const responseId =
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f]/u.test(value)
      ? value
      : null;
  const output = responseRecord["output"];
  const failed =
    record["type"] === "response.failed" ||
    record["type"] === "response.incomplete" ||
    record["type"] === "error" ||
    (isCompleteResponse &&
      (responseRecord["status"] === "failed" ||
        responseRecord["status"] === "incomplete" ||
        responseRecord["status"] === "cancelled"));
  const completed = !failed && (record["type"] === "response.completed" || isCompleteResponse);
  return {
    responseId,
    terminal: failed ? "failed" : completed ? "completed" : null,
    failureCode: failed ? (typedUpstreamFailure(JSON.stringify(record))?.reasonCode ?? null) : null,
    completedOutput: completed && Array.isArray(output) ? output : null,
    tokenUsage: completed ? tokenUsageFromResponse(responseRecord) : null,
  };
}

function terminalEventFromOversizedSseBlock(block: string): ObservedResponseEvent | null {
  const prefix = block.slice(0, MAX_OVERSIZED_EVENT_PREFIX_BYTES);
  const data = prefix
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart())
    .join("\n")
    .trimStart();
  const match = /^\{\s*"type"\s*:\s*"response\.(completed|failed|incomplete)"/u.exec(data);
  if (match === null) return null;
  const failed = match[1] !== "completed";
  return {
    responseId: null,
    terminal: failed ? "failed" : "completed",
    failureCode: null,
    completedOutput: null,
    tokenUsage: null,
  };
}

class ResponseEventObserver {
  readonly #decoder = new TextDecoder();
  #buffer = "";
  #lastResponseId: string | null = null;

  public observe(chunk: Uint8Array | string): readonly ObservedResponseEvent[] {
    this.#buffer +=
      typeof chunk === "string" ? chunk : this.#decoder.decode(chunk, { stream: true });
    const events: ObservedResponseEvent[] = [];
    this.#buffer = this.#buffer.replaceAll("\r\n", "\n");
    let boundary = this.#buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const block = this.#buffer.slice(0, boundary);
      this.#buffer = this.#buffer.slice(boundary + 2);
      if (block.length > MAX_OBSERVED_SSE_EVENT_BYTES) {
        const terminal = terminalEventFromOversizedSseBlock(block);
        if (terminal !== null) events.push(this.#withKnownResponseId(terminal));
        boundary = this.#buffer.indexOf("\n\n");
        continue;
      }
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trimStart())
        .join("\n");
      if (data.length > 0 && data !== "[DONE]") {
        try {
          const event = responseEventFromPayload(JSON.parse(data));
          if (event !== null) events.push(this.#withKnownResponseId(event));
        } catch {
          // Non-JSON events are forwarded unchanged and cannot establish ownership.
        }
      }
      boundary = this.#buffer.indexOf("\n\n");
    }
    if (this.#buffer.length > MAX_OBSERVED_SSE_EVENT_BYTES) {
      const terminal = terminalEventFromOversizedSseBlock(this.#buffer);
      if (terminal !== null) events.push(this.#withKnownResponseId(terminal));
      this.#buffer = "";
    }
    return events;
  }

  #withKnownResponseId(event: ObservedResponseEvent): ObservedResponseEvent {
    if (event.responseId !== null) {
      this.#lastResponseId = event.responseId;
      return event;
    }
    return this.#lastResponseId === null ? event : { ...event, responseId: this.#lastResponseId };
  }
}

function responseEventsFromMaterializedBody(
  body: string | Uint8Array,
): readonly ObservedResponseEvent[] {
  const observer = new ResponseEventObserver();
  const events = observer.observe(body);
  if (events.length > 0) return events;
  const text = typeof body === "string" ? body : new TextDecoder().decode(body);
  if (Buffer.byteLength(text, "utf8") > MAX_FAILURE_BODY_BYTES) return [];
  try {
    const event = responseEventFromPayload(JSON.parse(text));
    return event === null ? [] : [event];
  } catch {
    return [];
  }
}

async function* observedStream(
  body: Exclude<ResponsesProxyResponse["body"], string | Uint8Array | undefined>,
  signal: AbortSignal,
  terminal: {
    readonly completed: () => void;
    readonly cancelled: () => void;
    readonly interrupted: () => void;
    readonly failed: () => void;
    readonly closedBeforeTerminal: () => void;
  },
  observeResponseEvent?: (event: ObservedResponseEvent) => void | Promise<void>,
): AsyncGenerator<Uint8Array | string> {
  let outcomeRecorded = false;
  let failedEventObserved = false;
  let responseEventObserved = false;
  let terminalEventObserved = false;
  const responseEvents = new ResponseEventObserver();
  const observe = async (chunk: Uint8Array | string) => {
    for (const event of responseEvents.observe(chunk)) {
      responseEventObserved = true;
      failedEventObserved ||= event.terminal === "failed";
      terminalEventObserved ||= event.terminal !== null;
      await observeResponseEvent?.(event);
    }
  };
  try {
    if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
      const reader = (body as ReadableStream<Uint8Array>).getReader();
      let exhausted = false;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) {
            exhausted = true;
            break;
          }
          await observe(next.value);
          yield next.value;
        }
      } finally {
        if (!exhausted) await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } else {
      const iterator = (body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]();
      let exhausted = false;
      try {
        while (true) {
          const next = await iterator.next();
          if (next.done) {
            exhausted = true;
            break;
          }
          await observe(next.value);
          yield next.value;
        }
      } finally {
        if (!exhausted && iterator.return !== undefined) {
          await Promise.resolve(iterator.return()).catch(() => undefined);
        }
      }
    }
    outcomeRecorded = true;
    if (failedEventObserved) terminal.failed();
    else if (responseEventObserved && !terminalEventObserved) terminal.closedBeforeTerminal();
    else terminal.completed();
  } catch (error) {
    outcomeRecorded = true;
    if (signal.aborted) terminal.cancelled();
    else terminal.failed();
    throw error;
  } finally {
    if (!outcomeRecorded) {
      if (signal.aborted) terminal.cancelled();
      else terminal.interrupted();
    }
  }
}

function errorResponse(status: number, code: string, parameter?: string): ResponsesProxyResponse {
  return {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      error: {
        code,
        ...(parameter === undefined ? {} : { param: parameter }),
        message: "Request could not be completed",
      },
    }),
  };
}

function accountAuthUnavailableResponse(): ResponsesProxyResponse {
  return {
    ...errorResponse(503, "account_auth_unavailable"),
    headers: {
      "content-type": "application/json; charset=utf-8",
      "retry-after": "5",
    },
  };
}

function terminalTransportResponse(failure: HttpFailure): ResponsesProxyResponse {
  return failure.kind === "timeout"
    ? errorResponse(504, "retry_timeout")
    : errorResponse(502, "upstream_error");
}

function requestedModel(body: ProxyRequestBody): string | null {
  const model = isReplayableJsonBody(body) ? body.metadata.model : body["model"];
  return typeof model === "string" && model.length > 0 && model.length <= 256 ? model : null;
}

function clientResponseAnchor(
  body: ProxyRequestBody,
):
  | { readonly kind: "none" }
  | { readonly kind: "invalid" }
  | { readonly kind: "anchor"; readonly responseId: string } {
  const hasAnchor = isReplayableJsonBody(body)
    ? body.metadata.previousResponseId !== undefined
    : Object.hasOwn(body, "previous_response_id");
  const anchor = isReplayableJsonBody(body)
    ? body.metadata.previousResponseId
    : body["previous_response_id"];
  if (!hasAnchor || anchor === null) {
    return { kind: "none" };
  }
  const value = anchor;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 512 ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return { kind: "invalid" };
  }
  return { kind: "anchor", responseId: value };
}

function retryAfterMilliseconds(
  headers: Readonly<Record<string, string>>,
  now: Date,
): number | null {
  const value = headers["retry-after"]?.trim();
  if (value === undefined || value.length === 0) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now.getTime()) : null;
}

/** Reads only the provider's documented nested error.headers retry hints. */
function nestedRetryAfterMilliseconds(root: Readonly<Record<string, unknown>>): number | null {
  const errors: unknown[] = [root["error"]];
  const response = root["response"];
  if (typeof response === "object" && response !== null && !Array.isArray(response)) {
    errors.push((response as Record<string, unknown>)["error"]);
  }
  for (const error of errors) {
    if (typeof error !== "object" || error === null || Array.isArray(error)) continue;
    const headers = (error as Record<string, unknown>)["headers"];
    if (typeof headers !== "object" || headers === null || Array.isArray(headers)) continue;
    const values = headers as Record<string, unknown>;
    const milliseconds = values["retry-after-ms"];
    const parsedMilliseconds =
      typeof milliseconds === "number"
        ? milliseconds
        : typeof milliseconds === "string" && milliseconds.trim().length > 0
          ? Number(milliseconds.trim())
          : NaN;
    if (Number.isFinite(parsedMilliseconds) && parsedMilliseconds >= 0) {
      return Math.min(MAX_LONG_RECOVERY_RETRY_AFTER_MS, Math.round(parsedMilliseconds));
    }
    const seconds = values["retry-after"];
    const parsedSeconds =
      typeof seconds === "number"
        ? seconds
        : typeof seconds === "string" && seconds.trim().length > 0
          ? Number(seconds.trim())
          : NaN;
    if (Number.isFinite(parsedSeconds) && parsedSeconds >= 0) {
      return Math.min(MAX_LONG_RECOVERY_RETRY_AFTER_MS, Math.round(parsedSeconds * 1_000));
    }
  }
  // Nested provider hints are durations, not HTTP-date headers. Do not parse
  // arbitrary strings or walk user-controlled response fields.
  return null;
}

function abortableDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (milliseconds <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const complete = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(complete, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Request aborted", "AbortError"),
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    timer.unref?.();
  });
}

function transportFailure(error: unknown, signal: AbortSignal): HttpFailure {
  if (signal.aborted) return classifyTransportFailure("cancelled");
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return classifyTransportFailure("timeout");
  }
  if (error instanceof TypeError) return classifyTransportFailure("connection");
  return classifyTransportFailure("unknown");
}

function ignoreCancellation(operation: () => unknown): void {
  try {
    void Promise.resolve(operation()).catch(() => undefined);
  } catch {
    // Cancellation is best effort and must never block failover.
  }
}

function releaseFailedResponse(response: ResponsesProxyResponse, reason?: unknown): void {
  const cancelResponse = response.cancel;
  if (cancelResponse !== undefined) ignoreCancellation(() => cancelResponse(reason));
  const body = response.body;
  if (body === undefined || typeof body === "string" || body instanceof Uint8Array) return;
  if (typeof (body as ReadableStream<Uint8Array>).cancel === "function") {
    ignoreCancellation(() => (body as ReadableStream<Uint8Array>).cancel(reason));
    return;
  }
  const iterator = (body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]();
  const returnIterator = iterator.return?.bind(iterator);
  if (returnIterator !== undefined) ignoreCancellation(() => returnIterator());
}

const MAX_FAILURE_BODY_BYTES = 64 * 1024;
const FAILURE_BODY_INSPECTION_TIMEOUT_MS = 10_000;
// A response.created envelope mirrors provider response metadata and can be
// substantially larger than an error body when Codex advertises many tools.
// Keep the pre-visible parser aligned with the router's accepted SSE event
// size instead of treating a healthy, large control event as visible output.
const MAX_PREVISIBLE_SSE_EVENT_CHARS = MAX_OBSERVED_SSE_EVENT_BYTES;
const MAX_PREVISIBLE_PREFIX_BYTES = MAX_OBSERVED_SSE_EVENT_BYTES * 2;
// This is an inactivity budget, not a total response budget. Codex can emit
// only control/keepalive events while it is reasoning; those events must keep
// the pre-visible inspection alive until the shared recovery deadline.
const PREVISIBLE_INACTIVITY_TIMEOUT_MS = 10_000;
const LARGE_CONTEXT_PREVISIBLE_INACTIVITY_TIMEOUT_MS = 120_000;
const LARGE_CONTEXT_BODY_BYTES = 4 * 1024 * 1024;

function requestBodyByteLength(request: ResponsesProxyRequest): number | undefined {
  const provided = request.bodyByteLength;
  if (provided !== undefined) {
    return Number.isSafeInteger(provided) && provided >= 0 ? provided : undefined;
  }
  return isReplayableJsonBody(request.body) ? request.body.byteLength : undefined;
}

function defaultPrevisibleInspectionTimeoutMs(body: ProxyRequestBody): number {
  return isReplayableJsonBody(body) && body.byteLength >= LARGE_CONTEXT_BODY_BYTES
    ? LARGE_CONTEXT_PREVISIBLE_INACTIVITY_TIMEOUT_MS
    : PREVISIBLE_INACTIVITY_TIMEOUT_MS;
}

function retryDelayMilliseconds(
  retryNumber: number,
  retryAfterMs: number | null,
  retryIntervalMs: number,
  random: () => number,
  maxProviderRetryAfterMs: number,
): number {
  // Retry-After is a provider not-before constraint. The shared finite bound
  // prevents an untrusted header from creating an unbounded timer; the request
  // recovery deadline remains the final bound for the actual sleep.
  const sample = random();
  const normalizedSample = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0.5;
  const jitteredInterval = Math.round(retryIntervalMs * (0.9 + normalizedSample * 0.2));
  const requested =
    retryAfterMs === null ? jitteredInterval : Math.max(jitteredInterval, retryAfterMs);
  return Math.min(maxProviderRetryAfterMs, requested);
}

interface MaterializedFailureResponse {
  readonly response: ResponsesProxyResponse;
  readonly staleAnchorFailure: {
    readonly code: string;
    readonly parameter?: string;
    readonly requiresClientFreshInput?: true;
  } | null;
  readonly failureCode: string | null;
  readonly retryAfterMs?: number;
  readonly failureParameter?: string;
  readonly failureShape: string | null;
  readonly failureEnvelope:
    | "no-body"
    | "empty"
    | "json-error"
    | "json-object"
    | "sse-error"
    | "sse-error-no-code"
    | "sse-unclassified"
    | "text"
    | "oversized"
    | "incomplete";
}

interface TypedUpstreamFailure {
  readonly code?: string;
  readonly type?: string;
  readonly parameter?: string;
  readonly reasonCode: string;
  /** Provider not-before hint from the bounded error.headers envelope. */
  readonly retryAfterMs?: number;
}

const FAILURE_NESTED_OBJECT_FIELDS = new Set([
  "cause",
  "data",
  "details",
  "error",
  "failure",
  "metadata",
  "response",
  "status_details",
  "statusDetails",
]);
const PREVISIBLE_CONTROL_EVENT_TYPES = new Set([
  "response.created",
  "response.in_progress",
  "response.queued",
  "response.metadata",
  "keepalive",
  "ping",
]);
const FAILURE_EVENT_TYPES = new Set([
  "error",
  "response.failed",
  "response.completed",
  ...PREVISIBLE_CONTROL_EVENT_TYPES,
]);

interface FailureSignals {
  readonly codes: readonly unknown[];
  readonly types: readonly unknown[];
  readonly parameters: readonly unknown[];
  readonly messages: readonly unknown[];
}

/**
 * Collects only bounded, provider-shaped failure fields. We intentionally do
 * not walk arbitrary response data (for example output or input) because it
 * may contain user content and must never become routing input or diagnostics.
 */
function failureSignals(root: Readonly<Record<string, unknown>>): FailureSignals {
  const codes: unknown[] = [];
  const types: unknown[] = [];
  const parameters: unknown[] = [];
  const messages: unknown[] = [];
  const visited = new Set<Readonly<Record<string, unknown>>>();
  const visit = (value: unknown, depth: number) => {
    if (
      depth > 4 ||
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      visited.has(value as Readonly<Record<string, unknown>>)
    ) {
      return;
    }
    const record = value as Readonly<Record<string, unknown>>;
    visited.add(record);
    if ("code" in record) codes.push(record["code"]);
    if ("type" in record) types.push(record["type"]);
    if ("param" in record) parameters.push(record["param"]);
    if ("parameter" in record) parameters.push(record["parameter"]);
    if ("message" in record) messages.push(record["message"]);
    if ("detail" in record) messages.push(record["detail"]);
    if ("reason" in record) messages.push(record["reason"]);
    for (const [key, nested] of Object.entries(record)) {
      if (FAILURE_NESTED_OBJECT_FIELDS.has(key)) {
        if (typeof nested === "string") messages.push(nested);
        else visit(nested, depth + 1);
      }
    }
  };
  visit(root, 0);
  return { codes, types, parameters, messages };
}

function boundedFailureFragment(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 128 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return null;
  }
  const normalized = value
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 64);
  return normalized.length > 0 ? normalized : null;
}

function typedUpstreamFailure(text: string): TypedUpstreamFailure | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const root = parsed as Record<string, unknown>;
  const signals = failureSignals(root);
  const boundedCode = signals.codes
    .map((value) => boundedFailureFragment(value))
    .find((value): value is string => value !== null);
  const boundedType = signals.types
    .map((value) => boundedFailureFragment(value))
    .find((value): value is string => value !== null && !FAILURE_EVENT_TYPES.has(value));
  const parameter = signals.parameters.find((value) => typeof value === "string");
  const messages = signals.messages;
  const invalidPreviousResponseId = messages.some(isExactInvalidPreviousResponseIdMessage);
  const normalizedMessages = messages
    .filter((value): value is string => typeof value === "string" && value.length <= 4_096)
    .map((value) => value.trim().replaceAll(/\s+/gu, " "));
  const compatibilityCode = normalizedMessages.some((message) =>
    /^selected model is at capacity\. please try a different model\.?$/iu.test(message),
  )
    ? "model_at_capacity"
    : normalizedMessages.some((message) =>
          /^(?:you(?:'|’)ve hit your usage limit|usage limit reached)\.?$/iu.test(message),
        )
      ? "usage_limit_reached"
      : null;
  // Provider responses sometimes pair a generic envelope code (for example
  // `server_error`) with a precise compatibility message. Prefer that bounded
  // exact message so capacity and usage-limit failover is not lost.
  const reasonCode =
    compatibilityCode ??
    (invalidPreviousResponseId ? "previous_response_not_found" : null) ??
    boundedCode ??
    boundedType;
  if (reasonCode === null || reasonCode === undefined) return null;
  const retryAfterMs = nestedRetryAfterMilliseconds(root);
  return {
    ...(invalidPreviousResponseId
      ? { code: "previous_response_not_found" }
      : boundedCode === undefined
        ? {}
        : { code: boundedCode }),
    ...(boundedType === undefined ? {} : { type: boundedType }),
    ...(invalidPreviousResponseId
      ? { parameter: "previous_response_id" }
      : typeof parameter === "string" &&
          parameter.length > 0 &&
          parameter.length <= 128 &&
          !/[\u0000-\u001f\u007f]/u.test(parameter)
        ? { parameter }
        : {}),
    reasonCode,
    ...(retryAfterMs === null ? {} : { retryAfterMs }),
  };
}

const FAILURE_SHAPE_FIELDS = [
  "code",
  "detail",
  "error",
  "message",
  "param",
  "parameter",
  "response",
  "status",
  "type",
] as const;

function failureValueKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "object") return "object";
  if (typeof value === "string") return "string";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "other";
}

function failureRecordShape(label: string, value: Record<string, unknown>): string {
  const fields = FAILURE_SHAPE_FIELDS.filter((field) => field in value).map(
    (field) => `${field}-${failureValueKind(value[field])}`,
  );
  return `${label}-${fields.length === 0 ? "other" : fields.join(".")}`;
}

/** Describes a small allowlist of field names and primitive kinds, never their values. */
function jsonFailureShape(root: Record<string, unknown>): string {
  const parts = [failureRecordShape("root", root)];
  const error = root["error"];
  if (typeof error === "object" && error !== null && !Array.isArray(error)) {
    parts.push(failureRecordShape("error", error as Record<string, unknown>));
  }
  const response = root["response"];
  if (typeof response === "object" && response !== null && !Array.isArray(response)) {
    const responseRecord = response as Record<string, unknown>;
    parts.push(failureRecordShape("response", responseRecord));
    const responseError = responseRecord["error"];
    if (
      typeof responseError === "object" &&
      responseError !== null &&
      !Array.isArray(responseError)
    ) {
      parts.push(failureRecordShape("response-error", responseError as Record<string, unknown>));
    }
  }
  const appendNestedShapes = (
    label: string,
    value: unknown,
    depth: number,
    visited: Set<Readonly<Record<string, unknown>>>,
  ) => {
    if (
      depth > 3 ||
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      visited.has(value as Readonly<Record<string, unknown>>)
    ) {
      return;
    }
    const record = value as Readonly<Record<string, unknown>>;
    visited.add(record);
    for (const [key, nested] of Object.entries(record)) {
      if (!FAILURE_NESTED_OBJECT_FIELDS.has(key) || key === "error" || key === "response") {
        continue;
      }
      if (typeof nested === "object" && nested !== null && !Array.isArray(nested)) {
        const nestedRecord = nested as Record<string, unknown>;
        parts.push(failureRecordShape(`${label}-${key}`, nestedRecord));
        appendNestedShapes(`${label}-${key}`, nestedRecord, depth + 1, visited);
      }
    }
  };
  const visited = new Set<Readonly<Record<string, unknown>>>();
  appendNestedShapes("root", root, 0, visited);
  if (typeof response === "object" && response !== null && !Array.isArray(response)) {
    appendNestedShapes("response", response, 0, visited);
  }
  if (typeof error === "object" && error !== null && !Array.isArray(error)) {
    appendNestedShapes("error", error, 0, visited);
  }
  return parts.join(":").slice(0, 128);
}

interface PrevisibleStreamInspection {
  readonly response: ResponsesProxyResponse;
  readonly failureData?: string;
  readonly failureCode: string | null;
  readonly retryAfterMs?: number;
  readonly failureParameter?: string;
  readonly failureShape: string | null;
  readonly failureEnvelope: MaterializedFailureResponse["failureEnvelope"] | null;
  readonly releaseReason:
    "visible-or-unknown-event" | "invalid-event" | "event-size-limit" | "prefix-size-limit" | null;
}

class PrevisibleSseObserver {
  readonly #decoder = new TextDecoder();
  #buffer = "";

  public observe(chunk: Uint8Array | string): {
    readonly barrierReason:
      "visible-or-unknown-event" | "invalid-event" | "event-size-limit" | null;
    readonly failureCode: string | null;
    readonly terminalFailure: boolean;
    readonly failureData?: string;
    readonly activityObserved: boolean;
  } {
    this.#buffer +=
      typeof chunk === "string" ? chunk : this.#decoder.decode(chunk, { stream: true });
    this.#buffer = this.#buffer.replaceAll("\r\n", "\n");
    let activityObserved = false;
    let boundary = this.#buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const block = this.#buffer.slice(0, boundary);
      this.#buffer = this.#buffer.slice(boundary + 2);
      if (block.length > MAX_PREVISIBLE_SSE_EVENT_CHARS) {
        return {
          barrierReason: "event-size-limit",
          failureCode: null,
          terminalFailure: false,
          activityObserved: false,
        };
      }
      if (block.split("\n").some((line) => line.startsWith(":"))) {
        activityObserved = true;
      }
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      boundary = this.#buffer.indexOf("\n\n");
      if (data.length === 0 || data === "[DONE]") continue;
      try {
        const payload = JSON.parse(data) as unknown;
        if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
          return {
            barrierReason: "invalid-event",
            failureCode: null,
            terminalFailure: false,
            activityObserved: false,
          };
        }
        const type = (payload as Record<string, unknown>)["type"];
        if (type === "response.failed" || type === "error") {
          const failureCode = typedUpstreamFailure(data)?.reasonCode ?? null;
          if (failureCode !== null || type === "response.failed") {
            return {
              barrierReason: null,
              failureCode,
              terminalFailure: true,
              failureData: data,
              activityObserved: false,
            };
          }
          // Some provider streams emit an untyped `error` immediately before
          // the typed response.failed envelope. Continue parsing the same
          // chunk so the useful terminal classification is not discarded.
          continue;
        }
        if (typeof type !== "string" || !PREVISIBLE_CONTROL_EVENT_TYPES.has(type)) {
          return {
            barrierReason: "visible-or-unknown-event",
            failureCode: null,
            terminalFailure: false,
            activityObserved: false,
          };
        }
        activityObserved = true;
      } catch {
        return {
          barrierReason: "invalid-event",
          failureCode: null,
          terminalFailure: false,
          activityObserved: false,
        };
      }
    }
    if (this.#buffer.length > MAX_PREVISIBLE_SSE_EVENT_CHARS) {
      return {
        barrierReason: "event-size-limit",
        failureCode: null,
        terminalFailure: false,
        activityObserved: false,
      };
    }
    return {
      barrierReason: null,
      failureCode: null,
      terminalFailure: false,
      activityObserved,
    };
  }
}

async function inspectPrevisibleStream(
  response: ResponsesProxyResponse,
  options: {
    readonly timeoutMs: number;
    readonly recoveryDeadline: number;
    readonly now: () => number;
  },
): Promise<PrevisibleStreamInspection> {
  const body = response.body;
  if (body === undefined || typeof body === "string" || body instanceof Uint8Array) {
    const text =
      body === undefined ? "" : typeof body === "string" ? body : new TextDecoder().decode(body);
    const looksLikeSse =
      contentType(response).includes("text/event-stream") || /(?:^|\r?\n)data:/u.test(text);
    // A materialized SSE body has the same replay barriers as a live stream.
    const observed = looksLikeSse ? new PrevisibleSseObserver().observe(text) : null;
    const releaseReason = observed?.barrierReason ?? null;
    const inspection =
      body === undefined || releaseReason !== null ? null : failureInspection(text, response);
    return {
      response,
      failureCode: inspection?.failureCode ?? null,
      ...(inspection?.retryAfterMs === undefined ? {} : { retryAfterMs: inspection.retryAfterMs }),
      ...(inspection?.failureParameter === undefined
        ? {}
        : { failureParameter: inspection.failureParameter }),
      failureShape: inspection?.failureShape ?? null,
      failureEnvelope: inspection?.failureEnvelope ?? null,
      ...(observed?.failureData === undefined ? {} : { failureData: observed.failureData }),
      releaseReason,
    };
  }
  const observer = new PrevisibleSseObserver();
  const prefix: (Uint8Array | string)[] = [];
  let prefixBytes = 0;
  const stream = body as ReadableStream<Uint8Array>;
  const reader = typeof stream.getReader === "function" ? stream.getReader() : null;
  const iterator =
    reader === null ? (body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]() : null;
  const next = () => (reader === null ? iterator!.next() : reader.read());
  let inspectionDeadline = Math.min(
    options.recoveryDeadline,
    options.now() + Math.max(1, options.timeoutMs),
  );
  const timeoutError = () => new DOMException("Pre-visible stream timed out", "TimeoutError");
  const readNext = async () => {
    const remainingMs = inspectionDeadline - options.now();
    if (remainingMs <= 0) throw timeoutError();
    const pending = Promise.resolve(next());
    // Attempt cancellation settles concrete fetch reads, while arbitrary
    // iterators may finish later. Keep a rejection handler attached so either
    // case cannot become an unhandled rejection after the timeout wins.
    pending.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        pending,
        new Promise<Awaited<ReturnType<typeof next>>>((_, reject) => {
          timer = setTimeout(() => reject(timeoutError()), remainingMs);
          timer.unref?.();
        }),
      ]);
      if (options.now() >= inspectionDeadline) throw timeoutError();
      return result;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  const cancel = (reason?: unknown) => {
    const cancelResponse = response.cancel;
    if (cancelResponse !== undefined) ignoreCancellation(() => cancelResponse(reason));
    if (reader !== null) ignoreCancellation(() => reader.cancel(reason));
    else {
      const returnIterator = iterator?.return?.bind(iterator);
      if (returnIterator !== undefined) ignoreCancellation(() => returnIterator());
    }
  };
  const release = () => reader?.releaseLock();
  try {
    while (true) {
      const item = await readNext();
      if (item.done) {
        release();
        const materialized = prefix
          .map((chunk) => (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)))
          .join("");
        return {
          response: { ...response, body: materialized },
          ...failureInspection(materialized, response),
          releaseReason: null,
        };
      }
      prefix.push(item.value);
      prefixBytes +=
        typeof item.value === "string"
          ? Buffer.byteLength(item.value, "utf8")
          : item.value.byteLength;
      const result =
        prefixBytes > MAX_PREVISIBLE_PREFIX_BYTES ? null : observer.observe(item.value);
      if (result?.terminalFailure === true) {
        cancel(new Error("Pre-visible upstream failure"));
        release();
        const materialized = prefix
          .map((chunk) => (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)))
          .join("");
        const inspection = failureInspection(materialized, response);
        return {
          response: {
            ...response,
            body: materialized,
          },
          ...inspection,
          // Preserve a classification found by the incremental observer even
          // when the complete prefix is larger than the small error-body cap.
          failureCode: result.failureCode ?? inspection.failureCode,
          ...(result.failureData === undefined ? {} : { failureData: result.failureData }),
          releaseReason: null,
        };
      }
      const releaseReason =
        prefixBytes > MAX_PREVISIBLE_PREFIX_BYTES
          ? "prefix-size-limit"
          : (result?.barrierReason ?? null);
      if (releaseReason !== null) {
        const stitched = (async function* () {
          try {
            yield* prefix;
            while (true) {
              const item = await next();
              if (item.done) return;
              yield item.value;
            }
          } finally {
            cancel();
            release();
          }
        })();
        return {
          response: { ...response, body: stitched },
          failureCode: null,
          failureShape: null,
          failureEnvelope: null,
          releaseReason,
        };
      }
      if (result?.activityObserved === true) {
        inspectionDeadline = Math.min(
          options.recoveryDeadline,
          options.now() + Math.max(1, options.timeoutMs),
        );
      }
    }
  } catch (error) {
    cancel(error);
    if (reader !== null) {
      // The response-level cancellation settles a concrete fetch read. Release
      // the lock only after that pending read has left the reader.
      void Promise.resolve(reader.closed)
        .finally(release)
        .catch(() => undefined);
    }
    throw error;
  }
}

function isExactPreviousResponseNotFoundMessage(message: unknown): boolean {
  if (typeof message !== "string" || message.length === 0 || message.length > 4_096) return false;
  const normalized = message.trim().replaceAll(/\s+/gu, " ");
  return /^previous response(?: with id ['"][^'"\r\n]{1,512}['"])? not found[.!]?$/iu.test(
    normalized,
  );
}

function isExactInvalidPreviousResponseIdMessage(message: unknown): boolean {
  if (typeof message !== "string" || message.length === 0 || message.length > 4_096) return false;
  return message.trim().replaceAll(/\s+/gu, " ") === "Invalid `previous_response_id`.";
}

function typedStaleAnchorFailure(
  failure: TypedUpstreamFailure | null,
  message: unknown,
): { readonly code: string; readonly parameter?: string } | null {
  if (failure === null) return null;
  const directCode =
    failure.code === "previous_response_not_found" ||
    failure.code === "codex_previous_response_stale";
  const exactInvalidRequest =
    (failure.code === "invalid_request_error" || failure.type === "invalid_request_error") &&
    failure.parameter === "previous_response_id" &&
    isExactPreviousResponseNotFoundMessage(message);
  if (
    (!directCode && !exactInvalidRequest) ||
    (failure.parameter !== undefined && failure.parameter !== "previous_response_id")
  )
    return null;
  return {
    code: directCode ? failure.code : "previous_response_not_found",
    ...(failure.parameter === undefined ? {} : { parameter: failure.parameter }),
  };
}

function jsonFailureInspection(
  text: string,
  httpStatus?: number,
): Pick<
  MaterializedFailureResponse,
  | "staleAnchorFailure"
  | "failureCode"
  | "retryAfterMs"
  | "failureParameter"
  | "failureShape"
  | "failureEnvelope"
> {
  const failure = typedUpstreamFailure(text);
  let message: unknown;
  let parsedObject = false;
  let errorEnvelope = false;
  let failureShape: string | null = null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      parsedObject = true;
      const root = parsed as Record<string, unknown>;
      if (typeof root["type"] === "string" && PREVISIBLE_CONTROL_EVENT_TYPES.has(root["type"])) {
        return {
          staleAnchorFailure: null,
          failureCode: null,
          failureShape: null,
          failureEnvelope: "json-object",
        };
      }
      failureShape = jsonFailureShape(root);
      // This backend rejects the WebSocket continuation field on HTTP. A
      // client delta is not a full transcript, even if it contains assistant
      // items: let Codex rebuild that request through its existing fallback.
      if (httpStatus === 400 && root["detail"] === "Unsupported parameter: previous_response_id") {
        return {
          staleAnchorFailure: {
            code: "previous_response_not_found",
            parameter: "previous_response_id",
            requiresClientFreshInput: true,
          },
          failureCode: "previous_response_not_found",
          failureParameter: "previous_response_id",
          failureShape,
          failureEnvelope: "json-object",
        };
      }
      errorEnvelope =
        root["type"] === "error" ||
        root["type"] === "response.failed" ||
        (typeof root["error"] === "object" &&
          root["error"] !== null &&
          !Array.isArray(root["error"]));
      const messages = failureSignals(root).messages;
      message =
        messages.find(isExactPreviousResponseNotFoundMessage) ??
        messages.find((value) => typeof value === "string");
    }
  } catch {
    message = undefined;
  }
  return {
    staleAnchorFailure: typedStaleAnchorFailure(failure, message),
    failureCode: failure?.reasonCode ?? null,
    ...(failure?.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
    ...(failure?.parameter === undefined
      ? {}
      : { failureParameter: safeFailureParameter(failure.parameter) }),
    failureShape,
    failureEnvelope: parsedObject ? (errorEnvelope ? "json-error" : "json-object") : "text",
  };
}

function contentType(response: ResponsesProxyResponse): string {
  const value = response.headers?.["content-type"];
  return typeof value === "string" ? value.toLowerCase() : "";
}

function failureInspection(
  text: string,
  response: ResponsesProxyResponse,
): Pick<
  MaterializedFailureResponse,
  | "staleAnchorFailure"
  | "failureCode"
  | "retryAfterMs"
  | "failureParameter"
  | "failureShape"
  | "failureEnvelope"
> {
  if (text.trim().length === 0) {
    return {
      staleAnchorFailure: null,
      failureCode: null,
      failureShape: null,
      failureEnvelope: "empty",
    };
  }
  const direct = jsonFailureInspection(text, response.status);
  const looksLikeSse =
    contentType(response).includes("text/event-stream") || /(?:^|\r?\n)data:/u.test(text);
  if (!looksLikeSse || direct.failureEnvelope !== "text") return direct;

  let sawEvent = false;
  let sawErrorWithoutCode = false;
  let observedFailureShape: string | null = null;
  for (const block of text.split(/\r?\n\r?\n/u).slice(0, 64)) {
    const data = block
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data.length === 0 || data === "[DONE]") continue;
    sawEvent = true;
    const inspected = jsonFailureInspection(data);
    // Control events (including their metadata) are not failure evidence.
    if (inspected.failureEnvelope !== "json-error") continue;
    observedFailureShape ??= inspected.failureShape;
    sawErrorWithoutCode = true;
    if (inspected.failureCode !== null || inspected.staleAnchorFailure !== null) {
      return {
        ...inspected,
        failureEnvelope: "sse-error",
      };
    }
  }
  return {
    staleAnchorFailure: null,
    failureCode: null,
    failureShape: observedFailureShape,
    failureEnvelope: sawErrorWithoutCode
      ? "sse-error-no-code"
      : sawEvent
        ? "sse-unclassified"
        : "empty",
  };
}

function upstreamFailureReason(status: number, failureCode: string | null): string {
  const base = `upstream-${String(status)}`;
  return failureCode === null ? base : `${base}-${failureCode}`.slice(0, 96);
}

function safeFailureParameter(value: string): string {
  return [
    "previous_response_id",
    "model",
    "input",
    "tools",
    "instructions",
    "max_output_tokens",
    "response_format",
  ].includes(value)
    ? value
    : "unrecognized";
}

const SAFE_DETAIL_FIELDS: readonly RouterTraceUpstreamDetailField[] = [
  "previous_response_id",
  "model",
  "input",
  "tools",
  "instructions",
  "max_output_tokens",
  "response_format",
  "background",
  "store",
  "stream",
  "include",
  "prompt_cache_key",
  "parallel_tool_calls",
  "reasoning",
  "text",
  "temperature",
  "top_p",
  "truncation",
  "service_tier",
  "generate",
];

/** Only bounded HTTP 400 root.detail strings; the returned labels never enter routing logic. */
function safeHttp400Detail(inspection: MaterializedFailureResponse): {
  readonly upstreamDetailKind?: RouterTraceUpstreamDetailKind;
  readonly upstreamDetailField?: RouterTraceUpstreamDetailField;
} {
  if (inspection.response.status !== 400) return {};
  const body = inspection.response.body;
  const text =
    typeof body === "string"
      ? body
      : body instanceof Uint8Array && body.byteLength <= MAX_FAILURE_BODY_BYTES
        ? new TextDecoder().decode(body)
        : undefined;
  if (text === undefined || Buffer.byteLength(text, "utf8") > MAX_FAILURE_BODY_BYTES) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const detail = (parsed as Record<string, unknown>)["detail"];
  if (typeof detail !== "string") return {};
  const unknown = { upstreamDetailKind: "unknown" } as const;
  if (detail.length === 0 || detail.length > 4_096 || /[\u0000-\u001f\u007f]/u.test(detail)) {
    return unknown;
  }
  const parameter =
    /^(Unsupported parameter|Unknown parameter|Missing required parameter): (?:(['"`])([a-z_][a-z0-9_.]{0,63})\2|([a-z_][a-z0-9_.]{0,63}))\.?$/u.exec(
      detail,
    );
  if (parameter !== null) {
    const field = SAFE_DETAIL_FIELDS.find(
      (candidate) => candidate === (parameter[3] ?? parameter[4]),
    );
    return {
      upstreamDetailKind:
        parameter[1] === "Missing required parameter"
          ? "missing-required-parameter"
          : "unsupported-parameter",
      ...(field === undefined ? {} : { upstreamDetailField: field }),
    };
  }
  if (
    detail ===
      "Your input exceeds the context window of this model. Please adjust your input and try again." ||
    detail === "Context length exceeded." ||
    detail === "Input is too long."
  ) {
    return { upstreamDetailKind: "context-too-large" };
  }
  if (
    detail === "Invalid encrypted content." ||
    detail === "The encrypted content could not be verified." ||
    /^The encrypted content (['"`]?)[A-Za-z0-9_-]{1,3072}={0,2}\1 could not be verified\.$/u.test(
      detail,
    )
  ) {
    return { upstreamDetailKind: "invalid-encrypted-content" };
  }
  return unknown;
}

/** Diagnostic labels only: never used to authorize retries. */
function upstreamFailureCategory(status: number, code: string | null): RouterTraceFailureCategory {
  if (code === "previous_response_not_found" || code === "codex_previous_response_stale")
    return "stale-anchor";
  switch (classifyUpstreamFailure(status, code)?.kind) {
    case "authentication":
      return "authentication";
    case "quota-exhausted":
    case "rate-limit":
      return "rate-limit";
    case "model-capacity":
      return "capacity";
    case "model-unsupported":
      return "invalid-request";
    case "server":
      return "upstream-server";
    case "timeout":
      return "deadline";
    case "client":
      return code === "invalid_request_error" ? "invalid-request" : "unknown";
    default:
      return "unknown";
  }
}

async function materializeFailureResponse(
  response: ResponsesProxyResponse,
  options: {
    readonly recoveryDeadline: number;
    readonly now: () => number;
    readonly signal: AbortSignal;
  },
): Promise<MaterializedFailureResponse> {
  const body = response.body;
  if (body === undefined) {
    return {
      response,
      staleAnchorFailure: null,
      failureCode: null,
      failureShape: null,
      failureEnvelope: "no-body",
    };
  }
  if (typeof body === "string") {
    const inspection =
      Buffer.byteLength(body, "utf8") <= MAX_FAILURE_BODY_BYTES
        ? failureInspection(body, response)
        : {
            staleAnchorFailure: null,
            failureCode: null,
            failureShape: null,
            failureEnvelope: "oversized" as const,
          };
    return {
      response,
      ...inspection,
    };
  }
  if (body instanceof Uint8Array) {
    const text = body.byteLength <= MAX_FAILURE_BODY_BYTES ? new TextDecoder().decode(body) : "";
    return {
      response,
      ...(text.length > 0
        ? failureInspection(text, response)
        : {
            staleAnchorFailure: null,
            failureCode: null,
            failureShape: null,
            failureEnvelope: "empty" as const,
          }),
    };
  }

  const buffered: Uint8Array[] = [];
  let total = 0;
  const append = (chunk: Uint8Array | string): boolean => {
    const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
    total += bytes.byteLength;
    if (total > MAX_FAILURE_BODY_BYTES) return false;
    buffered.push(bytes);
    return true;
  };
  const stream = body as ReadableStream<Uint8Array>;
  const reader = typeof stream.getReader === "function" ? stream.getReader() : null;
  const iterator =
    reader === null ? (body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]() : null;
  const next = () => (reader === null ? iterator!.next() : reader.read());
  const inspectionDeadline = Math.min(
    options.recoveryDeadline,
    options.now() + FAILURE_BODY_INSPECTION_TIMEOUT_MS,
  );
  const timeoutError = () => new DOMException("Upstream failure body timed out", "TimeoutError");
  const readNext = async () => {
    if (options.signal.aborted) throw new DOMException("Request cancelled", "AbortError");
    const remainingMs = inspectionDeadline - options.now();
    if (remainingMs <= 0) throw timeoutError();
    const pending = Promise.resolve(next());
    // The provider read may settle after the deadline or cancellation wins.
    pending.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => rejectAbort?.(new DOMException("Request cancelled", "AbortError"));
    let rejectAbort: ((error: DOMException) => void) | undefined;
    try {
      const result = await Promise.race([
        pending,
        new Promise<Awaited<ReturnType<typeof next>>>((_, reject) => {
          timer = setTimeout(() => reject(timeoutError()), remainingMs);
          timer.unref?.();
        }),
        new Promise<Awaited<ReturnType<typeof next>>>((_, reject) => {
          rejectAbort = reject;
          options.signal.addEventListener("abort", onAbort, { once: true });
          if (options.signal.aborted) onAbort();
        }),
      ]);
      if (options.now() >= inspectionDeadline) throw timeoutError();
      if (options.signal.aborted) throw new DOMException("Request cancelled", "AbortError");
      return result;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
    }
  };
  const cancel = (reason?: unknown) => {
    if (response.cancel !== undefined) ignoreCancellation(() => response.cancel?.(reason));
    if (reader !== null) ignoreCancellation(() => reader.cancel(reason));
    else {
      const returnIterator = iterator?.return?.bind(iterator);
      if (returnIterator !== undefined) ignoreCancellation(() => returnIterator());
    }
  };
  const release = () => reader?.releaseLock();
  let bounded = true;
  try {
    while (true) {
      const item = await readNext();
      if (item.done) break;
      if (!append(item.value)) {
        bounded = false;
        cancel(new Error("Upstream failure body exceeded limit"));
        break;
      }
    }
    release();
  } catch (error) {
    cancel(error);
    if (reader !== null) {
      void Promise.resolve(reader.closed)
        .finally(release)
        .catch(() => undefined);
    }
    if (options.signal.aborted) throw new DOMException("Request cancelled", "AbortError");
    // Body timeout or transport interruption must not erase the provider's
    // already-known failure status (notably 429 and 5xx retry decisions).
    return {
      response: errorResponse(response.status, "upstream_error"),
      staleAnchorFailure: null,
      failureCode: null,
      failureShape: null,
      failureEnvelope: "incomplete",
    };
  }
  if (!bounded) {
    return {
      response: errorResponse(response.status, "upstream_error"),
      staleAnchorFailure: null,
      failureCode: null,
      failureShape: null,
      failureEnvelope: "oversized",
    };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of buffered) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  return {
    response: { ...response, body: text },
    ...failureInspection(text, response),
  };
}

function withoutResponseAnchor(
  body: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(body).filter(([key]) => key !== "previous_response_id"));
}

/**
 * Joins the unprivileged proxy request with the selected account and ephemeral
 * credential ports. Credential values are never part of the returned result.
 */
export function createAccountAwareResponsesHandler(options: {
  readonly selector: AccountSelectionPort;
  readonly credentials: AccountCredentialPort;
  readonly upstream: AccountUpstreamPort;
  readonly responseAnchors?: ResponseAnchorOwnershipPort;
  readonly freshReplayContinuity?: FreshReplayContinuityPort;
  readonly events?: RoutingEventSink;
  readonly tokenUsage?: ResponseTokenUsageSink;
  readonly responseMetadata?: AccountResponseMetadataSink;
  readonly protocolTrace?: RouterProtocolTraceSink;
  readonly onSensitiveSseFailure?: (event: UpstreamSseFailureDiagnostic) => void;
  readonly now?: () => Date;
  readonly retryPolicy?: () => Promise<{
    readonly retryTransientErrors: boolean;
    readonly retryCapacityErrors: boolean;
    readonly maxAttempts: number;
    readonly maxAttemptsPerAccount?: number;
    readonly recoveryTimeoutMs?: number;
    readonly retryIntervalMs?: number;
    readonly poolRetryIntervalMs?: number;
  }>;
  readonly retryDelay?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  readonly retryJitter?: () => number;
  /** Quota exhaustion is recoverable only when the runtime can verify resets. */
  readonly waitForQuotaReset?: boolean;
  /** Test/embedding override; production keeps the bounded ten-second default. */
  readonly previsibleInspectionTimeoutMs?: number;
}): (request: ResponsesProxyRequest) => Promise<ResponsesProxyResponse> {
  const now = options.now ?? (() => new Date());
  const continuity = options.freshReplayContinuity ?? new InMemoryFreshReplayContinuityStore();
  const unavailablePoolBackoff = new Map<
    string,
    { readonly until: number; readonly failures: number }
  >();
  return async (request) => {
    let recoveryDeadline = Number.POSITIVE_INFINITY;
    let maxRecoveryAttempts: number | null = null;
    const transport: RouterTraceTransport = request.transport ?? "http";
    const requestKind = request.requestKind ?? classifyRequestTraceKind(request.body);
    const trace = (
      phase: Parameters<typeof emitRouterProtocolTrace>[1]["phase"],
      details: Omit<
        Parameters<typeof emitRouterProtocolTrace>[1],
        "requestId" | "transport" | "requestKind" | "phase"
      > = {},
    ) =>
      emitRouterProtocolTrace(options.protocolTrace, {
        requestId: request.requestId,
        transport,
        route: request.route ?? "responses",
        requestKind,
        phase,
        ...(maxRecoveryAttempts === null ? {} : { maxAttempts: maxRecoveryAttempts }),
        ...(Number.isFinite(recoveryDeadline)
          ? { recoveryRemainingMs: Math.max(0, recoveryDeadline - now().getTime()) }
          : {}),
        ...(details.failureCode === undefined
          ? {}
          : {
              failureCategory: request.signal.aborted
                ? ("cancelled" as const)
                : details.failureCode === "recovery-timeout"
                  ? ("deadline" as const)
                  : details.failureCode.startsWith("stream-")
                    ? ("stream" as const)
                    : details.failureCode.startsWith("transport-")
                      ? ("transport" as const)
                      : details.failureCode === "account-selection-failed"
                        ? ("account-selection" as const)
                        : details.upstreamStatus === undefined
                          ? ("unknown" as const)
                          : upstreamFailureCategory(
                              details.upstreamStatus,
                              details.upstreamErrorCode ?? null,
                            ),
            }),
        ...details,
      });
    const record = (
      kind: RoutingEvent["kind"],
      reasonCode: string,
      accountId?: AccountId,
      operationKind?: RoutingEvent["operationKind"],
    ) =>
      appendEvent(options.events, now, {
        requestId: request.requestId,
        kind,
        reasonCode,
        ...(accountId === undefined ? {} : { accountId }),
        ...(operationKind === undefined ? {} : { operationKind }),
      });
    const cancellationReason = () => requestCancellationReason(request.signal);
    const model = requestedModel(request.body);
    if (model === null) return errorResponse(400, "invalid_model");
    const clientAnchor = clientResponseAnchor(request.body);
    if (clientAnchor.kind === "invalid") return errorResponse(400, "invalid_response_anchor");
    if (request.signal.aborted) {
      const reasonCode = cancellationReason();
      trace("terminal", { failureCode: reasonCode });
      record("request-cancelled", reasonCode);
      return errorResponse(499, "request_cancelled");
    }
    trace("accepted", { previousResponseIdPresent: clientAnchor.kind !== "none" });
    record("request-accepted", "accepted", undefined, routingOperationKind(requestKind));
    const configuredRetryPolicy = await options.retryPolicy?.().catch(() => undefined);
    const retryPolicy = {
      retryTransientErrors: configuredRetryPolicy?.retryTransientErrors ?? true,
      retryCapacityErrors: configuredRetryPolicy?.retryCapacityErrors ?? true,
      maxAttempts: boundedRetrySetting(
        configuredRetryPolicy?.maxAttempts,
        DEFAULT_MAX_RETRY_ATTEMPTS,
        MAX_RETRY_ATTEMPTS,
      ),
      maxAttemptsPerAccount: boundedRetrySetting(
        configuredRetryPolicy?.maxAttemptsPerAccount,
        DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
        MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
      ),
      recoveryTimeoutMs: boundedRecoveryTimeout(configuredRetryPolicy?.recoveryTimeoutMs),
      retryIntervalMs: boundedRetryInterval(configuredRetryPolicy?.retryIntervalMs),
      poolRetryIntervalMs: boundedPoolRetryInterval(configuredRetryPolicy?.poolRetryIntervalMs),
    };
    const largeReplayableRequest =
      requestKind === "ordinary-generation" &&
      (requestBodyByteLength(request) ?? 0) >= LARGE_CONTEXT_BODY_BYTES;
    // Large bodies need a longer inactivity window while uploading and waiting
    // for the first response event, but they remain subject to the same
    // replay-safe retry policy and recovery deadline as ordinary requests.
    // Keeping retry accounting in one place avoids a hidden second policy that
    // turns a transient upstream outage into a user-visible failure after two
    // attempts.
    const requestRetryPolicy = retryPolicy;
    maxRecoveryAttempts = requestRetryPolicy.maxAttempts;
    recoveryDeadline = now().getTime() + retryPolicy.recoveryTimeoutMs;
    const maxProviderRetryAfterMs =
      retryPolicy.recoveryTimeoutMs > 30 * 60_000
        ? MAX_LONG_RECOVERY_RETRY_AFTER_MS
        : MAX_PROVIDER_RETRY_AFTER_MS;
    let recoveryDeadlineReached = false;
    const recoveryExpired = () => recoveryDeadlineReached || now().getTime() >= recoveryDeadline;
    // Only pre-visible waits use this deadline. A completed wait must not leave
    // a timer capable of aborting a later, healthy visible response.
    const awaitRecovery = async <T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      if (request.signal.aborted) throw request.signal.reason;
      const remainingMs = recoveryDeadline - now().getTime();
      if (remainingMs <= 0 || recoveryDeadlineReached) {
        throw new DOMException("Recovery deadline exceeded", "TimeoutError");
      }
      const controller = new AbortController();
      let rejectWait: (reason: unknown) => void = () => undefined;
      const interrupted = new Promise<never>((_, reject) => {
        rejectWait = reject;
      });
      const interrupt = (reason: unknown) => {
        controller.abort(reason);
        rejectWait(reason);
      };
      const onAbort = () => interrupt(request.signal.reason);
      request.signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        recoveryDeadlineReached = true;
        interrupt(new DOMException("Recovery deadline exceeded", "TimeoutError"));
      }, remainingMs);
      timer.unref?.();
      try {
        if (request.signal.aborted) onAbort();
        return await Promise.race([
          interrupted,
          Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return operation(controller.signal);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        request.signal.removeEventListener("abort", onAbort);
      }
    };
    const recoveryStopResponse = (
      attempt?: number,
      accountIdValue?: AccountId,
    ): ResponsesProxyResponse | null => {
      if (!request.signal.aborted && !recoveryExpired()) return null;
      const reasonCode = request.signal.aborted ? cancellationReason() : "recovery-timeout";
      trace("terminal", {
        ...(attempt === undefined ? {} : { attempt }),
        failureCode: reasonCode,
      });
      record(
        request.signal.aborted ? "request-cancelled" : "request-failed",
        reasonCode,
        accountIdValue,
      );
      return request.signal.aborted
        ? errorResponse(499, "request_cancelled")
        : errorResponse(504, "retry_timeout");
    };
    const waitForRecovery = async (delayMs: number): Promise<boolean> => {
      const parking = request.recoveryAdmission;
      const parked = parking === undefined ? false : parking.pause();
      if (parking !== undefined && !parked) return false;
      try {
        await awaitRecovery((signal) => (options.retryDelay ?? abortableDelay)(delayMs, signal));
        if (request.signal.aborted || recoveryExpired()) return false;
        if (parked) await awaitRecovery((signal) => parking!.resume(signal));
        if (request.signal.aborted || recoveryExpired()) return false;
        return true;
      } catch {
        return false;
      }
    };

    let currentBody: ProxyRequestBody = isReplayableJsonBody(request.body)
      ? request.body
      : { ...request.body };
    let requiredAccountId: AccountId | undefined;
    let anchorSource: ResponseAnchorSource | undefined;
    let freshReplayBody: Readonly<Record<string, unknown>> | undefined;
    const canWaitForQuota =
      options.waitForQuotaReset === true &&
      (request.route === undefined || request.route === "responses") &&
      requestKind === "ordinary-generation" &&
      request.oneRunAccountId === undefined &&
      clientAnchor.kind !== "anchor";
    let staleRecoveryAttempts = 0;
    if (clientAnchor.kind === "anchor") {
      if (options.responseAnchors === undefined) {
        trace("terminal", { failureCode: "anchor-owner-unknown" });
        record("request-failed", "anchor-owner-unknown");
        return errorResponse(409, "anchor_owner_unknown");
      }
      try {
        requiredAccountId =
          (await options.responseAnchors.resolveOwner(clientAnchor.responseId)) ?? undefined;
      } catch {
        trace("terminal", { failureCode: "anchor-owner-lookup-failed" });
        record("request-failed", "anchor-owner-lookup-failed");
        return errorResponse(503, "anchor_owner_lookup_failed");
      }
      if (requiredAccountId === undefined) {
        trace("terminal", { failureCode: "anchor-owner-unknown" });
        record("request-failed", "anchor-owner-unknown");
        return errorResponse(409, "anchor_owner_unknown");
      }
      if (request.oneRunAccountId !== undefined && request.oneRunAccountId !== requiredAccountId) {
        trace("terminal", { failureCode: "anchor-account-mismatch" });
        record("request-failed", "anchor-account-mismatch", requiredAccountId);
        return errorResponse(409, "anchor_account_mismatch");
      }
      anchorSource = "client-supplied";
      if (!isReplayableJsonBody(request.body)) {
        const analysis = analyzeFreshReplayInput(request.body);
        if (analysis.eligible && analysis.hasPriorResponseEvidence) {
          freshReplayBody = withoutResponseAnchor(request.body);
        }
      }
    } else if (!isReplayableJsonBody(request.body)) {
      // WS clients can send their own connection-local anchors, but this HTTP
      // bridge must not manufacture another one after a full-input fallback.
      const prepared =
        transport === "websocket-http"
          ? null
          : continuity.prepare(request.sessionKey, request.body);
      if (
        prepared !== null &&
        (request.oneRunAccountId === undefined || request.oneRunAccountId === prepared.accountId) &&
        options.responseAnchors !== undefined
      ) {
        let durableOwner: AccountId | null = null;
        try {
          durableOwner = await options.responseAnchors.resolveOwner(prepared.responseId);
        } catch {
          durableOwner = null;
        }
        if (durableOwner === prepared.accountId) {
          currentBody = { ...prepared.anchoredBody };
          requiredAccountId = prepared.accountId;
          anchorSource = "session-injected";
          freshReplayBody = prepared.freshBody;
        } else {
          continuity.forget(request.sessionKey);
        }
      }
      if (anchorSource === undefined) freshReplayBody = request.body;
    }

    const select = async (
      required: AccountId | undefined,
      excludeAccountIds: readonly AccountId[] = [],
      quotaRecovery = false,
    ) => {
      const selected = await awaitRecovery((signal) =>
        options.selector.select({
          requestId: request.requestId,
          model,
          ...(request.sessionKey === undefined ? {} : { sessionKey: request.sessionKey }),
          ...(request.oneRunAccountId === undefined
            ? {}
            : { oneRunAccountId: request.oneRunAccountId }),
          ...(required === undefined ? {} : { requiredAccountId: required }),
          ...(excludeAccountIds.length === 0 ? {} : { excludeAccountIds }),
          ...(quotaRecovery ? { quotaRecovery: true } : {}),
          signal,
        }),
      );
      return selected !== null && !excludeAccountIds.includes(selected.accountId) ? selected : null;
    };

    const takeUnavailable = (): AccountSelectionUnavailable =>
      options.selector.takeUnavailableState?.(request.requestId) ?? {
        reasonCode:
          options.selector.takeUnavailableReason?.(request.requestId) ?? "no-account-available",
        temporary: false,
      };
    const waitForTemporarySelection = async (
      initial: AccountSelectionUnavailable,
      required: AccountId | undefined,
      excluded: readonly AccountId[] = [],
      attempt?: number,
      quotaRecovery = false,
    ): Promise<{ readonly selected: SelectedAccount | null; readonly reasonCode: string }> => {
      let state = initial;
      quotaRecovery ||= canWaitForQuota && state.quotaExhausted === true;
      while (
        (state.temporary || (canWaitForQuota && state.quotaExhausted === true)) &&
        !request.signal.aborted &&
        !recoveryExpired()
      ) {
        const remainingMs = Math.max(0, recoveryDeadline - now().getTime());
        const delayMs = Math.min(
          remainingMs,
          retryDelayMilliseconds(
            1,
            null,
            retryPolicy.retryIntervalMs,
            options.retryJitter ?? Math.random,
            maxProviderRetryAfterMs,
          ),
        );
        trace("recovery-heartbeat", {
          ...(attempt === undefined ? {} : { attempt }),
          retryDelayMs: delayMs,
          failureCode: quotaRecovery ? "pool-quota-exhausted" : "pool-temporarily-unavailable",
          ...(quotaRecovery ? { failureCategory: "rate-limit" } : {}),
        });
        if (!(await waitForRecovery(delayMs))) break;
        if (request.signal.aborted || recoveryExpired()) break;
        try {
          const available = await select(required, excluded, quotaRecovery);
          if (available !== null) return { selected: available, reasonCode: "selected" };
        } catch {
          return {
            selected: null,
            reasonCode: request.signal.aborted
              ? cancellationReason()
              : recoveryExpired()
                ? "recovery-timeout"
                : "account-selection-failed",
          };
        }
        state = takeUnavailable();
        quotaRecovery ||= canWaitForQuota && state.quotaExhausted === true;
      }
      return {
        selected: null,
        reasonCode: request.signal.aborted
          ? cancellationReason()
          : recoveryExpired()
            ? "recovery-timeout"
            : state.reasonCode,
      };
    };

    const unavailablePoolKey = `${model}\u0000${String(
      requiredAccountId ?? request.oneRunAccountId ?? "pool",
    )}`;
    let selected: SelectedAccount | null;
    let unavailableReason: string | undefined;
    try {
      const poolBackoff = unavailablePoolBackoff.get(unavailablePoolKey);
      const poolBackoffMs = Math.max(0, (poolBackoff?.until ?? 0) - now().getTime());
      if (poolBackoffMs > 0) {
        trace("account-selection", { failureCode: "pool-unavailable-backoff" });
        if (!(await waitForRecovery(poolBackoffMs))) {
          const stopped = recoveryStopResponse();
          if (stopped !== null) return stopped;
          if (request.signal.aborted) {
            const reasonCode = cancellationReason();
            trace("terminal", { failureCode: reasonCode });
            record("request-cancelled", reasonCode);
            return errorResponse(499, "request_cancelled");
          }
          trace("terminal", { failureCode: "recovery-capacity" });
          record("request-failed", "recovery-capacity");
          return errorResponse(429, "recovery_capacity");
        }
        if (request.signal.aborted) {
          const reasonCode = cancellationReason();
          trace("terminal", { failureCode: reasonCode });
          record("request-cancelled", reasonCode);
          return errorResponse(499, "request_cancelled");
        }
      }
      selected = await select(requiredAccountId);
      if (selected === null) {
        const recovery = await waitForTemporarySelection(takeUnavailable(), requiredAccountId);
        selected = recovery.selected;
        unavailableReason = recovery.reasonCode;
      }
    } catch {
      const stopped = recoveryStopResponse();
      if (stopped !== null) return stopped;
      trace("terminal", { failureCode: "account-selection-failed" });
      record("request-failed", "account-selection-failed");
      return errorResponse(503, "account_selection_failed");
    }
    if (selected === null) {
      if (request.signal.aborted) {
        const reasonCode = cancellationReason();
        trace("terminal", { failureCode: reasonCode });
        record("request-cancelled", reasonCode);
        return errorResponse(499, "request_cancelled");
      }
      if (recoveryExpired()) {
        trace("terminal", { failureCode: "recovery-timeout" });
        record("request-failed", "recovery-timeout");
        return errorResponse(504, "retry_timeout");
      }
      const previousFailures = unavailablePoolBackoff.get(unavailablePoolKey)?.failures ?? 0;
      const failures = Math.min(5, previousFailures + 1);
      const delayMs = Math.min(8_000, 500 * 2 ** (failures - 1));
      if (unavailablePoolBackoff.size >= 64 && !unavailablePoolBackoff.has(unavailablePoolKey)) {
        const oldest = unavailablePoolBackoff.keys().next().value;
        if (oldest !== undefined) unavailablePoolBackoff.delete(oldest);
      }
      unavailablePoolBackoff.set(unavailablePoolKey, {
        until: now().getTime() + delayMs,
        failures,
      });
      const reasonCode =
        unavailableReason === undefined
          ? "no-account-available"
          : `no-account-available:${unavailableReason}`.slice(0, 96);
      trace("terminal", { failureCode: reasonCode });
      record("request-failed", reasonCode);
      return {
        ...errorResponse(503, "no_account_available"),
        headers: {
          "content-type": "application/json; charset=utf-8",
          "retry-after": "1",
        },
      };
    }
    unavailablePoolBackoff.delete(unavailablePoolKey);
    if (requiredAccountId !== undefined && selected.accountId !== requiredAccountId) {
      trace("terminal", { failureCode: "anchor-account-mismatch" });
      record("request-failed", "anchor-account-mismatch", requiredAccountId);
      return errorResponse(409, "anchor_account_mismatch");
    }
    const excludedAccountIds = new Map<AccountId, "quota" | "transient" | "other">();
    const accountAttempts = new Map<AccountId, { slot: number; count: number }>();
    let retriesOnCurrentAccount = 0;
    let lastAccountId = selected.accountId;
    let sendOrdinal = 0;
    let lastSentAccountId: AccountId | undefined;
    let turnStateAccountId: AccountId | undefined;
    for (let attempt = 1; attempt <= requestRetryPolicy.maxAttempts; attempt += 1) {
      const stopped = recoveryStopResponse(attempt, lastAccountId);
      if (stopped !== null) return stopped;
      const currentSelection: SelectedAccount = selected;
      lastAccountId = currentSelection.accountId;
      const attemptBody = currentBody;
      const account = accountAttempts.get(currentSelection.accountId) ?? {
        slot: accountAttempts.size + 1,
        count: 0,
      };
      account.count += 1;
      const accountAttempt = account.count;
      accountAttempts.set(currentSelection.accountId, account);
      trace("account-selection", {
        attempt,
        accountAttempt,
        accountSlot: account.slot,
        maxAttempts: requestRetryPolicy.maxAttempts,
        maxAttemptsPerAccount: requestRetryPolicy.maxAttemptsPerAccount,
        fallback: attempt > 1 && staleRecoveryAttempts === 0,
        replay: attempt > 1 && staleRecoveryAttempts > 0,
        ...(currentSelection.routingPriority === undefined
          ? {}
          : { routingPriority: currentSelection.routingPriority }),
      });
      record(
        "account-selected",
        attempt === 1
          ? anchorSource === "session-injected"
            ? "continuity-anchor-injected"
            : "selected"
          : staleRecoveryAttempts > 0
            ? "safe-fresh-replay"
            : "pre-visible-failover",
        currentSelection.accountId,
      );
      if (request.signal.aborted) {
        const reasonCode = cancellationReason();
        trace("terminal", { attempt, failureCode: reasonCode });
        record("request-cancelled", reasonCode, currentSelection.accountId);
        return errorResponse(499, "request_cancelled");
      }

      let credential: Awaited<ReturnType<AccountCredentialPort["get"]>>;
      try {
        credential = await awaitRecovery((signal) =>
          options.credentials.get(currentSelection.accountId, { signal }),
        );
      } catch {
        credential = null;
      }
      const credentialStop = recoveryStopResponse(attempt, currentSelection.accountId);
      if (credentialStop !== null) return credentialStop;
      if (credential === null || credential.accessToken.length === 0) {
        excludedAccountIds.set(currentSelection.accountId, "other");
        const canMove =
          anchorSource === undefined ||
          (anchorSource === "session-injected" && freshReplayBody !== undefined);
        let alternate: SelectedAccount | null = null;
        if (attempt < requestRetryPolicy.maxAttempts && canMove) {
          try {
            alternate = await select(undefined, [...excludedAccountIds.keys()]);
          } catch {
            alternate = null;
          }
        }
        const selectionStop = recoveryStopResponse(attempt, currentSelection.accountId);
        if (selectionStop !== null) return selectionStop;
        if (alternate !== null) {
          trace("fallback", {
            attempt,
            fallback: staleRecoveryAttempts === 0,
            replay: staleRecoveryAttempts > 0,
            accountChanged: alternate.accountId !== currentSelection.accountId,
            failureCode: "credential-unavailable",
          });
          if (anchorSource === "session-injected" && freshReplayBody !== undefined) {
            currentBody = { ...freshReplayBody };
          }
          requiredAccountId = undefined;
          anchorSource = undefined;
          selected = alternate;
          retriesOnCurrentAccount = 0;
          continue;
        }
        trace("terminal", { attempt, failureCode: "reauth-required" });
        record("request-failed", "reauth-required", currentSelection.accountId);
        return accountAuthUnavailableResponse();
      }
      if (request.signal.aborted) {
        const reasonCode = cancellationReason();
        trace("terminal", { attempt, failureCode: reasonCode });
        record("request-cancelled", reasonCode, currentSelection.accountId);
        return errorResponse(499, "request_cancelled");
      }

      let response: ResponsesProxyResponse | null = null;
      let failureReasonCode: string | null = null;
      let providerRetryAfterMs: number | null = null;
      let failure: HttpFailure | null = null;
      const attemptStartedAt = now().getTime();
      try {
        const send = async (
          selectedCredential: NonNullable<typeof credential>,
          authRecovery: boolean,
        ) => {
          const remainingRecoveryMs = Math.max(0, recoveryDeadline - now().getTime());
          if (remainingRecoveryMs <= 0) {
            throw new DOMException("Recovery deadline exceeded", "TimeoutError");
          }
          sendOrdinal += 1;
          const switchedAccount =
            lastSentAccountId !== undefined && lastSentAccountId !== currentSelection.accountId;
          turnStateAccountId ??= currentSelection.accountId;
          const upstreamHeaders =
            turnStateAccountId !== currentSelection.accountId
              ? Object.fromEntries(
                  Object.entries(request.headers).filter(
                    ([name]) => name.toLowerCase() !== "x-codex-turn-state",
                  ),
                )
              : request.headers;
          lastSentAccountId = currentSelection.accountId;
          trace("upstream-send", {
            attempt,
            accountSlot: account.slot,
            sendOrdinal,
            accountChanged: switchedAccount,
            turnStateDropped:
              Object.keys(request.headers).some(
                (name) => name.toLowerCase() === "x-codex-turn-state",
              ) && turnStateAccountId !== currentSelection.accountId,
            fallback: attempt > 1 && staleRecoveryAttempts === 0,
            replay: authRecovery || (attempt > 1 && staleRecoveryAttempts > 0),
            ...(authRecovery ? { eventType: "credential-refresh-retry" } : {}),
          });
          record(
            "upstream-started",
            authRecovery ? "auth-refresh-retry-started" : "started",
            currentSelection.accountId,
          );
          const sendStartedAt = now().getTime();
          const result = await options.upstream.send({
            requestId: request.requestId,
            accountId: currentSelection.accountId,
            providerAccountId: selectedCredential.providerAccountId,
            accessToken: selectedCredential.accessToken,
            model,
            body: attemptBody,
            headers: upstreamHeaders,
            ...(request.route === undefined ? {} : { route: request.route }),
            ...(request.sessionKey === undefined ? {} : { sessionKey: request.sessionKey }),
            attempt,
            sendOrdinal,
            remainingRecoveryMs,
            signal: request.signal,
          });
          trace("upstream-headers", {
            attempt,
            accountSlot: account.slot,
            sendOrdinal,
            upstreamStatus: result.status,
            attemptDurationMs: Math.max(0, now().getTime() - sendStartedAt),
          });
          return result;
        };
        const inspect = async (failedResponse: ResponsesProxyResponse) => {
          const inspected = await materializeFailureResponse(failedResponse, {
            recoveryDeadline,
            now: () => now().getTime(),
            signal: request.signal,
          });
          trace("upstream-response", {
            attempt,
            upstreamStatus: inspected.response.status,
            eventType: `failure:${inspected.failureEnvelope}`,
            failureCategory: upstreamFailureCategory(
              inspected.response.status,
              inspected.failureCode,
            ),
            ...(inspected.failureParameter === undefined
              ? {}
              : { upstreamErrorParam: inspected.failureParameter }),
            ...(inspected.failureCode === null ? {} : { upstreamErrorCode: inspected.failureCode }),
            ...(inspected.failureShape === null
              ? {}
              : { upstreamFailureShape: inspected.failureShape }),
            ...safeHttp400Detail(inspected),
          });
          return inspected;
        };

        response = await send(credential, false);
        if (response.status >= 400) {
          let inspected: Awaited<ReturnType<typeof inspect>> | null = await inspect(response);
          if (inspected.response.status === 401) {
            let refreshedCredential: Awaited<ReturnType<AccountCredentialPort["get"]>> = null;
            try {
              refreshedCredential = await awaitRecovery((signal) =>
                options.credentials.get(currentSelection.accountId, {
                  forceRefresh: true,
                  signal,
                  trigger: "upstream-unauthorized",
                }),
              );
            } catch {
              refreshedCredential = null;
            }
            const refreshStop = recoveryStopResponse(attempt, currentSelection.accountId);
            if (refreshStop !== null) {
              releaseFailedResponse(inspected.response);
              return refreshStop;
            }
            if (
              refreshedCredential !== null &&
              refreshedCredential.accessToken !== credential.accessToken
            ) {
              trace("replay", {
                attempt,
                replay: true,
                failureCode: "upstream-401-token-refreshed",
              });
              releaseFailedResponse(inspected.response);
              credential = refreshedCredential;
              response = await send(credential, true);
              inspected = response.status >= 400 ? await inspect(response) : null;
            }
          }
          if (inspected !== null) {
            response = inspected.response;
            failureReasonCode = inspected.failureCode;
            providerRetryAfterMs = inspected.retryAfterMs ?? null;
          }
          if (
            inspected !== null &&
            inspected.staleAnchorFailure !== null &&
            (anchorSource !== undefined || clientAnchor.kind === "anchor")
          ) {
            if (
              anchorSource !== undefined &&
              !isReplayableJsonBody(attemptBody) &&
              !(
                anchorSource === "client-supplied" &&
                inspected.staleAnchorFailure.requiresClientFreshInput === true
              )
            ) {
              const anchoredReplayCandidate =
                freshReplayBody === undefined
                  ? attemptBody
                  : {
                      ...freshReplayBody,
                      previous_response_id: attemptBody["previous_response_id"],
                    };
              const recovery = planStaleAnchorRecovery({
                payload: anchoredReplayCandidate,
                anchorSource,
                failure: inspected.staleAnchorFailure,
                replaySafety: {
                  lifecycle: "upstream-pending",
                  barriers: [],
                  ambiguous: false,
                },
                completeFreshInputAvailable: freshReplayBody !== undefined,
                staleRecoveryAttempts,
              });
              if (recovery.eligible && attempt < requestRetryPolicy.maxAttempts) {
                trace("replay", {
                  attempt,
                  replay: true,
                  failureCode: recovery.reason,
                });
                staleRecoveryAttempts += 1;
                currentBody = { ...recovery.payload };
                if (
                  anchorSource === "session-injected" &&
                  inspected.staleAnchorFailure.requiresClientFreshInput !== true
                ) {
                  let alternate: SelectedAccount | null = null;
                  excludedAccountIds.set(currentSelection.accountId, "other");
                  try {
                    alternate = await select(undefined, [...excludedAccountIds.keys()]);
                  } catch {
                    alternate = null;
                  }
                  if (alternate !== null) selected = alternate;
                }
                requiredAccountId = undefined;
                anchorSource = undefined;
                continue;
              }
              trace("terminal", {
                attempt,
                upstreamStatus: response.status,
                ...(failureReasonCode === null ? {} : { upstreamErrorCode: failureReasonCode }),
                failureCode: recovery.reason,
              });
              record("request-failed", recovery.reason, currentSelection.accountId);
            } else {
              trace("terminal", {
                attempt,
                upstreamStatus: response.status,
                upstreamErrorCode: "previous_response_not_found",
                failureCode: "stale-anchor-retry-delegated",
              });
              record(
                "request-failed",
                upstreamFailureReason(response.status, failureReasonCode),
                currentSelection.accountId,
              );
            }
            // Codex recognizes this canonical code and retries with the full
            // request. Never expose provider detail strings or anchor values.
            return errorResponse(
              response.status,
              "previous_response_not_found",
              inspected.staleAnchorFailure.parameter,
            );
          }
        }
        const classified = classifyUpstreamFailure(
          response.status,
          failureReasonCode,
          retryAfterMilliseconds(response.headers ?? {}, now()) ?? providerRetryAfterMs,
        );
        if (classified === null && response.status >= 200 && response.status < 300) {
          const previsible = await inspectPrevisibleStream(response, {
            timeoutMs:
              options.previsibleInspectionTimeoutMs ??
              defaultPrevisibleInspectionTimeoutMs(attemptBody),
            recoveryDeadline,
            now: () => now().getTime(),
          });
          response = previsible.response;
          if (previsible.failureData !== undefined) {
            try {
              options.onSensitiveSseFailure?.({
                requestId: request.requestId,
                attempt,
                upstreamStatus: response.status,
                eventData: previsible.failureData,
              });
            } catch {
              // Forensic logging must never change the retry decision.
            }
          }
          const previsibleClassification =
            previsible.failureCode === null
              ? null
              : classifyUpstreamFailure(
                  response.status,
                  previsible.failureCode,
                  retryAfterMilliseconds(response.headers ?? {}, now()) ??
                    previsible.retryAfterMs ??
                    null,
                );
          if (previsibleClassification !== null) {
            failure = previsibleClassification;
            failureReasonCode = previsible.failureCode;
          }
          const materializedEvents =
            response.body === undefined ||
            (typeof response.body !== "string" && !(response.body instanceof Uint8Array))
              ? []
              : responseEventsFromMaterializedBody(response.body);
          const applicationFailure = materializedEvents.find(
            (event) => event.terminal === "failed" && event.failureCode !== null,
          );
          const applicationFailureClassification =
            failure !== null ||
            applicationFailure === undefined ||
            previsible.releaseReason !== null
              ? null
              : classifyUpstreamFailure(
                  response.status,
                  applicationFailure.failureCode,
                  retryAfterMilliseconds(response.headers ?? {}, now()) ??
                    previsible.retryAfterMs ??
                    null,
                );
          if (applicationFailureClassification !== null) {
            failure = applicationFailureClassification;
            failureReasonCode = applicationFailure?.failureCode ?? null;
          }
          if (failure !== null) {
            // Trace a typed terminal failure before it is replaced by retry/failover.
            trace("upstream-response", {
              attempt,
              upstreamStatus: response.status,
              ...(failureReasonCode === null ? {} : { upstreamErrorCode: failureReasonCode }),
              eventType: `failure:${previsible.failureEnvelope ?? "sse-error"}`,
              failureCategory: upstreamFailureCategory(response.status, failureReasonCode),
              ...(failure.retryAfterMs === null
                ? {}
                : { providerRetryAfterMs: failure.retryAfterMs }),
              ...(previsible.failureShape === null
                ? {}
                : { upstreamFailureShape: previsible.failureShape }),
            });
          } else {
            const responseStatus = response.status;
            const unclassifiedSseFailure =
              previsible.failureEnvelope === "sse-error" ||
              previsible.failureEnvelope === "sse-error-no-code";
            const previsibleEventType = unclassifiedSseFailure
              ? `failure:${previsible.failureEnvelope}`
              : previsible.releaseReason === null
                ? undefined
                : `previsible-release:${previsible.releaseReason}`;
            trace("upstream-response", {
              attempt,
              upstreamStatus: responseStatus,
              ...(unclassifiedSseFailure
                ? {
                    failureCategory: upstreamFailureCategory(
                      responseStatus,
                      previsible.failureCode,
                    ),
                    ...(previsible.failureParameter === undefined
                      ? {}
                      : { upstreamErrorParam: previsible.failureParameter }),
                  }
                : {}),
              ...(previsibleEventType === undefined ? {} : { eventType: previsibleEventType }),
              ...(!unclassifiedSseFailure || previsible.failureCode === null
                ? {}
                : { upstreamErrorCode: previsible.failureCode }),
              ...(!unclassifiedSseFailure || previsible.failureShape === null
                ? {}
                : { upstreamFailureShape: previsible.failureShape }),
            });
            if (options.responseMetadata !== undefined) {
              try {
                await options.responseMetadata.observe({
                  accountId: currentSelection.accountId,
                  model,
                  status: responseStatus,
                  headers: safeResponseMetadataHeaders(response.headers),
                  observedAt: now().toISOString(),
                });
              } catch {
                // Response metadata is observability and cannot replace a valid upstream response.
              }
            }
            const knownMaterializedFailure =
              materializedEvents.some((event) => event.terminal === "failed") ||
              (materializedEvents.length > 0 &&
                !materializedEvents.some((event) => event.terminal !== null));
            // HTTP 200 is not acceptance when inspection already found a failed/truncated body.
            // Healthy streams retain their existing affinity timing before downstream consumption.
            if (!unclassifiedSseFailure && !knownMaterializedFailure) {
              try {
                await options.selector.recordAccepted?.({
                  requestId: request.requestId,
                  accountId: currentSelection.accountId,
                  ...(request.sessionKey === undefined ? {} : { sessionKey: request.sessionKey }),
                  ...(request.oneRunAccountId === undefined
                    ? {}
                    : { oneRunAccountId: request.oneRunAccountId }),
                  responseStatus,
                });
              } catch {
                // Affinity is an optimization and must not replace a valid upstream response.
              }
            }
            const terminal = {
              completed: () => {
                trace("terminal", { attempt, upstreamStatus: responseStatus });
                record("request-completed", "success", currentSelection.accountId);
              },
              cancelled: () => {
                const reasonCode = cancellationReason();
                trace("terminal", { attempt, failureCode: reasonCode });
                record("request-cancelled", reasonCode, currentSelection.accountId);
              },
              interrupted: () => {
                trace("terminal", { attempt, failureCode: "stream-interrupted" });
                record("request-interrupted", "stream-interrupted", currentSelection.accountId);
              },
              failed: () => {
                try {
                  options.selector.recordFailure?.({
                    requestId: request.requestId,
                    accountId: currentSelection.accountId,
                    reason: "upstream",
                  });
                } catch {
                  // Circuit feedback cannot replace a valid upstream response.
                }
                trace("terminal", { attempt, failureCode: "stream-failed" });
                record("request-failed", "stream-failed", currentSelection.accountId);
              },
              closedBeforeTerminal: () => {
                try {
                  options.selector.recordFailure?.({
                    requestId: request.requestId,
                    accountId: currentSelection.accountId,
                    reason: "upstream",
                  });
                } catch {
                  // Circuit feedback cannot replace the response already sent downstream.
                }
                trace("terminal", { attempt, failureCode: "stream-closed-before-terminal" });
                record(
                  "request-failed",
                  "stream-closed-before-terminal",
                  currentSelection.accountId,
                );
              },
            };
            const observedOwners = new Set<string>();
            let usageRecorded = false;
            let failureTraced = unclassifiedSseFailure;
            const completeBodyForContinuity = freshReplayBody;
            const observeResponseEvent = async (event: ObservedResponseEvent) => {
              if (event.terminal === "failed" && !failureTraced) {
                failureTraced = true;
                trace("upstream-event", {
                  attempt,
                  upstreamStatus: responseStatus,
                  eventType: "failure:sse-error",
                  ...(event.failureCode === null ? {} : { upstreamErrorCode: event.failureCode }),
                });
              }
              if (
                event.responseId !== null &&
                !observedOwners.has(event.responseId) &&
                options.responseAnchors !== undefined
              ) {
                observedOwners.add(event.responseId);
                try {
                  await options.responseAnchors.recordOwner({
                    responseId: event.responseId,
                    accountId: currentSelection.accountId,
                    ...(request.sessionKey === undefined ? {} : { sessionKey: request.sessionKey }),
                  });
                } catch {
                  // A later anchored continuation fails closed if ownership was not persisted.
                }
              }
              if (!usageRecorded && event.tokenUsage !== null && options.tokenUsage !== undefined) {
                usageRecorded = true;
                try {
                  await options.tokenUsage.record({
                    requestId: requestId(request.requestId),
                    accountId: currentSelection.accountId,
                    model,
                    capturedAt: now().toISOString(),
                    ...event.tokenUsage,
                  });
                } catch {
                  // Usage persistence is observability and cannot affect a valid response.
                }
              }
              if (
                transport !== "websocket-http" &&
                event.completedOutput !== null &&
                request.sessionKey !== undefined &&
                completeBodyForContinuity !== undefined
              ) {
                if (event.responseId === null) return;
                continuity.record({
                  sessionKey: request.sessionKey,
                  accountId: currentSelection.accountId,
                  responseId: event.responseId,
                  completeRequestBody: completeBodyForContinuity,
                  responseOutput: event.completedOutput,
                });
              }
            };
            if (
              response.body === undefined ||
              typeof response.body === "string" ||
              response.body instanceof Uint8Array
            ) {
              if (response.body !== undefined) {
                let failedEventObserved = false;
                let responseEventObserved = false;
                let terminalEventObserved = false;
                for (const event of materializedEvents) {
                  responseEventObserved = true;
                  failedEventObserved ||= event.terminal === "failed";
                  terminalEventObserved ||= event.terminal !== null;
                  await observeResponseEvent(event);
                }
                if (failedEventObserved) {
                  terminal.failed();
                  return response;
                }
                if (responseEventObserved && !terminalEventObserved) {
                  terminal.closedBeforeTerminal();
                  return response;
                }
              }
              terminal.completed();
              return response;
            }
            return {
              ...response,
              body: observedStream(response.body, request.signal, terminal, observeResponseEvent),
            };
          }
        }
        if (classified === null && failure === null) {
          trace("terminal", {
            attempt,
            upstreamStatus: response.status,
            ...(failureReasonCode === null ? {} : { upstreamErrorCode: failureReasonCode }),
            failureCode: upstreamFailureReason(response.status, failureReasonCode),
          });
          record(
            "request-failed",
            upstreamFailureReason(response.status, failureReasonCode),
            currentSelection.accountId,
          );
          return response;
        }
        failure ??= classified;
      } catch (error) {
        const failedResponseStatus = response?.status;
        if (response !== null) {
          releaseFailedResponse(response, error);
          response = null;
        }
        failure = transportFailure(error, request.signal);
        trace("upstream-response", {
          attempt,
          failureCode: `transport-${failure.kind}`,
          ...(failure.kind === "timeout" && failedResponseStatus !== undefined
            ? {
                eventType:
                  failedResponseStatus >= 200 && failedResponseStatus < 300
                    ? "previsible-timeout"
                    : "upstream-timeout",
              }
            : {}),
        });
      }

      const upstreamStop = recoveryStopResponse(attempt, currentSelection.accountId);
      if (upstreamStop !== null) {
        if (response !== null) releaseFailedResponse(response);
        return upstreamStop;
      }
      if (failure === null) {
        record("request-failed", "upstream-unclassified", currentSelection.accountId);
        return response ?? errorResponse(502, "upstream_error");
      }
      if (failure.kind === "cancelled") {
        const reasonCode = cancellationReason();
        trace("terminal", { attempt, failureCode: reasonCode });
        record("request-cancelled", reasonCode, currentSelection.accountId);
        return errorResponse(499, "request_cancelled");
      }

      const canReplayOnAnotherAccount =
        anchorSource === undefined ||
        (anchorSource === "session-injected" && freshReplayBody !== undefined);
      const allowAuthenticationReplay =
        anchorSource === "session-injected" && freshReplayBody !== undefined;
      const poolRetryableFailure = [
        "empty-response",
        "network",
        "server",
        "timeout",
        "model-capacity",
        "rate-limit",
      ].includes(failure.kind);
      // A typed pre-visible overload is account-local in practice. A replay-safe
      // alternate is selected immediately; when no alternate exists, the
      // configured retry/pool intervals control the next replay. Provider
      // Retry-After remains diagnostic metadata only for overload/capacity.
      const overloadFailure =
        failureReasonCode === "server_is_overloaded" &&
        request.oneRunAccountId === undefined &&
        canReplayOnAnotherAccount;
      const overloadSameAccountRetries = overloadFailure
        ? failure.retryAfterMs !== null && failure.retryAfterMs > 0
          ? 0
          : Math.min(1, requestRetryPolicy.maxAttemptsPerAccount - 1)
        : requestRetryPolicy.maxAttemptsPerAccount - 1;
      if (failure.kind === "model-unsupported") {
        try {
          await options.selector.recordModelUnsupported?.({
            accountId: currentSelection.accountId,
            model,
            ...(failureReasonCode === null ? {} : { providerCode: failureReasonCode }),
          });
        } catch {
          // Capability feedback cannot replace the upstream outcome.
        }
      }
      let alternate: SelectedAccount | null = null;
      const preliminary = evaluateHttpFailover({
        failure,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: attempt,
        maxAttempts: requestRetryPolicy.maxAttempts,
        // Evaluate as if an alternate may exist so the handler can decide
        // whether it needs to ask the selector for one.  Passing `false`
        // here would turn every retry-next-account failure into
        // `no-alternate-account` before the selector gets a chance to choose
        // the next account.
        hasAlternateAccount: true,
        allowAuthenticationReplay,
        sameAccountRetriesUsed: retriesOnCurrentAccount,
        maxSameAccountRetries: overloadSameAccountRetries,
        retryTransientErrors: requestRetryPolicy.retryTransientErrors,
        retryCapacityErrors: requestRetryPolicy.retryCapacityErrors,
        retryTransientOnSameAccount: true,
        providerCode: failureReasonCode,
      });
      if (
        attempt < requestRetryPolicy.maxAttempts &&
        preliminary.action === "retry-next-account" &&
        canReplayOnAnotherAccount
      ) {
        try {
          excludedAccountIds.set(
            currentSelection.accountId,
            failure.kind === "quota-exhausted"
              ? "quota"
              : poolRetryableFailure
                ? "transient"
                : "other",
          );
          alternate = await select(undefined, [...excludedAccountIds.keys()]);
        } catch {
          alternate = null;
        }
      }
      const selectionStop = recoveryStopResponse(attempt, currentSelection.accountId);
      if (selectionStop !== null) {
        if (response !== null) releaseFailedResponse(response);
        return selectionStop;
      }
      const decision = evaluateHttpFailover({
        failure,
        lifecycle: "upstream-pending",
        replayBarriers: [],
        attemptsUsed: attempt,
        maxAttempts: requestRetryPolicy.maxAttempts,
        hasAlternateAccount: alternate !== null,
        allowPoolRetry: canReplayOnAnotherAccount && poolRetryableFailure,
        allowAuthenticationReplay,
        sameAccountRetriesUsed: retriesOnCurrentAccount,
        maxSameAccountRetries: overloadSameAccountRetries,
        retryTransientErrors: requestRetryPolicy.retryTransientErrors,
        retryCapacityErrors: requestRetryPolicy.retryCapacityErrors,
        retryTransientOnSameAccount: true,
        providerCode: failureReasonCode,
      });
      const quotaFeedback = recordSelectionFailure(
        options.selector,
        request.requestId,
        currentSelection.accountId,
        model,
        failureReasonCode,
        failure,
        decision,
      );
      if (canWaitForQuota && failure.kind === "quota-exhausted" && quotaFeedback !== undefined) {
        // Wait for local health publication, not for the network quota probe it schedules.
        try {
          await awaitRecovery(() => quotaFeedback);
        } catch {
          const stopped = recoveryStopResponse(attempt, currentSelection.accountId);
          if (stopped !== null) {
            if (response !== null) releaseFailedResponse(response, failure);
            return stopped;
          }
        }
      }
      const attemptDiagnostic = {
        attempt,
        accountAttempt,
        attemptDurationMs: Math.max(0, now().getTime() - attemptStartedAt),
        ...(response === null
          ? { failureCategory: "transport" as const }
          : { upstreamStatus: response.status }),
        ...(failureReasonCode === null ? {} : { upstreamErrorCode: failureReasonCode }),
        ...(failure.retryAfterMs === null ? {} : { providerRetryAfterMs: failure.retryAfterMs }),
        retryReason: decision.reason,
      };
      if (decision.action === "retry-same-account") {
        retriesOnCurrentAccount += 1;
        const delayMs = retryDelayMilliseconds(
          retriesOnCurrentAccount,
          decision.cooldownMs,
          requestRetryPolicy.retryIntervalMs,
          options.retryJitter ?? Math.random,
          maxProviderRetryAfterMs,
        );
        trace("replay", {
          ...attemptDiagnostic,
          maxAttempts: requestRetryPolicy.maxAttempts,
          maxAttemptsPerAccount: requestRetryPolicy.maxAttemptsPerAccount,
          retryDelayMs: Math.min(delayMs, Math.max(0, recoveryDeadline - now().getTime())),
          replay: true,
          failureCode:
            decision.reason === "pre-visible-model-capacity"
              ? "model-capacity-retry"
              : "transient-retry",
        });
        if (response !== null) releaseFailedResponse(response, failure);
        const remainingMs = Math.max(0, recoveryDeadline - now().getTime());
        if (remainingMs <= 0) {
          trace("terminal", { attempt, failureCode: "recovery-timeout" });
          record("request-failed", "recovery-timeout", currentSelection.accountId);
          return errorResponse(504, "retry_timeout");
        }
        if (!(await waitForRecovery(Math.min(delayMs, remainingMs)))) {
          const stopped = recoveryStopResponse(attempt, currentSelection.accountId);
          if (stopped !== null) return stopped;
          if (!request.signal.aborted) {
            trace("terminal", { attempt, failureCode: "recovery-capacity" });
            record("request-failed", "recovery-capacity", currentSelection.accountId);
            return errorResponse(429, "recovery_capacity");
          }
          const reasonCode = cancellationReason();
          trace("terminal", { attempt, failureCode: reasonCode });
          record("request-cancelled", reasonCode, currentSelection.accountId);
          return errorResponse(499, "request_cancelled");
        }
        selected = currentSelection;
        continue;
      }
      if (decision.action === "retry-next-account" && alternate !== null) {
        trace("fallback", {
          ...attemptDiagnostic,
          accountChanged: true,
          fallback: anchorSource !== "session-injected",
          replay: anchorSource === "session-injected",
          failureCode: failure.kind,
        });
        if (response !== null) releaseFailedResponse(response, failure);
        if (anchorSource === "session-injected" && freshReplayBody !== undefined) {
          currentBody = { ...freshReplayBody };
        }
        requiredAccountId = undefined;
        anchorSource = undefined;
        selected = alternate;
        retriesOnCurrentAccount = 0;
        continue;
      }
      if (
        canWaitForQuota &&
        canReplayOnAnotherAccount &&
        failure.kind === "quota-exhausted" &&
        decision.action === "stop" &&
        decision.reason === "no-alternate-account" &&
        quotaFeedback !== undefined
      ) {
        // Reopen only quota exclusions. The selector continues to enforce the
        // same pool, model, pins and independently observed account availability.
        const stillExcluded = [...excludedAccountIds]
          .filter(([, reason]) => reason !== "quota")
          .map(([id]) => id);
        let available: SelectedAccount | null = null;
        try {
          available = await select(undefined, stillExcluded, true);
          if (available === null) {
            available = (
              await waitForTemporarySelection(
                takeUnavailable(),
                undefined,
                stillExcluded,
                attempt,
                true,
              )
            ).selected;
          }
        } catch {
          // Keep the original upstream outcome if local selection fails.
        }
        const stopped = recoveryStopResponse(attempt, currentSelection.accountId);
        if (stopped !== null) {
          if (response !== null) releaseFailedResponse(response, failure);
          return stopped;
        }
        if (available !== null) {
          if (response !== null) releaseFailedResponse(response, failure);
          if (anchorSource === "session-injected" && freshReplayBody !== undefined) {
            currentBody = { ...freshReplayBody };
          }
          requiredAccountId = undefined;
          anchorSource = undefined;
          for (const [id, reason] of excludedAccountIds) {
            if (reason === "quota") excludedAccountIds.delete(id);
          }
          selected = available;
          retriesOnCurrentAccount =
            available.accountId === currentSelection.accountId
              ? requestRetryPolicy.maxAttemptsPerAccount - 1
              : 0;
          const accountChanged = available.accountId !== currentSelection.accountId;
          trace(accountChanged ? "fallback" : "replay", {
            ...attemptDiagnostic,
            accountChanged,
            ...(accountChanged ? { fallback: true } : {}),
            replay: true,
            failureCode: "quota-recovered",
          });
          continue;
        }
      }
      if (decision.action === "retry-pool") {
        const delayMs = retryDelayMilliseconds(
          Math.max(1, retriesOnCurrentAccount + 1),
          decision.cooldownMs,
          requestRetryPolicy.poolRetryIntervalMs,
          options.retryJitter ?? Math.random,
          maxProviderRetryAfterMs,
        );
        trace("replay", {
          ...attemptDiagnostic,
          maxAttempts: requestRetryPolicy.maxAttempts,
          maxAttemptsPerAccount: requestRetryPolicy.maxAttemptsPerAccount,
          retryDelayMs: Math.min(delayMs, Math.max(0, recoveryDeadline - now().getTime())),
          fallback: true,
          replay: true,
          failureCode: "pool-exhausted-retry",
        });
        if (response !== null) releaseFailedResponse(response, failure);
        const remainingMs = Math.max(0, recoveryDeadline - now().getTime());
        if (remainingMs <= 0) {
          trace("terminal", { attempt, failureCode: "recovery-timeout" });
          record("request-failed", "recovery-timeout", currentSelection.accountId);
          return errorResponse(504, "retry_timeout");
        }
        if (!(await waitForRecovery(Math.min(delayMs, remainingMs)))) {
          const stopped = recoveryStopResponse(attempt, currentSelection.accountId);
          if (stopped !== null) return stopped;
          if (!request.signal.aborted) {
            trace("terminal", { attempt, failureCode: "recovery-capacity" });
            record("request-failed", "recovery-capacity", currentSelection.accountId);
            return errorResponse(429, "recovery_capacity");
          }
          const reasonCode = cancellationReason();
          trace("terminal", { attempt, failureCode: reasonCode });
          record("request-cancelled", reasonCode, currentSelection.accountId);
          return errorResponse(499, "request_cancelled");
        }
        if (recoveryExpired()) {
          trace("terminal", { attempt, failureCode: "recovery-timeout" });
          record("request-failed", "recovery-timeout", currentSelection.accountId);
          return errorResponse(504, "retry_timeout");
        }
        if (largeReplayableRequest) {
          // Start a new transient-failure cycle, but keep quota and hard exclusions.
          // The selector still enforces account cooldowns and model eligibility.
          for (const [id, reason] of excludedAccountIds) {
            if (reason === "transient") excludedAccountIds.delete(id);
          }
        } else {
          excludedAccountIds.clear();
        }
        if (anchorSource === "session-injected" && freshReplayBody !== undefined) {
          currentBody = { ...freshReplayBody };
        }
        requiredAccountId = undefined;
        anchorSource = undefined;
        let available: SelectedAccount | null;
        try {
          available = await select(undefined, [...excludedAccountIds.keys()]);
        } catch {
          available = null;
        }
        if (available === null) {
          const recovery = await waitForTemporarySelection(
            takeUnavailable(),
            undefined,
            [...excludedAccountIds.keys()],
            attempt,
          );
          available = recovery.selected;
          if (available === null) {
            const reasonCode = recovery.reasonCode;
            trace("terminal", { attempt, failureCode: reasonCode });
            record(
              request.signal.aborted ? "request-cancelled" : "request-failed",
              reasonCode,
              currentSelection.accountId,
            );
            return request.signal.aborted
              ? errorResponse(499, "request_cancelled")
              : recoveryExpired()
                ? errorResponse(504, "retry_timeout")
                : errorResponse(503, "no_account_available");
          }
        }
        retriesOnCurrentAccount =
          available.accountId === currentSelection.accountId
            ? requestRetryPolicy.maxAttemptsPerAccount - 1
            : 0;
        selected = available;
        continue;
      }

      trace("terminal", {
        attempt,
        failureCode:
          decision.reason === "no-alternate-account" &&
          failure.kind === "quota-exhausted" &&
          !canReplayOnAnotherAccount
            ? "continuation-account-quota"
            : decision.reason,
        recoveryRemainingMs: Math.max(0, recoveryDeadline - now().getTime()),
        ...(response === null ? {} : { upstreamStatus: response.status }),
        ...(failureReasonCode === null ? {} : { upstreamErrorCode: failureReasonCode }),
      });
      record(
        "request-failed",
        response === null
          ? decision.reason
          : upstreamFailureReason(response.status, failureReasonCode),
        currentSelection.accountId,
      );
      return failure.kind === "authentication"
        ? accountAuthUnavailableResponse()
        : (response ?? terminalTransportResponse(failure));
    }

    trace("terminal", {
      attempt: requestRetryPolicy.maxAttempts,
      maxAttempts: requestRetryPolicy.maxAttempts,
      maxAttemptsPerAccount: requestRetryPolicy.maxAttemptsPerAccount,
      failureCode: "attempt-budget-exhausted",
    });
    record("request-failed", "attempt-budget-exhausted", lastAccountId);
    return errorResponse(502, "upstream_error");
  };
}
