import {
  boundedRecoveryTimeout,
  boundedRetryInterval,
  boundedRetrySetting,
  classifyUpstreamFailure,
  isProviderRetryAfterDiagnosticOnly,
  DEFAULT_MAX_RETRY_ATTEMPTS,
  MAX_RETRY_ATTEMPTS,
  MAX_PROVIDER_RETRY_AFTER_MS,
  MAX_LONG_RECOVERY_RETRY_AFTER_MS,
  parseRetryAfterBodyMs,
  parseRetryAfterHeaderMs,
  requestId,
  type AccountId,
  type HttpFailure,
  type RoutingEvent,
} from "@codex-switcher/core";

import { isReplayableJsonBody } from "../body/replayable-json-body.js";
import {
  emitRouterProtocolTrace,
  type RouterProtocolTraceSink,
} from "../diagnostics/protocol-trace.js";
import { codexUnaryRouteById, type CodexUnaryRouteId } from "../protocol/codex-unary-route.js";
import type {
  ProxyBody,
  ProxyRequestBody,
  ResponsesProxyResponse,
  UnaryProxyRequest,
} from "../server/loopback-proxy-server.js";
import type {
  AccountCredentialPort,
  AccountResponseMetadataSink,
  AccountSelectionPort,
  RoutingEventSink,
  SelectedAccount,
} from "./account-aware-responses.js";
import { isSafeUpstreamResponseHeader } from "./response-headers.js";

const MAX_FAILURE_BODY_BYTES = 256 * 1024;
const MAX_MODEL_BYTES = 256;
function abortableDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(finish, milliseconds);
    timer.unref?.();
    const abort = () => finish(new Error("aborted"));
    function finish(error?: Error) {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error === undefined) resolve();
      else reject(error);
    }
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

function transientReplayEligible(failure: HttpFailure): boolean {
  return (
    failure.kind === "server" ||
    failure.kind === "timeout" ||
    failure.kind === "network" ||
    failure.kind === "empty-response" ||
    failure.kind === "model-capacity"
  );
}

export interface AccountUnaryUpstreamRequest {
  readonly requestId: string;
  readonly route: CodexUnaryRouteId;
  readonly accountId: AccountId;
  readonly providerAccountId: string;
  readonly accessToken: string;
  readonly model: string;
  readonly body: ProxyRequestBody;
  readonly headers: Readonly<Record<string, string>>;
  readonly sessionKey?: string;
  readonly signal: AbortSignal;
}

export interface AccountUnaryUpstreamPort {
  send(request: AccountUnaryUpstreamRequest): Promise<ResponsesProxyResponse>;
}

function errorResponse(status: number, code: string): ResponsesProxyResponse {
  return {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ error: { code, message: "Request could not be completed" } }),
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

function requestedModel(body: ProxyRequestBody): string | null {
  const value = isReplayableJsonBody(body) ? body.metadata.model : body["model"];
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 && Buffer.byteLength(normalized, "utf8") <= MAX_MODEL_BYTES
    ? normalized
    : null;
}

function appendEvent(
  sink: RoutingEventSink | undefined,
  now: () => Date,
  input: {
    readonly requestId: string;
    readonly kind: RoutingEvent["kind"];
    readonly accountId?: AccountId;
    readonly reasonCode?: string;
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
    });
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // Diagnostics must never replace a valid proxy result.
  }
}

function safeResponseMetadataHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(headers ?? {})
      .map(([name, value]) => [name.trim().toLowerCase(), value] as const)
      .filter(([name, value]) => isSafeUpstreamResponseHeader(name) && value.length <= 8_192),
  );
}

