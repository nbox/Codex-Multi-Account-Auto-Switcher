import {
  boundedRecoveryTimeout,
  boundedRetryInterval,
  boundedRetrySetting,
  DEFAULT_MAX_RETRY_ATTEMPTS,
  DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  MAX_RETRY_ATTEMPTS,
  MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
  requestId as routingRequestId,
  type AccountId,
  type CircuitFailureReason,
  type RoutingEvent,
} from "@codex-switcher/core";

import {
  emitRouterProtocolTrace,
  type RouterProtocolTraceSink,
} from "../diagnostics/protocol-trace.js";
import type { LoopbackWebSocketConnection } from "../server/loopback-websocket-server.js";
import type {
  AccountCredentialPort,
  AccountSelectionPort,
  ResponseAnchorOwnershipPort,
  RoutingEventSink,
  SelectedAccount,
} from "../upstream/account-aware-responses.js";

const MAX_PREWARM_BYTES = 4 * 1024 * 1024;
const MAX_PREWARM_EVENTS = 128;
const CLIENT_METADATA_HEADERS = new Set([
  "x-codex-parent-thread-id",
  "x-codex-turn-metadata",
  // Preserve the opaque sticky-routing token during native prewarm as well;
  // dropping it here would bind the following turn to a different session.
  "x-codex-turn-state",
  "x-codex-window-id",
  "x-openai-subagent",
]);
const RESPONSES_LITE_METADATA_KEY = "ws_request_header_x_openai_internal_codex_responses_lite";

export interface AccountWebSocketUpstreamRequest {
  readonly requestId: string;
  readonly accountId: AccountId;
  readonly providerAccountId: string;
  readonly accessToken: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}

export type AccountWebSocketUpstreamMessage =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "close"; readonly code: number | null }
  | { readonly kind: "error"; readonly code: string };

export interface AccountWebSocketUpstreamConnection {
  sendText(payload: string): Promise<void>;
  receive(): Promise<AccountWebSocketUpstreamMessage>;
  close(): Promise<void>;
}

export interface AccountWebSocketUpstreamPort {
  connect(request: AccountWebSocketUpstreamRequest): Promise<AccountWebSocketUpstreamConnection>;
}

export type NativeWebSocketPrewarmHandler = (
  connection: LoopbackWebSocketConnection,
  payload: string,
  requestId: string,
) => Promise<void>;

interface ParsedPrewarm {
  readonly body: Readonly<Record<string, unknown>>;
  readonly model: string;
  readonly sessionKey: string | undefined;
  readonly responseAnchor: string | undefined;
}

class PrewarmFailure extends Error {
  public constructor(public readonly code: string) {
    super(code);
    this.name = "PrewarmFailure";
  }
}

function isRetryableBeforeVisible(error: unknown): boolean {
  if (!(error instanceof PrewarmFailure)) return true;
  return (
    error.code === "upstream_closed_before_terminal" ||
    error.code.startsWith("upstream_connect_") ||
    error.code.startsWith("upstream_receive_") ||
    error.code === "upstream_unavailable" ||
    error.code === "upstream_websocket_error"
  );
}

function prewarmRetryDelay(retryIntervalMs: number, random: () => number): number {
  const sample = random();
  const normalizedSample = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0.5;
  return Math.round(retryIntervalMs * (0.9 + normalizedSample * 0.2));
}

function abortablePrewarmDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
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

function prewarmCircuitFailure(error: unknown): CircuitFailureReason | null {
  if (!(error instanceof PrewarmFailure)) return "network";
  return error.code.startsWith("upstream_connect_") ||
    error.code.startsWith("upstream_receive_") ||
    error.code === "upstream_closed_before_terminal" ||
    error.code === "upstream_unavailable" ||
    error.code === "upstream_websocket_error"
    ? "network"
    : "upstream";
}

function recordSelectionFailure(
  selector: AccountSelectionPort,
  requestId: string,
  accountId: AccountId,
  reason: CircuitFailureReason | null,
): void {
  if (reason === null) return;
  try {
    selector.recordFailure?.({ requestId, accountId, reason });
  } catch {
    // Circuit feedback is an optimization and cannot replace a valid protocol outcome.
  }
}

