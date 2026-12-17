import { randomUUID } from "node:crypto";

import type { RoutingEvent } from "@codex-switcher/core";
import type { RouterProtocolTraceEvent, RoutingEventSink } from "@codex-switcher/router";
import {
  IPC_API_VERSION,
  ipcChannels,
  recordRendererTraceRequestSchema,
  recordRendererTraceResponseSchema,
  type RendererTraceSample,
} from "@codex-switcher/shared-ipc";

import type { IpcEndpoint, IpcInvocationObserver } from "../bootstrap/ipc-endpoint.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import type { RedactedLogger } from "./redacted-logger.js";

const ACTION_CHANNELS = new Set<string>([
  ipcChannels.authorizeAccount,
  ipcChannels.startAuthorization,
  ipcChannels.cancelAuthorization,
  ipcChannels.copyAuthorizationUrl,
  ipcChannels.setAccountEnabled,
  ipcChannels.testAccount,
  ipcChannels.refreshQuota,
  ipcChannels.refreshAllQuotas,
  ipcChannels.consumeQuotaReset,
  ipcChannels.removeAccount,
  ipcChannels.setGlobalPin,
  ipcChannels.clearGlobalPin,
  ipcChannels.setAutomaticRoutingStrategy,
  ipcChannels.connectIntegration,
  ipcChannels.disconnectIntegration,
  ipcChannels.repairIntegration,
  ipcChannels.adoptSessionHistory,
  ipcChannels.restoreSessionHistory,
  ipcChannels.restartCodex,
  ipcChannels.importNativeAccount,
  ipcChannels.activateNativeAccount,
  ipcChannels.activateAutomaticIntegration,
  ipcChannels.recoverNativeIntegration,
  ipcChannels.setNotificationQuietMode,
  ipcChannels.setLaunchAtLogin,
  ipcChannels.setCompatibilityMode,
  ipcChannels.setLanguagePreference,
  ipcChannels.checkManualUpgrade,
  ipcChannels.openManualUpgradePage,
  ipcChannels.exportDiagnosticBundle,
]);

const TERMINAL_ROUTING_EVENTS = new Set<RoutingEvent["kind"]>([
  "request-completed",
  "request-cancelled",
  "request-interrupted",
  "request-failed",
]);

interface IpcAggregate {
  count: number;
  errorCount: number;
  totalDurationMs: number;
  maxDurationMs: number;
}

interface PendingRoutingRequest {
  readonly firstTimestamp: string;
  eventCount: number;
  accountSelected: boolean;
  lastReasonCode: string | undefined;
  lastAttemptFailureReason: string | undefined;
}

interface ProtocolEventAggregate {
  readonly type: string;
  count: number;
  firstSequence: number | undefined;
  lastSequence: number | undefined;
}

interface UpstreamResponseAggregate {
  readonly status: number | undefined;
  readonly errorCode: string | undefined;
  readonly errorParam: string | undefined;
  readonly failureCategory: RouterProtocolTraceEvent["failureCategory"];
  readonly failureShape: string | undefined;
  readonly upstreamDetailKind: string | undefined;
  readonly upstreamDetailField: string | undefined;
  count: number;
}

interface PendingProtocolTrace {
  transport: RouterProtocolTraceEvent["transport"];
  route: RouterProtocolTraceEvent["route"];
  requestKind: RouterProtocolTraceEvent["requestKind"];
  lastPhase: RouterProtocolTraceEvent["phase"];
  attempts: number;
  fallbackCount: number;
  replayCount: number;
  failurePhase: RouterProtocolTraceEvent["phase"] | undefined;
  failureCode: string | undefined;
  failureCategory: RouterProtocolTraceEvent["failureCategory"];
  accountChanged: boolean;
  turnStateDropped: boolean;
  clientMetadataPresent: boolean | undefined;
  turnMetadataProjection: RouterProtocolTraceEvent["turnMetadataProjection"];
  turnMetadataSize: RouterProtocolTraceEvent["turnMetadataSize"];
  turnMetadataContinuity: RouterProtocolTraceEvent["turnMetadataContinuity"];
  previousResponseIdPresent: boolean | undefined;
  inputPresent: boolean | undefined;
  clientRequestKind: RouterProtocolTraceEvent["clientRequestKind"];
  effectiveRequestKind: RouterProtocolTraceEvent["effectiveRequestKind"];
  sessionKeySource: RouterProtocolTraceEvent["sessionKeySource"];
  sessionKeyMatchesPromptCacheKey: boolean | undefined;
  responsesLite: boolean | undefined;
  streamBeforeInput: boolean | undefined;
  streamEnd: RouterProtocolTraceEvent["streamEnd"];
  streamBytes: number | undefined;
  streamEvents: number | undefined;
  terminalObserved: boolean | undefined;
  readonly events: Map<string, ProtocolEventAggregate>;
  readonly upstream: Map<string, UpstreamResponseAggregate>;
}

