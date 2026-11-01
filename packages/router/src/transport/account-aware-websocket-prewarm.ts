import { containsAccountScopedFile } from "../sessions/fresh-replay-continuity.js";
import { TurnStateOwnership } from "../upstream/turn-state-ownership.js";
import {
  abortableOperation,
  bestEffortSideEffect,
  withinRecoveryDeadline,
} from "../upstream/abortable-operation.js";
import { deriveSessionKey } from "../upstream/session-key.js";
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
  const sessionKey = deriveSessionKey(body["prompt_cache_key"], {});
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
      event.type === "responsesapi.websocket_metadata" ||
      event.type === "response.metadata"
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
  readonly turnStates: TurnStateOwnership;
}): Promise<"response.completed" | "response.failed"> {
  emitRouterProtocolTrace(input.trace, {
    requestId: input.upstreamRequest.requestId,
    transport: "native-prewarm",
    requestKind: "prewarm",
    phase: "replay",
    attempt: input.attempt,
    replay: true,
  });
  const upstream = await abortableOperation(
    () => input.upstreamPort.connect(input.upstreamRequest),
    input.upstreamRequest.signal,
    (late) => {
      void late.close().catch(() => undefined);
    },
  );
  try {
    await abortableOperation(() => upstream.sendText(input.payload), input.upstreamRequest.signal);
    const sequence = new NativePrewarmSequence();
    for (let eventCount = 1; eventCount <= MAX_PREWARM_EVENTS; eventCount += 1) {
      const message = await abortableOperation(
        () => upstream.receive(),
        input.upstreamRequest.signal,
      );
      if (message.kind !== "text") {
        throw new PrewarmFailure(
          message.kind === "error" ? message.code : "upstream_closed_before_terminal",
        );
      }
      const event = responseEvent(message.text);
      if (event.type === "response.metadata") {
        const metadata = JSON.parse(message.text) as {
          readonly headers?: Readonly<Record<string, string>>;
        };
        input.turnStates.rememberHeaders(metadata.headers, input.upstreamRequest.accountId);
      }
      emitRouterProtocolTrace(input.trace, {
        requestId: input.upstreamRequest.requestId,
        transport: "native-prewarm",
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
    void upstream.close().catch(() => undefined);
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
  readonly turnStateOwnership?: TurnStateOwnership;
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
  const turnStates = options.turnStateOwnership ?? new TurnStateOwnership();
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
        requestKind: "prewarm",
        phase,
        ...details,
      });
    let prewarm: ParsedPrewarm;
    try {
      prewarm = parsePrewarm(payload);
      if (prewarm.sessionKey === undefined) {
        const rawMetadata = prewarm.body["client_metadata"];
        const metadata =
          typeof rawMetadata === "object" && rawMetadata !== null && !Array.isArray(rawMetadata)
            ? (rawMetadata as Record<string, unknown>)
            : {};
        const parent = boundedString(metadata["x-codex-parent-thread-id"], 256);
        const headerSessionKey = deriveSessionKey(undefined, {
          ...downstream.upstreamHeaders,
          ...(parent === undefined ? {} : { "x-codex-parent-thread-id": parent }),
        });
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
    const configuredRetryPolicy = await options.retryPolicy?.().catch(() => undefined);
    const retryTransientErrors = configuredRetryPolicy?.retryTransientErrors ?? true;
    const maxAttempts =
      prewarm.responseAnchor === undefined &&
      downstream.oneRunAccountId === undefined &&
      !containsAccountScopedFile(prewarm.body)
        ? boundedRetrySetting(
            configuredRetryPolicy?.maxAttempts,
            DEFAULT_MAX_RETRY_ATTEMPTS,
            MAX_RETRY_ATTEMPTS,
          )
        : 1;
    const maxAttemptsPerAccount =
      prewarm.responseAnchor === undefined &&
      downstream.oneRunAccountId === undefined &&
      !containsAccountScopedFile(prewarm.body)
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

    if (prewarm.responseAnchor !== undefined) {
      if (options.responseAnchors === undefined) {
        trace("terminal", { failureCode: "anchor-owner-unknown" });
        record("request-failed", "anchor-owner-unknown");
        await closeWithFailure(downstream, "anchor_owner_unknown");
        return;
      }
      try {
        requiredAccountId =
          (await withinRecoveryDeadline(
            recoveryDeadline,
            () => now().getTime(),
            downstream.signal,
            () => options.responseAnchors!.resolveOwner(prewarm.responseAnchor!),
          )) ?? undefined;
      } catch {
        if (downstream.signal.aborted) return;
        if (recoveryExpired()) {
          await closeWithFailure(downstream, "retry_timeout");
          return;
        }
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

    const excludedAccountIds = new Set<AccountId>();
    const accountAttemptCounts = new Map<AccountId, number>();
    let retrySelection: SelectedAccount | null = null;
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
          selected = await withinRecoveryDeadline(
            recoveryDeadline,
            () => now().getTime(),
            downstream.signal,
            (signal) =>
              options.selector.select({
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
                signal,
              }),
          );
        } catch {
          selected = null;
        }
      }
      if (downstream.signal.aborted) return;
      if (recoveryExpired()) {
        await closeWithFailure(downstream, "retry_timeout");
        return;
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
        credential = await withinRecoveryDeadline(
          recoveryDeadline,
          () => now().getTime(),
          downstream.signal,
          (signal) => options.credentials.get(selected.accountId, { signal }),
        );
      } catch {
        credential = null;
      }
      if (downstream.signal.aborted) return;
      if (recoveryExpired()) {
        await closeWithFailure(downstream, "retry_timeout");
        return;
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
      try {
        const initial = preparedPayload(prewarm, selected.accountId);
        prepared = preparedPayload(
          prewarm,
          selected.accountId,
          turnStates.allows(
            { ...downstream.upstreamHeaders, ...initial.metadataHeaders },
            selected.accountId,
          ),
        );
      } catch (error) {
        const code = error instanceof PrewarmFailure ? error.code : "invalid_client_metadata";
        trace("terminal", { attempt, failureCode: code });
        record("request-failed", code, selected.accountId);
        await closeWithFailure(downstream, code);
        return;
      }
      const upstreamHeaders = turnStates.filter(
        { ...downstream.upstreamHeaders, ...prepared.metadataHeaders },
        selected.accountId,
      );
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
        onLateValue?: (value: T) => void,
      ): Promise<T> => {
        try {
          if (recoveryExpired() && !attemptSignal.aborted)
            attemptDeadlineController.abort(new PrewarmFailure(timeoutCode));
          return await abortableOperation(operation, attemptSignal, onLateValue);
        } catch (error) {
          if (attemptSignal.aborted && !downstream.signal.aborted)
            throw new PrewarmFailure(timeoutCode);
          throw error;
        }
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
          (late) => {
            void late.close().catch(() => undefined);
          },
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
          if (event.type === "response.metadata") {
            const metadata = JSON.parse(message.text) as {
              readonly headers?: Readonly<Record<string, string>>;
            };
            turnStates.rememberHeaders(metadata.headers, selected.accountId);
          }
          trace("upstream-event", {
            attempt,
            fallback: attempt > 1,
            eventType: event.type,
            ...(event.sequenceNumber === undefined ? {} : { sequenceNumber: event.sequenceNumber }),
          });
          if (event.type === "error") {
            recordSelectionFailure(options.selector, requestId, selected.accountId, "upstream");
            await closeWithFailure(downstream, "websocket_prewarm_upstream_error");
            eventForwarded = true;
            trace("terminal", {
              attempt,
              failureCode: "websocket-prewarm-upstream-error",
            });
            record("request-failed", "websocket-prewarm-upstream-error", selected.accountId);
            return;
          }
          const progression = sequence.accept(event);
          if (event.responseId !== undefined && options.responseAnchors !== undefined) {
            try {
              await awaitAttempt(
                () =>
                  options.responseAnchors!.recordOwner({
                    responseId: event.responseId!,
                    accountId: selected.accountId,
                    ...(prewarm.sessionKey === undefined ? {} : { sessionKey: prewarm.sessionKey }),
                  }),
                "upstream_state_timeout",
              );
            } catch (error) {
              if (attemptSignal.aborted) throw error;
              // Ownership failure makes a future anchored request fail closed.
            }
          }
          await downstream.sendText(message.text);
          eventForwarded = true;
          if (progression === "terminal") {
            if (event.type === "response.completed") {
              try {
                await bestEffortSideEffect(
                  () =>
                    options.selector.recordAccepted?.({
                      requestId,
                      accountId: selected.accountId,
                      ...(prewarm.sessionKey === undefined
                        ? {}
                        : { sessionKey: prewarm.sessionKey }),
                      ...(downstream.oneRunAccountId === undefined
                        ? {}
                        : { oneRunAccountId: downstream.oneRunAccountId }),
                      responseStatus: 200,
                    }),
                  downstream.signal,
                );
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
        throw attemptSignal.reason;
      } catch (error) {
        if (downstream.signal.aborted) {
          trace("terminal", { attempt, failureCode: "request-cancelled" });
          record("request-cancelled", "request-cancelled", selected.accountId);
          return;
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
            void upstream?.close().catch(() => undefined);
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
              turnStates,
            });
            if (terminal === "response.completed") {
              try {
                await bestEffortSideEffect(
                  () =>
                    options.selector.recordAccepted?.({
                      requestId,
                      accountId: selected.accountId,
                      ...(prewarm.sessionKey === undefined
                        ? {}
                        : { sessionKey: prewarm.sessionKey }),
                      ...(downstream.oneRunAccountId === undefined
                        ? {}
                        : { oneRunAccountId: downstream.oneRunAccountId }),
                      responseStatus: 200,
                    }),
                  downstream.signal,
                );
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
            await closeWithFailure(downstream, code);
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
        await closeWithFailure(downstream, code);
        return;
      } finally {
        clearTimeout(attemptDeadlineTimer);
        void upstream?.close().catch(() => undefined);
      }
    }
  };
}