function appendEvent(
  sink: RoutingEventSink | undefined,
  now: () => Date,
  input: {
    readonly requestId: string;
    readonly kind: RoutingEvent["kind"];
    readonly accountId?: AccountId;
    readonly reasonCode: string;
    readonly operationKind?: RoutingEvent["operationKind"];
  },
): void {
  if (sink === undefined) return;
  try {
    const result = sink.append({
      requestId: routingRequestId(input.requestId),
      kind: input.kind,
      ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
      occurredAt: now().toISOString(),
      reasonCode: input.reasonCode,
      ...(input.operationKind === undefined ? {} : { operationKind: input.operationKind }),
    });
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // Observability cannot replace a valid protocol result.
  }
}

function boundedString(value: unknown, maximum: number): string | undefined {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f]/u.test(value)
    ? value
    : undefined;
}

const SESSION_KEY_HEADERS = [
  "x-codex-session-id",
  "session-id",
  "session_id",
  "x-codex-conversation-id",
  "x-codex-parent-thread-id",
  "thread-id",
] as const;

function sessionKeyFromHeaders(headers: Readonly<Record<string, string>>): string | undefined {
  for (const expected of SESSION_KEY_HEADERS) {
    const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === expected);
    const value = boundedString(entry?.[1], 256);
    if (value !== undefined) return value;
  }
  return undefined;
}

function parsePrewarm(payload: string): ParsedPrewarm {
  if (Buffer.byteLength(payload, "utf8") > MAX_PREWARM_BYTES) {
    throw new PrewarmFailure("prewarm_payload_too_large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload) as unknown;
  } catch {
    throw new PrewarmFailure("invalid_prewarm");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PrewarmFailure("invalid_prewarm");
  }
  const body = parsed as Record<string, unknown>;
  if (body["type"] !== "response.create" || body["generate"] !== false) {
    throw new PrewarmFailure("invalid_prewarm");
  }
  const model = boundedString(body["model"], 256);
  if (model === undefined) throw new PrewarmFailure("invalid_model");
  const sessionKey = boundedString(body["prompt_cache_key"], 256);
  const responseAnchor =
    body["previous_response_id"] === undefined || body["previous_response_id"] === null
      ? undefined
      : boundedString(body["previous_response_id"], 512);
  if (
    Object.hasOwn(body, "previous_response_id") &&
    body["previous_response_id"] !== null &&
    responseAnchor === undefined
  ) {
    throw new PrewarmFailure("invalid_response_anchor");
  }
  return { body, model, sessionKey, responseAnchor };
}

function accountTurnMetadata(value: unknown, accountId: AccountId): string | null {
  const raw = boundedString(value, 8_192);
  if (raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return JSON.stringify({ ...(parsed as Record<string, unknown>), installation_id: accountId });
  } catch {
    return null;
  }
}

function preparedPayload(
  prewarm: ParsedPrewarm,
  accountId: AccountId,
  preserveTurnState = true,
): {
  readonly payload: string;
  readonly metadataHeaders: Readonly<Record<string, string>>;
} {
  const metadata = prewarm.body["client_metadata"];
  if (metadata === undefined) return { payload: JSON.stringify(prewarm.body), metadataHeaders: {} };
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    throw new PrewarmFailure("invalid_client_metadata");
  }
  const retained: Record<string, unknown> = {};
  const metadataHeaders: Record<string, string> = {};
  for (const [rawName, rawValue] of Object.entries(metadata)) {
    const name = rawName.toLowerCase();
    if (name === "x-codex-turn-metadata") {
      const value = accountTurnMetadata(rawValue, accountId);
      if (value !== null) {
        retained[rawName] = value;
        metadataHeaders[name] = value;
      }
      continue;
    }
    if (CLIENT_METADATA_HEADERS.has(name)) {
      if (name === "x-codex-turn-state" && !preserveTurnState) continue;
      const value = boundedString(rawValue, 8_192);
      if (value !== undefined) {
        retained[rawName] = value;
        metadataHeaders[name] = value;
      }
      continue;
    }
    if (name === RESPONSES_LITE_METADATA_KEY && (rawValue === true || rawValue === "true")) {
      retained[rawName] = rawValue;
      metadataHeaders["x-openai-internal-codex-responses-lite"] = "true";
    }
  }
  return {
    payload: JSON.stringify({ ...prewarm.body, client_metadata: retained }),
    metadataHeaders,
  };
}