function protocolTraceDetails(protocol: PendingProtocolTrace | undefined): Record<string, unknown> {
  if (protocol === undefined) return {};
  return {
    transport: protocol.transport,
    ...(protocol.route === undefined ? {} : { route: protocol.route }),
    requestKind: protocol.requestKind,
    lastPhase: protocol.lastPhase,
    attempts: protocol.attempts,
    fallbackCount: protocol.fallbackCount,
    replayCount: protocol.replayCount,
    accountChanged: protocol.accountChanged,
    turnStateDropped: protocol.turnStateDropped,
    ...(protocol.clientMetadataPresent === undefined
      ? {}
      : { clientMetadataPresent: protocol.clientMetadataPresent }),
    ...(protocol.turnMetadataProjection === undefined
      ? {}
      : { turnMetadataProjection: protocol.turnMetadataProjection }),
    ...(protocol.turnMetadataSize === undefined
      ? {}
      : { turnMetadataSize: protocol.turnMetadataSize }),
    ...(protocol.turnMetadataContinuity === undefined
      ? {}
      : { turnMetadataContinuity: protocol.turnMetadataContinuity }),
    ...(protocol.previousResponseIdPresent === undefined
      ? {}
      : { previousResponseIdPresent: protocol.previousResponseIdPresent }),
    ...(protocol.inputPresent === undefined ? {} : { inputPresent: protocol.inputPresent }),
    ...(protocol.clientRequestKind === undefined
      ? {}
      : { clientRequestKind: protocol.clientRequestKind }),
    ...(protocol.effectiveRequestKind === undefined
      ? {}
      : { effectiveRequestKind: protocol.effectiveRequestKind }),
    ...(protocol.sessionKeySource === undefined
      ? {}
      : { sessionKeySource: protocol.sessionKeySource }),
    ...(protocol.sessionKeyMatchesPromptCacheKey === undefined
      ? {}
      : { sessionKeyMatchesPromptCacheKey: protocol.sessionKeyMatchesPromptCacheKey }),
    ...(protocol.responsesLite === undefined ? {} : { responsesLite: protocol.responsesLite }),
    ...(protocol.streamBeforeInput === undefined
      ? {}
      : { streamBeforeInput: protocol.streamBeforeInput }),
    ...(protocol.streamEnd === undefined ? {} : { streamEnd: protocol.streamEnd }),
    ...(protocol.streamBytes === undefined ? {} : { streamBytes: protocol.streamBytes }),
    ...(protocol.streamEvents === undefined ? {} : { streamEvents: protocol.streamEvents }),
    ...(protocol.terminalObserved === undefined
      ? {}
      : { terminalObserved: protocol.terminalObserved }),
    ...(protocol.failurePhase === undefined ? {} : { lastFailurePhase: protocol.failurePhase }),
    ...(protocol.failureCode === undefined ? {} : { lastFailureCode: protocol.failureCode }),
    ...(protocol.failureCategory === undefined
      ? {}
      : { lastFailureCategory: protocol.failureCategory }),
    upstream: [...protocol.upstream.values()],
    protocolEvents: [...protocol.events.values()],
  };
}

export interface DevelopmentTraceOptions {
  readonly enabled: boolean;
  readonly logger: RedactedLogger;
  readonly appVersion: string;
  readonly buildId?: string;
  readonly platform: NodeJS.Platform;
  readonly architecture: string;
  readonly locale: string;
  readonly compatibilityMode: string;
  readonly now?: () => Date;
  readonly flushIntervalMs?: number;
}

function roundedDuration(value: number): number {
  return Math.round(Math.max(0, value) * 100) / 100;
}