function providerCode(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const root = parsed as Record<string, unknown>;
    const response =
      typeof root["response"] === "object" &&
      root["response"] !== null &&
      !Array.isArray(root["response"])
        ? (root["response"] as Record<string, unknown>)
        : null;
    const error =
      typeof root["error"] === "object" && root["error"] !== null && !Array.isArray(root["error"])
        ? (root["error"] as Record<string, unknown>)
        : response !== null &&
            typeof response["error"] === "object" &&
            response["error"] !== null &&
            !Array.isArray(response["error"])
          ? (response["error"] as Record<string, unknown>)
          : root;
    for (const value of [error["code"], error["type"], root["code"], root["type"]]) {
      if (typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value.trim())) {
        return value.trim().toLowerCase();
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function bodyText(body: ProxyBody | undefined): Promise<string | null> {
  if (body === undefined) return "";
  if (typeof body === "string") {
    return Buffer.byteLength(body, "utf8") <= MAX_FAILURE_BODY_BYTES ? body : null;
  }
  if (body instanceof Uint8Array) {
    return body.byteLength <= MAX_FAILURE_BODY_BYTES ? new TextDecoder().decode(body) : null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const append = (value: Uint8Array | string): boolean => {
    const chunk = typeof value === "string" ? new TextEncoder().encode(value) : value;
    total += chunk.byteLength;
    if (total > MAX_FAILURE_BODY_BYTES) return false;
    chunks.push(chunk);
    return true;
  };
  if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        if (!append(next.value)) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    const iterator = (body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]();
    while (true) {
      const next = await iterator.next();
      if (next.done) break;
      if (!append(next.value)) {
        await Promise.resolve(iterator.return?.()).catch(() => undefined);
        return null;
      }
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function* observedUnaryBody(
  body: Exclude<ProxyBody, string | Uint8Array>,
  signal: AbortSignal,
  terminal: {
    readonly completed: () => void | Promise<void>;
    readonly cancelled: () => void | Promise<void>;
    readonly interrupted: () => void | Promise<void>;
  },
): AsyncGenerator<Uint8Array | string> {
  let completed = false;
  try {
    if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
      const reader = (body as ReadableStream<Uint8Array>).getReader();
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          yield next.value;
        }
      } finally {
        if (signal.aborted) await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } else {
      yield* body as AsyncIterable<Uint8Array | string>;
    }
    completed = true;
  } finally {
    if (completed) await terminal.completed();
    else if (signal.aborted) await terminal.cancelled();
    else await terminal.interrupted();
  }
}

async function inspectFailure(response: ResponsesProxyResponse): Promise<{
  readonly response: ResponsesProxyResponse;
  readonly providerCode: string | null;
  readonly failure: HttpFailure;
}> {
  const text = await bodyText(response.body);
  const headers = new Headers(response.headers);
  const now = Date.now();
  const retryAfterMs =
    parseRetryAfterHeaderMs(headers, now) ??
    (text === null ? null : parseRetryAfterBodyMs(text, now));
  const code = text === null ? null : providerCode(text);
  const failure = classifyUpstreamFailure(response.status, code, retryAfterMs) ?? {
    kind: "unknown" as const,
    status: response.status,
    retryAfterMs,
  };
  return {
    response:
      text === null
        ? errorResponse(response.status, "upstream_error")
        : { ...response, body: text },
    providerCode: code,
    failure,
  };
}

function failoverEligible(failure: HttpFailure): boolean {
  return (
    failure.kind === "authentication" ||
    failure.kind === "rate-limit" ||
    failure.kind === "quota-exhausted" ||
    failure.kind === "model-unsupported"
  );
}

function recordRejectedAccount(
  selector: AccountSelectionPort,
  request: UnaryProxyRequest,
  selected: SelectedAccount,
  model: string,
  failure: HttpFailure,
  code: string | null,
): void {
  if (failure.kind === "rate-limit" || failure.kind === "quota-exhausted") {
    try {
      selector.recordFailure?.({
        requestId: request.requestId,
        accountId: selected.accountId,
        reason: "rate-limit",
        ...(failure.retryAfterMs === null ? {} : { cooldownMs: failure.retryAfterMs }),
      });
      const result = selector.recordQuotaFailure?.({
        requestId: request.requestId,
        accountId: selected.accountId,
        model,
        kind: failure.kind,
        ...(code === null ? {} : { providerCode: code }),
        ...(failure.retryAfterMs === null ? {} : { cooldownMs: failure.retryAfterMs }),
      });
      void Promise.resolve(result).catch(() => undefined);
    } catch {
      // Health feedback cannot replace the upstream result.
    }
  }
  if (failure.kind === "model-unsupported") {
    try {
      const result = selector.recordModelUnsupported?.({
        accountId: selected.accountId,
        model,
        ...(code === null ? {} : { providerCode: code }),
      });
      void Promise.resolve(result).catch(() => undefined);
    } catch {
      // Capability feedback cannot replace the upstream result.
    }
  }
}

/**
 * Routes bounded unary Codex operations through the selected subscription.
 *
 * A unary request is replayed only after an explicit account-scoped rejection
 * (401/403, quota/rate limit, or unsupported model). Transport errors and 5xx
 * responses are deliberately not replayed because the provider may already
 * have accepted a non-idempotent operation such as image generation.
 */
export function createAccountAwareUnaryHandler(options: {
  readonly selector: AccountSelectionPort;
  readonly credentials: AccountCredentialPort;
  readonly upstream: AccountUnaryUpstreamPort;
  readonly events?: RoutingEventSink;
  readonly responseMetadata?: AccountResponseMetadataSink;
  readonly protocolTrace?: RouterProtocolTraceSink;
  readonly now?: () => Date;
  readonly retryPolicy?: () => Promise<{
    readonly maxAttempts: number;
    readonly recoveryTimeoutMs?: number;
    readonly retryIntervalMs?: number;
    readonly poolRetryIntervalMs?: number;
    readonly retryTransientErrors?: boolean;
    readonly retryCapacityErrors?: boolean;
  }>;
  readonly retryDelay?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}): (request: UnaryProxyRequest) => Promise<ResponsesProxyResponse> {
  const now = options.now ?? (() => new Date());
  return async (request) => {
    const route = codexUnaryRouteById(request.route);
    const model = requestedModel(request.body);
    if (model === null) return errorResponse(400, "invalid_model");
    const trace = (
      phase: Parameters<typeof emitRouterProtocolTrace>[1]["phase"],
      details: Omit<
        Parameters<typeof emitRouterProtocolTrace>[1],
        "requestId" | "transport" | "requestKind" | "phase"
      > = {},
    ) =>
      emitRouterProtocolTrace(options.protocolTrace, {
        requestId: request.requestId,
        transport: "http",
        route: request.route,
        requestKind: request.requestKind,
        phase,
        ...details,
      });
    const record = (kind: RoutingEvent["kind"], reasonCode: string, accountId?: AccountId) =>
      appendEvent(options.events, now, {
        requestId: request.requestId,
        kind,
        reasonCode,
        ...(accountId === undefined ? {} : { accountId }),
      });
    const successfulResponse = async (
      response: ResponsesProxyResponse,
      selected: SelectedAccount,
      attempt: number,
    ): Promise<ResponsesProxyResponse> => {
      trace("upstream-response", { attempt, upstreamStatus: response.status });
      try {
        await options.responseMetadata?.observe({
          accountId: selected.accountId,
          model,
          status: response.status,
          headers: safeResponseMetadataHeaders(response.headers),
          observedAt: now().toISOString(),
        });
      } catch {
        // Response metadata is best-effort and cannot replace a valid response.
      }
      const terminal = {
        completed: async () => {
          try {
            await options.selector.recordAccepted?.({
              requestId: request.requestId,
              accountId: selected.accountId,
              ...(request.sessionKey === undefined ? {} : { sessionKey: request.sessionKey }),
              ...(request.oneRunAccountId === undefined
                ? {}
                : { oneRunAccountId: request.oneRunAccountId }),
              responseStatus: response.status,
            });
          } catch {
            // Affinity and circuit recovery are best-effort.
          }
          trace("terminal", { attempt, upstreamStatus: response.status });
          record("request-completed", "success", selected.accountId);
        },
        cancelled: () => {
          trace("terminal", { attempt, failureCode: "request-cancelled" });
          record("request-cancelled", "request-cancelled", selected.accountId);
        },
        interrupted: () => {
          trace("terminal", { attempt, failureCode: "response-body-interrupted" });
          record("request-interrupted", "response-body-interrupted", selected.accountId);
        },
      };
      if (
        response.body === undefined ||
        typeof response.body === "string" ||
        response.body instanceof Uint8Array
      ) {
        await terminal.completed();
        return response;
      }
      return {
        ...response,
        body: observedUnaryBody(response.body, request.signal, terminal),
      };
    };
    trace("accepted");
    record("request-accepted", request.route);
    if (request.signal.aborted) {
      trace("terminal", { failureCode: "request-cancelled" });
      record("request-cancelled", "request-cancelled");
      return errorResponse(499, "request_cancelled");
    }
    const configured = await options.retryPolicy?.().catch(() => undefined);
    const maxAttempts = boundedRetrySetting(
      configured?.maxAttempts,
      DEFAULT_MAX_RETRY_ATTEMPTS,
      MAX_RETRY_ATTEMPTS,
    );
    const retryIntervalMs = boundedRetryInterval(configured?.retryIntervalMs);
    const recoveryTimeoutMs = boundedRecoveryTimeout(configured?.recoveryTimeoutMs);
    const recoveryDeadline = Date.now() + recoveryTimeoutMs;
    const maxProviderRetryAfterMs =
      recoveryTimeoutMs > 30 * 60_000
        ? MAX_LONG_RECOVERY_RETRY_AFTER_MS
        : MAX_PROVIDER_RETRY_AFTER_MS;
    const waitForRecovery = async (delayMs: number): Promise<boolean> => {
      const parking = request.recoveryAdmission;
      const parked = parking === undefined ? false : parking.pause();
      if (parking !== undefined && !parked) return false;
      try {
        await (options.retryDelay ?? abortableDelay)(delayMs, request.signal);
        if (request.signal.aborted) return false;
        if (parked) await parking!.resume();
        return true;
      } catch {
        return false;
      }
    };
    const replayTransient = async (
      attempt: number,
      selected: SelectedAccount,
      failure: HttpFailure | null,
      providerCode: string | null = null,
    ): Promise<boolean> => {
      if (route.replayPolicy !== "bounded-transient" || attempt >= maxAttempts) return false;
      if (
        (failure?.kind === "model-capacity"
          ? configured?.retryCapacityErrors
          : configured?.retryTransientErrors) === false
      ) {
        return false;
      }
      const remainingMs = recoveryDeadline - Date.now();
      if (remainingMs <= 0) return false;
      const providerRetryAfterMs = failure?.retryAfterMs ?? 0;
      const retryAfterMs =
        failure !== null && isProviderRetryAfterDiagnosticOnly(failure, providerCode)
          ? 0
          : providerRetryAfterMs;
      const delayMs = Math.min(
        remainingMs,
        maxProviderRetryAfterMs,
        Math.max(retryIntervalMs, retryAfterMs),
      );
      trace("replay", {
        attempt,
        maxAttempts,
        retryDelayMs: delayMs,
        ...(providerRetryAfterMs > 0 ? { providerRetryAfterMs } : {}),
        retryReason: failure === null ? "transient-transport" : `transient-${failure.kind}`,
        replay: true,
        failureCode: failure === null ? "transient-transport" : failure.kind,
      });
      if (await waitForRecovery(delayMs)) return true;
      if (!request.signal.aborted) return false;
      trace("terminal", { attempt, failureCode: "request-cancelled" });
      record("request-cancelled", "request-cancelled", selected.accountId);
      return false;
    };
    const excludedAccountIds = new Set<AccountId>();
    let retrySelection: SelectedAccount | null = null;
    let lastRejected: ResponsesProxyResponse | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let selected: SelectedAccount | null;
      if (retrySelection !== null) {
        selected = retrySelection;
        retrySelection = null;
      } else {
        try {
          selected = await options.selector.select({
            requestId: request.requestId,
            model,
            modelCompatibility:
              request.route === "images-generations" || request.route === "images-edits"
                ? "observed-rejections-only"
                : "catalog",
            ...(request.sessionKey === undefined ? {} : { sessionKey: request.sessionKey }),
            ...(request.oneRunAccountId === undefined
              ? {}
              : { oneRunAccountId: request.oneRunAccountId }),
            ...(excludedAccountIds.size === 0
              ? {}
              : { excludeAccountIds: [...excludedAccountIds] }),
            signal: request.signal,
          });
        } catch {
          selected = null;
        }
      }
      if (selected === null || excludedAccountIds.has(selected.accountId)) {
        trace("terminal", {
          attempt,
          failureCode: lastRejected === null ? "no-account-available" : "no-alternate-account",
        });
        record(
          "request-failed",
          lastRejected === null ? "no-account-available" : "no-alternate-account",
        );
        return lastRejected ?? errorResponse(503, "no_account_available");
      }
      trace("account-selection", {
        attempt,
        maxAttempts,
        ...(selected.routingPriority === undefined
          ? {}
          : { routingPriority: selected.routingPriority }),
      });
      record("account-selected", request.route, selected.accountId);
      let credential = await options.credentials.get(selected.accountId).catch(() => null);
      if (credential === null || credential.accessToken.length === 0) {
        excludedAccountIds.add(selected.accountId);
        lastRejected = accountAuthUnavailableResponse();
        continue;
      }

      const send = (selectedCredential: NonNullable<typeof credential>) => {
        trace("upstream-send", { attempt });
        record("upstream-started", request.route, selected.accountId);
        return options.upstream.send({
          requestId: request.requestId,
          route: request.route,
          accountId: selected.accountId,
          providerAccountId: selectedCredential.providerAccountId,
          accessToken: selectedCredential.accessToken,
          model,
          body: request.body,
          headers: request.headers,
          ...(request.sessionKey === undefined ? {} : { sessionKey: request.sessionKey }),
          signal: request.signal,
        });
      };

      let response: ResponsesProxyResponse;
      try {
        response = await send(credential);
      } catch {
        if (request.signal.aborted) {
          trace("terminal", { attempt, failureCode: "request-cancelled" });
          record("request-cancelled", "request-cancelled", selected.accountId);
          return errorResponse(499, "request_cancelled");
        }
        if (await replayTransient(attempt, selected, null)) {
          retrySelection = selected;
          continue;
        }
        if (request.signal.aborted) return errorResponse(499, "request_cancelled");
        trace("terminal", { attempt, failureCode: "ambiguous-transport-failure" });
        record("request-failed", "ambiguous-transport-failure", selected.accountId);
        return errorResponse(502, "ambiguous_upstream_result");
      }

      if (response.status >= 200 && response.status < 300) {
        return successfulResponse(response, selected, attempt);
      }

      let inspected = await inspectFailure(response);
      if (inspected.failure.kind === "authentication" && response.status === 401) {
        const refreshed = await options.credentials
          .get(selected.accountId, {
            forceRefresh: true,
            signal: request.signal,
            trigger: "upstream-unauthorized",
          })
          .catch(() => null);
        if (refreshed !== null && refreshed.accessToken !== credential.accessToken) {
          await Promise.resolve(
            response.cancel?.(new Error("Retrying after credential refresh")),
          ).catch(() => undefined);
          credential = refreshed;
          try {
            response = await send(credential);
            inspected =
              response.status >= 200 && response.status < 300
                ? {
                    response,
                    providerCode: null,
                    failure: { kind: "unknown", status: response.status, retryAfterMs: null },
                  }
                : await inspectFailure(response);
          } catch {
            if (request.signal.aborted) {
              trace("terminal", { attempt, failureCode: "request-cancelled" });
              record("request-cancelled", "request-cancelled", selected.accountId);
              return errorResponse(499, "request_cancelled");
            }
            if (await replayTransient(attempt, selected, null)) {
              retrySelection = selected;
              continue;
            }
            if (request.signal.aborted) return errorResponse(499, "request_cancelled");
            trace("terminal", { attempt, failureCode: "ambiguous-transport-failure" });
            record("request-failed", "ambiguous-transport-failure", selected.accountId);
            return errorResponse(502, "ambiguous_upstream_result");
          }
          if (response.status >= 200 && response.status < 300) {
            return successfulResponse(response, selected, attempt);
          }
        }
      }

      trace("upstream-response", {
        attempt,
        upstreamStatus: response.status,
        ...(inspected.providerCode === null ? {} : { upstreamErrorCode: inspected.providerCode }),
      });
      try {
        await options.responseMetadata?.observe({
          accountId: selected.accountId,
          model,
          status: response.status,
          headers: safeResponseMetadataHeaders(response.headers),
          observedAt: now().toISOString(),
        });
      } catch {
        // Response metadata is best-effort.
      }
      if (transientReplayEligible(inspected.failure)) {
        if (await replayTransient(attempt, selected, inspected.failure, inspected.providerCode)) {
          retrySelection = selected;
          continue;
        }
        if (request.signal.aborted) return errorResponse(499, "request_cancelled");
      }
      if (!failoverEligible(inspected.failure)) {
        trace("terminal", {
          attempt,
          upstreamStatus: response.status,
          failureCode: `upstream-${String(response.status)}`,
        });
        record("request-failed", `upstream-${String(response.status)}`, selected.accountId);
        return inspected.response;
      }
      recordRejectedAccount(
        options.selector,
        request,
        selected,
        model,
        inspected.failure,
        inspected.providerCode,
      );
      excludedAccountIds.add(selected.accountId);
      lastRejected =
        inspected.failure.kind === "authentication"
          ? accountAuthUnavailableResponse()
          : inspected.response;
      await Promise.resolve(response.cancel?.(new Error("Trying another rejected account"))).catch(
        () => undefined,
      );
      trace("fallback", {
        attempt,
        fallback: true,
        failureCode: inspected.failure.kind,
      });
    }

    trace("terminal", { failureCode: "attempt-budget-exhausted" });
    record("request-failed", "attempt-budget-exhausted");
    return lastRejected ?? errorResponse(503, "no_account_available");
  };
}