function responseEvent(payload: string): {
  readonly type: string;
  readonly responseId: string | undefined;
  readonly sequenceNumber: number | undefined;
} {
  if (Buffer.byteLength(payload, "utf8") > MAX_PREWARM_BYTES) {
    throw new PrewarmFailure("upstream_event_too_large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload) as unknown;
  } catch {
    throw new PrewarmFailure("invalid_upstream_event");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PrewarmFailure("invalid_upstream_event");
  }
  const record = parsed as Record<string, unknown>;
  const type = boundedString(record["type"], 128);
  if (type === undefined) throw new PrewarmFailure("invalid_upstream_event");
  const response =
    typeof record["response"] === "object" &&
    record["response"] !== null &&
    !Array.isArray(record["response"])
      ? (record["response"] as Record<string, unknown>)
      : undefined;
  return {
    type,
    responseId: boundedString(response?.["id"], 512),
    sequenceNumber:
      typeof record["sequence_number"] === "number" &&
      Number.isSafeInteger(record["sequence_number"])
        ? record["sequence_number"]
        : undefined,
  };
}

type PrewarmSequenceResult = "metadata" | "created" | "in-progress" | "terminal";

class NativePrewarmSequence {
  #responseId: string | undefined;
  #progressed = false;
  #terminal = false;

  get responseId(): string | undefined {
    return this.#responseId;
  }

  get createdOnly(): boolean {
    return this.#responseId !== undefined && !this.#progressed && !this.#terminal;
  }

  accept(event: ReturnType<typeof responseEvent>): PrewarmSequenceResult {
    if (
      event.type.startsWith("codex.") ||
      event.type === "responsesapi.websocket_timing" ||
      event.type === "responsesapi.websocket_metadata"
    )
      return "metadata";
    if (this.#terminal) throw new PrewarmFailure("event_after_prewarm_terminal");
    if (event.type === "response.created") {
      if (
        this.#responseId !== undefined ||
        event.sequenceNumber !== 0 ||
        event.responseId === undefined
      ) {
        throw new PrewarmFailure("invalid_prewarm_sequence");
      }
      this.#responseId = event.responseId;
      return "created";
    }
    if (this.#responseId === undefined) throw new PrewarmFailure("missing_response_created");
    const expectedSequence = this.#progressed ? 2 : 1;
    if (
      event.sequenceNumber !== expectedSequence ||
      event.responseId === undefined ||
      event.responseId !== this.#responseId
    ) {
      throw new PrewarmFailure("invalid_prewarm_sequence");
    }
    if (event.type === "response.in_progress" && !this.#progressed) {
      this.#progressed = true;
      return "in-progress";
    }
    if (event.type === "response.completed" || event.type === "response.failed") {
      this.#terminal = true;
      return "terminal";
    }
    throw new PrewarmFailure("invalid_prewarm_progress");
  }
}

function errorStatus(code: string): number {
  if (code === "retry_timeout") return 504;
  if (code.endsWith("_timeout") || code === "upstream_receive_timeout") return 504;
  if (code === "recovery_capacity") return 429;
  if (code === "reauth_required") return 401;
  if (code.startsWith("anchor_")) return 409;
  if (code.startsWith("invalid_")) return 400;
  if (code === "no_account_available") return 503;
  return 502;
}

function errorPayload(code: string): string {
  return JSON.stringify({
    type: "error",
    status: errorStatus(code),
    error: {
      type: "invalid_request_error",
      code,
      message: "Request could not be completed",
    },
  });
}

function isVerifiedPrewarmMetadata(headers: Readonly<Record<string, string>>): boolean {
  const value = headers["x-codex-turn-metadata"];
  if (value === undefined) return false;
  try {
    const parsed = JSON.parse(value) as unknown;
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)["request_kind"] === "prewarm"
    );
  } catch {
    return false;
  }
}

function rewriteResponseId(payload: string, responseId: string): string {
  const parsed = JSON.parse(payload) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PrewarmFailure("invalid_upstream_event");
  }
  const root = parsed as Record<string, unknown>;
  if (
    typeof root["response"] !== "object" ||
    root["response"] === null ||
    Array.isArray(root["response"])
  ) {
    throw new PrewarmFailure("invalid_upstream_event");
  }
  return JSON.stringify({
    ...root,
    response: { ...(root["response"] as Record<string, unknown>), id: responseId },
  });
}