function diagnosticChannel(channel: string): string {
  // `authorization:<value>` is intentionally treated as a possible secret
  // assignment by the central redactor. IPC channels are fixed metadata, so
  // use a safe semantic segment without weakening global secret redaction.
  return channel.replace(":authorization:", ":auth-flow:");
}

function elapsedMilliseconds(first: string, last: string): number {
  const firstTime = Date.parse(first);
  const lastTime = Date.parse(last);
  if (!Number.isFinite(firstTime) || !Number.isFinite(lastTime)) return 0;
  return Math.max(0, lastTime - firstTime);
}

function boundedProtocolLabel(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value) ? value : "unrecognized";
}

const SAFE_UPSTREAM_ERROR_PARAMS = new Set([
  "previous_response_id",
  "model",
  "input",
  "tools",
  "instructions",
  "max_output_tokens",
  "response_format",
]);
const SAFE_UPSTREAM_ERROR_CODES = new Set([
  "previous_response_not_found",
  "invalid_request_error",
  "compact_request_invalid",
  "deactivated_workspace",
  "invalid_api_key",
  "authentication_error",
  "permission_denied",
  "model_at_capacity",
  "model_capacity",
  "server_overloaded",
  "capacity_exceeded",
  "engine_overloaded",
  "model_not_found",
  "model_not_available",
  "unsupported_model",
  "model_unsupported",
  "model_access_denied",
  "usage_limit_reached",
  "usage_limit_exceeded",
  "insufficient_quota",
  "quota_exceeded",
  "rate_limit_exceeded",
  "internal_error",
  "internal_server_error",
  "server_error",
  "server_is_overloaded",
  "service_unavailable",
  "temporarily_unavailable",
  "upstream_error",
  "request_timeout",
  "timeout",
]);
const SAFE_FAILURE_CATEGORIES = new Set<RouterProtocolTraceEvent["failureCategory"]>([
  "stale-anchor",
  "authentication",
  "rate-limit",
  "capacity",
  "upstream-server",
  "invalid-request",
  "transport",
  "stream",
  "deadline",
  "cancelled",
  "account-selection",
  "unknown",
]);
const SAFE_UPSTREAM_DETAIL_KINDS = new Set([
  "unsupported-parameter",
  "missing-required-parameter",
  "context-too-large",
  "invalid-encrypted-content",
  "unknown",
]);
const SAFE_UPSTREAM_DETAIL_FIELDS = new Set([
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
]);

function safeUpstreamErrorParam(value: string): string {
  return SAFE_UPSTREAM_ERROR_PARAMS.has(value) ? value : "unrecognized";
}

function safeUpstreamErrorCode(value: string): string {
  return SAFE_UPSTREAM_ERROR_CODES.has(value) ? value : "unrecognized";
}

function safeFailureCategory(
  value: RouterProtocolTraceEvent["failureCategory"],
): RouterProtocolTraceEvent["failureCategory"] {
  return value === undefined || SAFE_FAILURE_CATEGORIES.has(value) ? value : "unknown";
}

function safeUpstreamDetailKind(value: string): string {
  return SAFE_UPSTREAM_DETAIL_KINDS.has(value) ? value : "unknown";
}

function safeUpstreamDetailField(value: string): string {
  return SAFE_UPSTREAM_DETAIL_FIELDS.has(value) ? value : "unrecognized";
}

function safeFailureLabel(value: string): string {
  const upstream = /^upstream-([0-9]{3})-(.+)$/u.exec(value);
  return upstream === null
    ? boundedProtocolLabel(value)
    : `upstream-${upstream[1] ?? "unknown"}-${safeUpstreamErrorCode(upstream[2] ?? "")}`;
}