async function recoverCreatedOnlyPrewarm(input: {
  readonly downstream: LoopbackWebSocketConnection;
  readonly upstreamPort: AccountWebSocketUpstreamPort;
  readonly upstreamRequest: AccountWebSocketUpstreamRequest;
  readonly payload: string;
  readonly responseId: string;
  readonly trace?: RouterProtocolTraceSink;
  readonly attempt: number;
}): Promise<"response.completed" | "response.failed"> {
  emitRouterProtocolTrace(input.trace, {
    requestId: input.upstreamRequest.requestId,
    transport: "native-prewarm",
    route: "responses",
    requestKind: "prewarm",
    phase: "replay",
    attempt: input.attempt,
    replay: true,
  });
  const upstream = await input.upstreamPort.connect(input.upstreamRequest);
  try {
    await upstream.sendText(input.payload);
    const sequence = new NativePrewarmSequence();
    for (let eventCount = 1; eventCount <= MAX_PREWARM_EVENTS; eventCount += 1) {
      const message = await upstream.receive();
      if (message.kind !== "text") {
        throw new PrewarmFailure(
          message.kind === "error" ? message.code : "upstream_closed_before_terminal",
        );
      }
      const event = responseEvent(message.text);
      emitRouterProtocolTrace(input.trace, {
        requestId: input.upstreamRequest.requestId,
        transport: "native-prewarm",
        route: "responses",
        requestKind: "prewarm",
        phase: "upstream-event",
        attempt: input.attempt,
        replay: true,
        eventType: event.type,
        ...(event.sequenceNumber === undefined ? {} : { sequenceNumber: event.sequenceNumber }),
      });
      if (event.type === "error") {
        throw new PrewarmFailure("websocket-prewarm-upstream-error");
      }
      const progression = sequence.accept(event);
      if (progression === "metadata") {
        await input.downstream.sendText(message.text);
        continue;
      }
      if (progression === "created") continue;
      await input.downstream.sendText(rewriteResponseId(message.text, input.responseId));
      if (progression === "terminal") return event.type as "response.completed" | "response.failed";
    }
    throw new PrewarmFailure("prewarm_event_limit");
  } finally {
    await upstream.close().catch(() => undefined);
  }
}

async function closeWithFailure(
  connection: LoopbackWebSocketConnection,
  code: string,
): Promise<void> {
  if (connection.signal.aborted) return;
  await connection.sendText(errorPayload(code)).catch(() => undefined);
  await connection.close(1011, "upstream failure").catch(() => undefined);
}