/** Shared by individual warning records and the existing request aggregate. */
export function safeRouterProtocolTraceDetails(
  event: RouterProtocolTraceEvent,
): Readonly<Record<string, unknown>> {
  return {
    phase: event.phase,
    ...(event.attempt === undefined ? {} : { attempt: event.attempt }),
    ...(event.accountAttempt === undefined ? {} : { accountAttempt: event.accountAttempt }),
    ...(event.attemptDurationMs === undefined
      ? {}
      : { attemptDurationMs: event.attemptDurationMs }),
    ...(event.retryDelayMs === undefined ? {} : { retryDelayMs: event.retryDelayMs }),
    ...(event.providerRetryAfterMs === undefined
      ? {}
      : { providerRetryAfterMs: event.providerRetryAfterMs }),
    ...(event.recoveryRemainingMs === undefined
      ? {}
      : { recoveryRemainingMs: event.recoveryRemainingMs }),
    ...(event.upstreamStatus === undefined ? {} : { upstreamStatus: event.upstreamStatus }),
    ...(event.retryReason === undefined
      ? {}
      : { retryReason: boundedProtocolLabel(event.retryReason) }),
    ...(event.route === undefined ? {} : { route: event.route }),
    ...(event.upstreamErrorCode === undefined
      ? {}
      : { upstreamErrorCode: safeUpstreamErrorCode(event.upstreamErrorCode) }),
    ...(event.upstreamErrorParam === undefined
      ? {}
      : { upstreamErrorParam: safeUpstreamErrorParam(event.upstreamErrorParam) }),
    ...(event.failureCategory === undefined
      ? {}
      : { failureCategory: safeFailureCategory(event.failureCategory) }),
    ...(event.failureCode === undefined ? {} : { reasonCode: safeFailureLabel(event.failureCode) }),
    ...(event.accountChanged === undefined
      ? {}
      : { accountChanged: event.accountChanged === true }),
    ...(event.turnStateDropped === undefined
      ? {}
      : { turnStateDropped: event.turnStateDropped === true }),
    ...(event.upstreamDetailKind === undefined
      ? {}
      : { upstreamDetailKind: safeUpstreamDetailKind(event.upstreamDetailKind) }),
    ...(event.upstreamDetailField === undefined
      ? {}
      : { upstreamDetailField: safeUpstreamDetailField(event.upstreamDetailField) }),
    ...(event.clientMetadataPresent === undefined
      ? {}
      : { clientMetadataPresent: event.clientMetadataPresent === true }),
    ...(event.turnMetadataProjection === undefined
      ? {}
      : { turnMetadataProjection: event.turnMetadataProjection }),
    ...(event.turnMetadataSize === undefined ? {} : { turnMetadataSize: event.turnMetadataSize }),
    ...(event.turnMetadataContinuity === undefined
      ? {}
      : { turnMetadataContinuity: event.turnMetadataContinuity }),
    ...(event.previousResponseIdPresent === undefined
      ? {}
      : { previousResponseIdPresent: event.previousResponseIdPresent === true }),
    ...(event.inputPresent === undefined ? {} : { inputPresent: event.inputPresent === true }),
    ...(event.clientRequestKind === undefined
      ? {}
      : { clientRequestKind: event.clientRequestKind }),
    ...(event.effectiveRequestKind === undefined
      ? {}
      : { effectiveRequestKind: event.effectiveRequestKind }),
    ...(event.sessionKeySource === undefined ? {} : { sessionKeySource: event.sessionKeySource }),
    ...(event.sessionKeyMatchesPromptCacheKey === undefined
      ? {}
      : { sessionKeyMatchesPromptCacheKey: event.sessionKeyMatchesPromptCacheKey === true }),
    ...(event.responsesLite === undefined ? {} : { responsesLite: event.responsesLite === true }),
    ...(event.streamBeforeInput === undefined
      ? {}
      : { streamBeforeInput: event.streamBeforeInput === true }),
  };
}

export class DevelopmentTrace implements IpcInvocationObserver {
  readonly #options: DevelopmentTraceOptions;
  readonly #buildId: string;
  readonly #sessionId = randomUUID();
  readonly #startedAt: string;
  readonly #ipcReads = new Map<string, IpcAggregate>();
  readonly #routingRequests = new Map<string, PendingRoutingRequest>();
  readonly #protocolTraces = new Map<string, PendingProtocolTrace>();
  #flushTimer: NodeJS.Timeout | undefined;
  #started = false;
  #finished = false;

  public constructor(options: DevelopmentTraceOptions) {
    this.#options = options;
    this.#buildId =
      options.buildId !== undefined && /^[a-f0-9]{7,40}(?:-dirty)?$/u.test(options.buildId)
        ? options.buildId
        : "unversioned";
    this.#startedAt = this.#now();
  }

  public get enabled(): boolean {
    return this.#options.enabled;
  }

  public start(): void {
    if (!this.enabled || this.#started) return;
    this.#started = true;
    this.#options.logger.info("DEV_SESSION_STARTED", "Development trace session started", {
      sessionId: this.#sessionId,
      appVersion: this.#options.appVersion,
      buildId: this.#buildId,
      platform: this.#options.platform,
      architecture: this.#options.architecture,
      locale: this.#options.locale,
      compatibilityMode: this.#options.compatibilityMode,
    });
    const interval = this.#options.flushIntervalMs ?? 10_000;
    this.#flushTimer = setInterval(() => this.flush(), interval);
    this.#flushTimer.unref();
  }

  public completed(input: {
    readonly channel: string;
    readonly durationMs: number;
    readonly outcome: "success" | "error";
    readonly resultCode?: string;
    readonly error?: unknown;
  }): void {
    if (!this.enabled || input.channel === ipcChannels.recordRendererTrace) return;
    if (ACTION_CHANNELS.has(input.channel)) {
      const details = {
        sessionId: this.#sessionId,
        channel: diagnosticChannel(input.channel),
        outcome: input.outcome,
        ...(input.resultCode === undefined ? {} : { resultCode: input.resultCode }),
        ...(input.error === undefined ? {} : { error: input.error }),
        durationMs: roundedDuration(input.durationMs),
      };
      if (input.outcome === "error") {
        this.#options.logger.error("DEV_IPC_ACTION", "Renderer action failed", details);
      } else {
        this.#options.logger.info("DEV_IPC_ACTION", "Renderer action completed", details);
      }
      return;
    }

    const aggregate = this.#ipcReads.get(input.channel) ?? {
      count: 0,
      errorCount: 0,
      totalDurationMs: 0,
      maxDurationMs: 0,
    };
    aggregate.count += 1;
    if (input.outcome === "error") aggregate.errorCount += 1;
    aggregate.totalDurationMs += Math.max(0, input.durationMs);
    aggregate.maxDurationMs = Math.max(aggregate.maxDurationMs, input.durationMs);
    this.#ipcReads.set(input.channel, aggregate);
  }

  public recordRendererTrace(samples: readonly RendererTraceSample[]): boolean {
    if (!this.enabled || samples.length === 0) return false;
    this.#options.logger.info("DEV_RENDER_SUMMARY", "Renderer profiler interval completed", {
      sessionId: this.#sessionId,
      strictModeDevelopment: true,
      samples,
    });
    return true;
  }

  public recordUserAction(
    action: string,
    outcome: "success" | "error" = "success",
    durationMs = 0,
  ): void {
    if (!this.enabled) return;
    this.#options.logger.info("DEV_USER_ACTION", "Native application action completed", {
      sessionId: this.#sessionId,
      action,
      outcome,
      durationMs: roundedDuration(durationMs),
    });
  }

  public recordRoutingEvent(event: RoutingEvent): void {
    if (!this.enabled) return;
    const key = String(event.requestId);
    const pending = this.#routingRequests.get(key) ?? {
      firstTimestamp: event.occurredAt,
      eventCount: 0,
      accountSelected: false,
      lastReasonCode: undefined,
      lastAttemptFailureReason: undefined,
    };
    pending.eventCount += 1;
    pending.accountSelected ||= event.kind === "account-selected";
    pending.lastReasonCode =
      event.reasonCode === undefined ? pending.lastReasonCode : safeFailureLabel(event.reasonCode);

    if (!TERMINAL_ROUTING_EVENTS.has(event.kind)) {
      this.#routingRequests.set(key, pending);
      return;
    }

    this.#routingRequests.delete(key);
    const protocol = this.#protocolTraces.get(key);
    this.#protocolTraces.delete(key);
    this.#options.logger.info("DEV_ROUTER_REQUEST", "Router request reached a terminal state", {
      sessionId: this.#sessionId,
      requestId: key,
      buildId: this.#buildId,
      outcome: event.kind,
      reasonCode:
        event.reasonCode === undefined
          ? (pending.lastReasonCode ?? "not-recorded")
          : safeFailureLabel(event.reasonCode),
      ...(pending.lastAttemptFailureReason === undefined
        ? {}
        : { lastAttemptFailureReason: pending.lastAttemptFailureReason }),
      durationMs: elapsedMilliseconds(pending.firstTimestamp, event.occurredAt),
      eventCount: pending.eventCount,
      accountSelected: pending.accountSelected,
      ...protocolTraceDetails(protocol),
    });
  }

  public recordHttpAttemptFailure(event: {
    readonly requestId: string;
    readonly timeoutReason?: string;
    readonly errorCode?: string;
    readonly causeCode?: string;
  }): void {
    if (!this.enabled) return;
    const key = event.requestId;
    const pending = this.#routingRequests.get(key) ?? {
      firstTimestamp: this.#now(),
      eventCount: 0,
      accountSelected: false,
      lastReasonCode: undefined,
      lastAttemptFailureReason: undefined,
    };
    const reason =
      event.timeoutReason ??
      (event.causeCode !== undefined && event.causeCode !== "other"
        ? event.causeCode
        : event.errorCode !== undefined && event.errorCode !== "other"
          ? event.errorCode
          : undefined);
    if (reason !== undefined) pending.lastAttemptFailureReason = boundedProtocolLabel(reason);
    this.#routingRequests.set(key, pending);
  }

  public recordRouterProtocolEvent(event: RouterProtocolTraceEvent): void {
    if (
      event.phase === "terminal" &&
      event.transport === "websocket-http" &&
      (event.eventType === "router.downstream-error-written" ||
        event.eventType === "router.downstream-error-unwritten")
    ) {
      // This witness is outside the routing aggregate: it was either finalized
      // upstream or never started for a local rejection.
      const local = event.localRequestRejection;
      this.#options.logger.warn(
        "ROUTER_DOWNSTREAM_ERROR",
        "WebSocket terminal error write result",
        {
          requestId: event.requestId,
          buildId: this.#buildId,
          transport: event.transport,
          delivery: event.eventType === "router.downstream-error-written" ? "written" : "unwritten",
          source: local === undefined ? "upstream" : "local",
          ...(local === undefined
            ? {}
            : {
                status: 400,
                errorCode: "invalid_request",
                route: event.route,
                stage: local.stage,
                reason: local.reason,
                ...(local.messageType === undefined ? {} : { messageType: local.messageType }),
                ingressBytes: local.ingressBytes,
                storage: local.storage,
              }),
          ...(event.upstreamStatus !== undefined &&
          Number.isInteger(event.upstreamStatus) &&
          event.upstreamStatus >= 100 &&
          event.upstreamStatus <= 599
            ? { status: event.upstreamStatus }
            : {}),
          ...(event.upstreamErrorCode === undefined
            ? {}
            : { errorCode: safeUpstreamErrorCode(event.upstreamErrorCode) }),
          ...(event.upstreamErrorParam === undefined
            ? {}
            : { parameter: safeUpstreamErrorParam(event.upstreamErrorParam) }),
        },
      );
      return;
    }
    if (!this.enabled) return;
    const key = event.requestId;
    const pending = this.#protocolTraces.get(key) ?? {
      transport: event.transport,
      route: event.route,
      requestKind: event.requestKind,
      lastPhase: event.phase,
      attempts: 0,
      fallbackCount: 0,
      replayCount: 0,
      failurePhase: undefined,
      failureCode: undefined,
      failureCategory: undefined,
      accountChanged: false,
      turnStateDropped: false,
      clientMetadataPresent: undefined,
      turnMetadataProjection: undefined,
      turnMetadataSize: undefined,
      turnMetadataContinuity: undefined,
      previousResponseIdPresent: undefined,
      inputPresent: undefined,
      clientRequestKind: undefined,
      effectiveRequestKind: undefined,
      sessionKeySource: undefined,
      sessionKeyMatchesPromptCacheKey: undefined,
      responsesLite: undefined,
      streamBeforeInput: undefined,
      streamEnd: undefined,
      streamBytes: undefined,
      streamEvents: undefined,
      terminalObserved: undefined,
      events: new Map<string, ProtocolEventAggregate>(),
      upstream: new Map<string, UpstreamResponseAggregate>(),
    };
    pending.transport = event.transport;
    pending.route = event.route ?? pending.route;
    pending.lastPhase = event.phase;
    pending.accountChanged ||= event.accountChanged === true;
    pending.turnStateDropped ||= event.turnStateDropped === true;
    if (event.clientMetadataPresent !== undefined)
      pending.clientMetadataPresent = event.clientMetadataPresent;
    if (event.turnMetadataProjection !== undefined)
      pending.turnMetadataProjection = event.turnMetadataProjection;
    if (event.turnMetadataSize !== undefined) pending.turnMetadataSize = event.turnMetadataSize;
    if (event.turnMetadataContinuity !== undefined)
      pending.turnMetadataContinuity = event.turnMetadataContinuity;
    if (event.previousResponseIdPresent !== undefined)
      pending.previousResponseIdPresent = event.previousResponseIdPresent;
    if (event.inputPresent !== undefined) pending.inputPresent = event.inputPresent;
    if (event.clientRequestKind !== undefined) pending.clientRequestKind = event.clientRequestKind;
    if (event.effectiveRequestKind !== undefined)
      pending.effectiveRequestKind = event.effectiveRequestKind;
    if (event.sessionKeySource !== undefined) pending.sessionKeySource = event.sessionKeySource;
    if (event.sessionKeyMatchesPromptCacheKey !== undefined) {
      pending.sessionKeyMatchesPromptCacheKey = event.sessionKeyMatchesPromptCacheKey;
    }
    if (event.responsesLite !== undefined) pending.responsesLite = event.responsesLite;
    if (event.streamBeforeInput !== undefined) pending.streamBeforeInput = event.streamBeforeInput;
    if (event.streamEnd !== undefined) pending.streamEnd = event.streamEnd;
    if (event.streamBytes !== undefined) pending.streamBytes = event.streamBytes;
    if (event.streamEvents !== undefined) pending.streamEvents = event.streamEvents;
    if (event.terminalObserved !== undefined) pending.terminalObserved = event.terminalObserved;
    if (
      pending.requestKind === "unknown" ||
      pending.requestKind === "generation" ||
      event.requestKind !== "generation"
    ) {
      pending.requestKind = event.requestKind;
    }
    if (event.attempt !== undefined) pending.attempts = Math.max(pending.attempts, event.attempt);
    if (event.phase === "fallback") pending.fallbackCount += 1;
    if (event.phase === "replay") pending.replayCount += 1;
    if (event.failureCategory !== undefined) {
      pending.failureCategory = safeFailureCategory(event.failureCategory);
    }
    if (event.failureCode !== undefined) {
      pending.failurePhase = event.phase;
      pending.failureCode = safeFailureLabel(event.failureCode);
    } else if (event.upstreamStatus !== undefined && event.upstreamStatus >= 400) {
      pending.failurePhase = event.phase;
      pending.failureCode =
        event.upstreamErrorCode === undefined
          ? `upstream-${String(event.upstreamStatus)}`
          : safeUpstreamErrorCode(event.upstreamErrorCode);
    }
    if (
      event.phase !== "replay" &&
      event.phase !== "fallback" &&
      (event.upstreamStatus !== undefined ||
        event.upstreamErrorCode !== undefined ||
        event.upstreamErrorParam !== undefined)
    ) {
      const upstreamErrorCode =
        event.upstreamErrorCode === undefined
          ? undefined
          : safeUpstreamErrorCode(event.upstreamErrorCode);
      const upstreamErrorParam =
        event.upstreamErrorParam === undefined
          ? undefined
          : safeUpstreamErrorParam(event.upstreamErrorParam);
      const failureCategory = safeFailureCategory(event.failureCategory);
      const upstreamKey = `${event.upstreamStatus ?? "none"}:${upstreamErrorCode ?? "none"}:${upstreamErrorParam ?? "none"}:${failureCategory ?? "none"}`;
      const failureShape =
        event.upstreamFailureShape === undefined
          ? undefined
          : boundedProtocolLabel(event.upstreamFailureShape);
      const detailKind =
        event.upstreamDetailKind === undefined
          ? undefined
          : safeUpstreamDetailKind(event.upstreamDetailKind);
      const detailField =
        event.upstreamDetailField === undefined
          ? undefined
          : safeUpstreamDetailField(event.upstreamDetailField);
      const upstreamKeyWithShape = `${upstreamKey}:${failureShape ?? "none"}:${detailKind ?? "none"}:${detailField ?? "none"}`;
      const aggregate = pending.upstream.get(upstreamKeyWithShape) ?? {
        status: event.upstreamStatus,
        errorCode: upstreamErrorCode,
        errorParam: upstreamErrorParam,
        failureCategory,
        failureShape,
        upstreamDetailKind: detailKind,
        upstreamDetailField: detailField,
        count: 0,
      };
      aggregate.count += 1;
      pending.upstream.set(upstreamKeyWithShape, aggregate);
    }
    if (event.eventType !== undefined) {
      const eventType = boundedProtocolLabel(event.eventType);
      const aggregate = pending.events.get(eventType) ?? {
        type: eventType,
        count: 0,
        firstSequence: undefined,
        lastSequence: undefined,
      };
      aggregate.count += 1;
      if (event.sequenceNumber !== undefined) {
        aggregate.firstSequence ??= event.sequenceNumber;
        aggregate.lastSequence = event.sequenceNumber;
      }
      pending.events.set(eventType, aggregate);
    }
    this.#protocolTraces.set(key, pending);
  }

  public flush(): void {
    if (!this.enabled) return;
    if (this.#ipcReads.size > 0) {
      const channels = [...this.#ipcReads.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([channel, aggregate]) => ({
          channel: diagnosticChannel(channel),
          count: aggregate.count,
          errorCount: aggregate.errorCount,
          totalDurationMs: roundedDuration(aggregate.totalDurationMs),
          maxDurationMs: roundedDuration(aggregate.maxDurationMs),
        }));
      this.#ipcReads.clear();
      this.#options.logger.info("DEV_IPC_READ_SUMMARY", "Renderer read interval completed", {
        sessionId: this.#sessionId,
        channels,
      });
    }
    this.#options.logger.flush();
  }

  public finish(): void {
    if (!this.enabled || this.#finished) return;
    this.#finished = true;
    if (this.#flushTimer !== undefined) clearInterval(this.#flushTimer);
    this.flush();
    for (const [requestId, pending] of this.#routingRequests) {
      const protocol = this.#protocolTraces.get(requestId);
      this.#options.logger.warn(
        "DEV_ROUTER_REQUEST_INCOMPLETE",
        "Router request did not reach a terminal trace event",
        {
          sessionId: this.#sessionId,
          requestId,
          buildId: this.#buildId,
          outcome: "trace-incomplete",
          eventCount: pending.eventCount,
          accountSelected: pending.accountSelected,
          reasonCode: pending.lastReasonCode ?? "not-recorded",
          ...(pending.lastAttemptFailureReason === undefined
            ? {}
            : { lastAttemptFailureReason: pending.lastAttemptFailureReason }),
          ...protocolTraceDetails(protocol),
        },
      );
      this.#protocolTraces.delete(requestId);
    }
    this.#routingRequests.clear();
    this.#protocolTraces.clear();
    this.#options.logger.info("DEV_SESSION_ENDED", "Development trace session ended", {
      sessionId: this.#sessionId,
      durationMs: elapsedMilliseconds(this.#startedAt, this.#now()),
    });
    this.#options.logger.flush();
  }

  #now(): string {
    return (this.#options.now ?? (() => new Date()))().toISOString();
  }
}

export class DevelopmentTraceService implements LifecycleService {
  readonly name = "development-trace";

  public constructor(
    private readonly endpoint: IpcEndpoint,
    private readonly trace: DevelopmentTrace,
  ) {}

  public start(): void {
    this.endpoint.register(ipcChannels.recordRendererTrace, (request) => {
      const parsed = recordRendererTraceRequestSchema.parse(request);
      return recordRendererTraceResponseSchema.parse({
        apiVersion: IPC_API_VERSION,
        accepted: this.trace.recordRendererTrace(parsed.samples),
      });
    });
    this.trace.start();
  }

  public stop(): void {
    this.endpoint.unregister(ipcChannels.recordRendererTrace);
    this.trace.finish();
  }
}

export class DevelopmentRoutingEventSink implements RoutingEventSink {
  public constructor(
    private readonly sink: RoutingEventSink,
    private readonly trace: DevelopmentTrace,
  ) {}

  public append(event: RoutingEvent): void | Promise<void> {
    this.trace.recordRoutingEvent(event);
    return this.sink.append(event);
  }
}