/** Selected-account native exchange for Codex's no-generation WebSocket prewarm. */
export function createAccountAwareWebSocketPrewarmHandler(options: {
  readonly selector: AccountSelectionPort;
  readonly credentials: AccountCredentialPort;
  readonly upstream: AccountWebSocketUpstreamPort;
  readonly responseAnchors?: ResponseAnchorOwnershipPort;
  readonly events?: RoutingEventSink;
  readonly protocolTrace?: RouterProtocolTraceSink;
  readonly now?: () => Date;
  readonly retryPolicy?: () => Promise<{
    readonly retryTransientErrors?: boolean;
    readonly retryCapacityErrors?: boolean;
    readonly maxAttempts: number;
    readonly maxAttemptsPerAccount?: number;
    readonly recoveryTimeoutMs?: number;
    readonly retryIntervalMs?: number;
  }>;
  readonly retryDelay?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  readonly retryJitter?: () => number;
}): NativeWebSocketPrewarmHandler {
  const now = options.now ?? (() => new Date());
  return async (downstream, payload, requestId) => {
    const trace = (
      phase: Parameters<typeof emitRouterProtocolTrace>[1]["phase"],
      details: Omit<
        Parameters<typeof emitRouterProtocolTrace>[1],
        "requestId" | "transport" | "requestKind" | "phase"
      > = {},
    ) =>
      emitRouterProtocolTrace(options.protocolTrace, {
        requestId,
        transport: "native-prewarm",
        route: "responses",
        requestKind: "prewarm",
        phase,
        ...details,
      });
    let prewarm: ParsedPrewarm;
    try {
      prewarm = parsePrewarm(payload);
      if (prewarm.sessionKey === undefined) {
        const headerSessionKey = sessionKeyFromHeaders(downstream.upstreamHeaders);
        if (headerSessionKey !== undefined) prewarm = { ...prewarm, sessionKey: headerSessionKey };
      }
    } catch (error) {
      trace("terminal", {
        failureCode: error instanceof PrewarmFailure ? error.code : "invalid-prewarm",
      });
      await closeWithFailure(
        downstream,
        error instanceof PrewarmFailure ? error.code : "invalid_prewarm",
      );
      return;
    }
    const record = (
      kind: RoutingEvent["kind"],
      reasonCode: string,
      accountId?: AccountId,
      operationKind?: RoutingEvent["operationKind"],
    ) =>
      appendEvent(options.events, now, {
        requestId,
        kind,
        reasonCode,
        ...(accountId === undefined ? {} : { accountId }),
        ...(operationKind === undefined ? {} : { operationKind }),
      });
    trace("accepted");
    record("request-accepted", "websocket-prewarm-accepted", undefined, "service-prewarm");

    let requiredAccountId: AccountId | undefined;
    if (prewarm.responseAnchor !== undefined) {
      if (options.responseAnchors === undefined) {
        trace("terminal", { failureCode: "anchor-owner-unknown" });
        record("request-failed", "anchor-owner-unknown");
        await closeWithFailure(downstream, "anchor_owner_unknown");
        return;
      }
      try {
        requiredAccountId =
          (await options.responseAnchors.resolveOwner(prewarm.responseAnchor)) ?? undefined;
      } catch {
        trace("terminal", { failureCode: "anchor-owner-lookup-failed" });
        record("request-failed", "anchor-owner-lookup-failed");
        await closeWithFailure(downstream, "anchor_owner_lookup_failed");
        return;
      }
      if (
        requiredAccountId === undefined ||
        (downstream.oneRunAccountId !== undefined &&
          downstream.oneRunAccountId !== requiredAccountId)
      ) {
        trace("terminal", {
          failureCode:
            requiredAccountId === undefined ? "anchor-owner-unknown" : "anchor-account-mismatch",
        });
        record("request-failed", "anchor-account-mismatch", requiredAccountId);
        await closeWithFailure(
          downstream,
          requiredAccountId === undefined ? "anchor_owner_unknown" : "anchor_account_mismatch",
        );
        return;
      }
    }

    const configuredRetryPolicy = await options.retryPolicy?.().catch(() => undefined);
    const retryTransientErrors = configuredRetryPolicy?.retryTransientErrors ?? true;
    const maxAttempts =
      requiredAccountId === undefined && downstream.oneRunAccountId === undefined
        ? boundedRetrySetting(
            configuredRetryPolicy?.maxAttempts,
            DEFAULT_MAX_RETRY_ATTEMPTS,
            MAX_RETRY_ATTEMPTS,
          )
        : 1;
    const maxAttemptsPerAccount =
      requiredAccountId === undefined && downstream.oneRunAccountId === undefined
        ? boundedRetrySetting(
            configuredRetryPolicy?.maxAttemptsPerAccount,
            DEFAULT_MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
            MAX_RETRY_ATTEMPTS_PER_ACCOUNT,
          )
        : 1;
    const retryIntervalMs = boundedRetryInterval(configuredRetryPolicy?.retryIntervalMs);
    const recoveryDeadline =
      now().getTime() + boundedRecoveryTimeout(configuredRetryPolicy?.recoveryTimeoutMs);
    const recoveryExpired = () => now().getTime() >= recoveryDeadline;
    const waitForRecovery = async (delayMs: number): Promise<boolean> => {
      const parking = downstream.recoveryAdmission;
      const parked = parking === undefined ? false : parking.pause();
      if (parking !== undefined && !parked) return false;
      try {
        await (options.retryDelay ?? abortablePrewarmDelay)(delayMs, downstream.signal);
        if (downstream.signal.aborted) return false;
        if (parked) await parking!.resume();
        return true;
      } catch {
        return false;
      }
    };
    const excludedAccountIds = new Set<AccountId>();
    const accountAttemptCounts = new Map<AccountId, number>();
    let retrySelection: SelectedAccount | null = null;
    let turnStateAccountId: AccountId | undefined;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (recoveryExpired()) {
        trace("terminal", { attempt, failureCode: "recovery-timeout" });
        record("request-failed", "recovery-timeout");
        await closeWithFailure(downstream, "retry_timeout");
        return;
      }
      let selected: SelectedAccount | null = null;
      if (retrySelection !== null) {
        selected = retrySelection;
        retrySelection = null;
      } else {
        try {
          selected = await options.selector.select({
            requestId,
            model: prewarm.model,
            ...(prewarm.sessionKey === undefined ? {} : { sessionKey: prewarm.sessionKey }),
            ...(downstream.oneRunAccountId === undefined
              ? {}
              : { oneRunAccountId: downstream.oneRunAccountId }),
            ...(requiredAccountId === undefined ? {} : { requiredAccountId }),
            ...(excludedAccountIds.size === 0
              ? {}
              : { excludeAccountIds: [...excludedAccountIds] }),
            signal: downstream.signal,
          });
        } catch {
          selected = null;
        }
      }
      if (
        selected === null ||
        excludedAccountIds.has(selected.accountId) ||
        (requiredAccountId !== undefined && selected.accountId !== requiredAccountId)
      ) {
        trace("terminal", {
          attempt,
          failureCode: "no-account-available",
        });
        record("request-failed", "no-account-available", requiredAccountId);
        await closeWithFailure(downstream, "no_account_available");
        return;
      }
      const accountAttempt = (accountAttemptCounts.get(selected.accountId) ?? 0) + 1;
      accountAttemptCounts.set(selected.accountId, accountAttempt);
      retrySelection = null;
      trace("account-selection", {
        attempt,
        accountAttempt,
        maxAttempts,
        maxAttemptsPerAccount,
        fallback: attempt > 1,
        ...(selected.routingPriority === undefined
          ? {}
          : { routingPriority: selected.routingPriority }),
      });
      record(
        "account-selected",
        attempt === 1 ? "websocket-prewarm-selected" : "websocket-prewarm-retry",
        selected.accountId,
      );

      let credential: Awaited<ReturnType<AccountCredentialPort["get"]>>;
      try {
        credential = await options.credentials.get(selected.accountId);
      } catch {
        credential = null;
      }
      if (credential === null || credential.accessToken.length === 0) {
        excludedAccountIds.add(selected.accountId);
        if (attempt < maxAttempts) continue;
        trace("terminal", { attempt, failureCode: "reauth-required" });
        record("request-failed", "reauth-required", selected.accountId);
        await closeWithFailure(downstream, "reauth_required");
        return;
      }

      let prepared: ReturnType<typeof preparedPayload>;
      turnStateAccountId ??= selected.accountId;
      try {
        prepared = preparedPayload(
          prewarm,
          selected.accountId,
          turnStateAccountId === selected.accountId,
        );
      } catch (error) {
        const code = error instanceof PrewarmFailure ? error.code : "invalid_client_metadata";
        trace("terminal", { attempt, failureCode: code });
        record("request-failed", code, selected.accountId);
        await closeWithFailure(downstream, code);
        return;
      }
      const upstreamHeaders =
        turnStateAccountId !== selected.accountId
          ? Object.fromEntries(
              Object.entries({ ...downstream.upstreamHeaders, ...prepared.metadataHeaders }).filter(
                ([name]) => name.toLowerCase() !== "x-codex-turn-state",
              ),
            )
          : { ...downstream.upstreamHeaders, ...prepared.metadataHeaders };
      const upstreamRequest: AccountWebSocketUpstreamRequest = {
        requestId,
        accountId: selected.accountId,
        providerAccountId: credential.providerAccountId,
        accessToken: credential.accessToken,
        headers: upstreamHeaders,
        signal: downstream.signal,
      };
      const attemptDeadlineController = new AbortController();
      const attemptSignal = AbortSignal.any([downstream.signal, attemptDeadlineController.signal]);
      const remainingAttemptMs = Math.max(1, recoveryDeadline - now().getTime());
      const attemptDeadlineTimer = setTimeout(
        () => attemptDeadlineController.abort(new PrewarmFailure("upstream_receive_timeout")),
        remainingAttemptMs,
      );
      attemptDeadlineTimer.unref?.();
      const boundedUpstreamRequest = { ...upstreamRequest, signal: attemptSignal };
      const awaitAttempt = async <T>(
        operation: () => Promise<T>,
        timeoutCode: string,
      ): Promise<T> => {
        if (attemptSignal.aborted) throw new PrewarmFailure(timeoutCode);
        return new Promise<T>((resolve, reject) => {
          let settled = false;
          const onAbort = () => {
            if (settled) return;
            settled = true;
            attemptSignal.removeEventListener("abort", onAbort);
            reject(
              downstream.signal.aborted
                ? new DOMException("Request cancelled", "AbortError")
                : new PrewarmFailure(timeoutCode),
            );
          };
          attemptSignal.addEventListener("abort", onAbort, { once: true });
          operation().then(
            (value) => {
              if (settled) return;
              settled = true;
              attemptSignal.removeEventListener("abort", onAbort);
              resolve(value);
            },
            (error) => {
              if (settled) return;
              settled = true;
              attemptSignal.removeEventListener("abort", onAbort);
              reject(
                error instanceof Error ? error : new Error("Upstream prewarm operation failed"),
              );
            },
          );
        });
      };
      let upstream: AccountWebSocketUpstreamConnection | undefined;
      let eventCount = 0;
      const sequence = new NativePrewarmSequence();
      let eventForwarded = false;
      try {
        trace("upstream-connect", {
          attempt,
          fallback: attempt > 1,
        });
        record("upstream-started", "websocket-prewarm-started", selected.accountId);
        upstream = await awaitAttempt(
          () => options.upstream.connect(boundedUpstreamRequest),
          "upstream_connect_timeout",
        );
        trace("upstream-send", {
          attempt,
          fallback: attempt > 1,
        });
        await awaitAttempt(() => upstream!.sendText(prepared.payload), "upstream_send_timeout");
        while (!attemptSignal.aborted) {
          eventCount += 1;
          if (eventCount > MAX_PREWARM_EVENTS) {
            throw new PrewarmFailure("prewarm_event_limit");
          }
          const message = await awaitAttempt(() => upstream!.receive(), "upstream_receive_timeout");
          if (message.kind !== "text") {
            throw new PrewarmFailure(
              message.kind === "error" ? message.code : "upstream_closed_before_terminal",
            );
          }
          const event = responseEvent(message.text);
          trace("upstream-event", {
            attempt,
            fallback: attempt > 1,
            eventType: event.type,
            ...(event.sequenceNumber === undefined ? {} : { sequenceNumber: event.sequenceNumber }),
          });
          if (event.type === "error") {
            recordSelectionFailure(options.selector, requestId, selected.accountId, "upstream");
            await downstream.sendText(message.text);
            eventForwarded = true;
            trace("terminal", {
              attempt,
              failureCode: "websocket-prewarm-upstream-error",
            });
            record("request-failed", "websocket-prewarm-upstream-error", selected.accountId);
            await downstream.close(1011, "upstream error");
            return;
          }
          const progression = sequence.accept(event);
          if (event.responseId !== undefined && options.responseAnchors !== undefined) {
            await options.responseAnchors
              .recordOwner({
                responseId: event.responseId,
                accountId: selected.accountId,
                ...(prewarm.sessionKey === undefined ? {} : { sessionKey: prewarm.sessionKey }),
              })
              .catch(() => undefined);
          }
          await downstream.sendText(message.text);
          eventForwarded = true;
          if (progression === "terminal") {
            if (event.type === "response.completed") {
              try {
                await options.selector.recordAccepted?.({
                  requestId,
                  accountId: selected.accountId,
                  ...(prewarm.sessionKey === undefined ? {} : { sessionKey: prewarm.sessionKey }),
                  ...(downstream.oneRunAccountId === undefined
                    ? {}
                    : { oneRunAccountId: downstream.oneRunAccountId }),
                  responseStatus: 200,
                });
              } catch {
                // Affinity is an optimization and cannot replace a valid terminal event.
              }
            } else {
              recordSelectionFailure(options.selector, requestId, selected.accountId, "upstream");
            }
            trace("terminal", {
              attempt,
              ...(event.type === "response.completed"
                ? {}
                : { failureCode: "websocket-prewarm-failed" }),
            });
            record(
              event.type === "response.completed" ? "request-completed" : "request-failed",
              event.type === "response.completed"
                ? "websocket-prewarm-completed"
                : "websocket-prewarm-failed",
              selected.accountId,
            );
            return;
          }
        }
        trace("terminal", { attempt, failureCode: "request-cancelled" });
        record("request-cancelled", "request-cancelled", selected.accountId);
        return;
      } catch (error) {
        if (downstream.signal.aborted) {
          trace("terminal", { attempt, failureCode: "request-cancelled" });
          record("request-cancelled", "request-cancelled", selected.accountId);
          return;
        }
        if (attemptDeadlineController.signal.aborted && !downstream.signal.aborted) {
          error = new PrewarmFailure("upstream_receive_timeout");
        }
        if (
          retryTransientErrors &&
          !eventForwarded &&
          attempt < maxAttempts &&
          isRetryableBeforeVisible(error)
        ) {
          const canRetryCurrentAccount = accountAttempt < maxAttemptsPerAccount;
          if (canRetryCurrentAccount) retrySelection = selected;
          else {
            recordSelectionFailure(
              options.selector,
              requestId,
              selected.accountId,
              prewarmCircuitFailure(error),
            );
            excludedAccountIds.add(selected.accountId);
          }
          const delayMs = prewarmRetryDelay(retryIntervalMs, options.retryJitter ?? Math.random);
          trace("fallback", {
            attempt,
            accountAttempt,
            maxAttempts,
            maxAttemptsPerAccount,
            retryDelayMs: delayMs,
            retryReason: canRetryCurrentAccount
              ? "pre-visible-transient-failure"
              : "account-attempt-budget-exhausted",
            fallback: true,
            failureCode: error instanceof PrewarmFailure ? error.code : "upstream-unavailable",
          });
          const remainingMs = Math.max(0, recoveryDeadline - now().getTime());
          if (remainingMs <= 0) {
            trace("terminal", { attempt, failureCode: "recovery-timeout" });
            record("request-failed", "recovery-timeout", selected.accountId);
            await closeWithFailure(downstream, "retry_timeout");
            return;
          }
          if (!(await waitForRecovery(Math.min(delayMs, remainingMs)))) {
            if (!downstream.signal.aborted) {
              trace("terminal", { attempt, failureCode: "recovery-capacity" });
              record("request-failed", "recovery-capacity", selected.accountId);
              await closeWithFailure(downstream, "recovery_capacity");
              return;
            }
            trace("terminal", { attempt, failureCode: "request-cancelled" });
            record("request-cancelled", "request-cancelled", selected.accountId);
            return;
          }
          continue;
        }
        const recoverResponseId = sequence.responseId;
        const canRecoverCreatedOnly =
          retryTransientErrors &&
          attempt < maxAttempts &&
          !recoveryExpired() &&
          sequence.createdOnly &&
          recoverResponseId !== undefined &&
          isVerifiedPrewarmMetadata(prepared.metadataHeaders) &&
          isRetryableBeforeVisible(error);
        if (canRecoverCreatedOnly) {
          try {
            await upstream?.close().catch(() => undefined);
            upstream = undefined;
            record("upstream-started", "websocket-prewarm-replay-started", selected.accountId);
            const terminal = await recoverCreatedOnlyPrewarm({
              downstream,
              upstreamPort: options.upstream,
              upstreamRequest: boundedUpstreamRequest,
              payload: prepared.payload,
              responseId: recoverResponseId,
              ...(options.protocolTrace === undefined ? {} : { trace: options.protocolTrace }),
              attempt: attempt + 1,
            });
            if (terminal === "response.completed") {
              try {
                await options.selector.recordAccepted?.({
                  requestId,
                  accountId: selected.accountId,
                  ...(prewarm.sessionKey === undefined ? {} : { sessionKey: prewarm.sessionKey }),
                  ...(downstream.oneRunAccountId === undefined
                    ? {}
                    : { oneRunAccountId: downstream.oneRunAccountId }),
                  responseStatus: 200,
                });
              } catch {
                // Affinity is an optimization and cannot replace a valid terminal event.
              }
            } else {
              recordSelectionFailure(options.selector, requestId, selected.accountId, "upstream");
            }
            trace("terminal", {
              attempt: attempt + 1,
              replay: true,
              ...(terminal === "response.completed"
                ? {}
                : { failureCode: "websocket-prewarm-failed" }),
            });
            record(
              terminal === "response.completed" ? "request-completed" : "request-failed",
              terminal === "response.completed"
                ? "websocket-prewarm-recovered"
                : "websocket-prewarm-failed",
              selected.accountId,
            );
            return;
          } catch (replayError) {
            recordSelectionFailure(
              options.selector,
              requestId,
              selected.accountId,
              prewarmCircuitFailure(replayError),
            );
            const code =
              replayError instanceof PrewarmFailure
                ? replayError.code
                : "websocket-prewarm-replay-failed";
            trace("terminal", {
              attempt: attempt + 1,
              replay: true,
              failureCode: code,
            });
            record("request-failed", code, selected.accountId);
            await downstream.close(1011, "prewarm replay failed").catch(() => undefined);
            return;
          }
        }
        recordSelectionFailure(
          options.selector,
          requestId,
          selected.accountId,
          prewarmCircuitFailure(error),
        );
        const code = error instanceof PrewarmFailure ? error.code : "upstream_unavailable";
        trace("terminal", {
          attempt,
          fallback: attempt > 1,
          failureCode: code,
        });
        record("request-failed", code, selected.accountId);
        if (sequence.responseId !== undefined)
          await downstream.close(1011, "upstream failure").catch(() => undefined);
        else await closeWithFailure(downstream, code);
        return;
      } finally {
        clearTimeout(attemptDeadlineTimer);
        await upstream?.close().catch(() => undefined);
      }
    }
  };
}
