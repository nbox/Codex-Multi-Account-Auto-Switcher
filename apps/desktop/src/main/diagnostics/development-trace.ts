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
  readonly failureShape: string | undefined;
  count: number;
}

interface PendingProtocolTrace {
  transport: RouterProtocolTraceEvent["transport"];
  requestKind: RouterProtocolTraceEvent["requestKind"];
  attempts: number;
  fallbackCount: number;
  replayCount: number;
  failurePhase: RouterProtocolTraceEvent["phase"] | undefined;
  failureCode: string | undefined;
  readonly events: Map<string, ProtocolEventAggregate>;
  readonly upstream: Map<string, UpstreamResponseAggregate>;
}

function protocolTraceDetails(protocol: PendingProtocolTrace | undefined): Record<string, unknown> {
  if (protocol === undefined) return {};
  return {
    transport: protocol.transport,
    requestKind: protocol.requestKind,
    attempts: protocol.attempts,
    fallbackCount: protocol.fallbackCount,
    replayCount: protocol.replayCount,
    ...(protocol.failurePhase === undefined ? {} : { lastFailurePhase: protocol.failurePhase }),
    ...(protocol.failureCode === undefined ? {} : { lastFailureCode: protocol.failureCode }),
    upstream: [...protocol.upstream.values()],
    protocolEvents: [...protocol.events.values()],
  };
}

export interface DevelopmentTraceOptions {
  readonly enabled: boolean;
  readonly logger: RedactedLogger;
  readonly appVersion: string;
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

export class DevelopmentTrace implements IpcInvocationObserver {
  readonly #options: DevelopmentTraceOptions;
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
    pending.lastReasonCode = event.reasonCode ?? pending.lastReasonCode;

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
      outcome: event.kind,
      reasonCode: event.reasonCode ?? pending.lastReasonCode ?? "not-recorded",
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
    if (!this.enabled) return;
    const key = event.requestId;
    const pending = this.#protocolTraces.get(key) ?? {
      transport: event.transport,
      requestKind: event.requestKind,
      attempts: 0,
      fallbackCount: 0,
      replayCount: 0,
      failurePhase: undefined,
      failureCode: undefined,
      events: new Map<string, ProtocolEventAggregate>(),
      upstream: new Map<string, UpstreamResponseAggregate>(),
    };
    pending.transport = event.transport;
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
    if (event.failureCode !== undefined) {
      pending.failurePhase = event.phase;
      pending.failureCode = boundedProtocolLabel(event.failureCode);
    } else if (event.upstreamStatus !== undefined && event.upstreamStatus >= 400) {
      pending.failurePhase = event.phase;
      pending.failureCode =
        event.upstreamErrorCode === undefined
          ? `upstream-${String(event.upstreamStatus)}`
          : boundedProtocolLabel(event.upstreamErrorCode);
    }
    if (event.upstreamStatus !== undefined || event.upstreamErrorCode !== undefined) {
      const upstreamErrorCode =
        event.upstreamErrorCode === undefined
          ? undefined
          : boundedProtocolLabel(event.upstreamErrorCode);
      const upstreamKey = `${event.upstreamStatus ?? "none"}:${upstreamErrorCode ?? "none"}`;
      const failureShape =
        event.upstreamFailureShape === undefined
          ? undefined
          : boundedProtocolLabel(event.upstreamFailureShape);
      const upstreamKeyWithShape = `${upstreamKey}:${failureShape ?? "none"}`;
      const aggregate = pending.upstream.get(upstreamKeyWithShape) ?? {
        status: event.upstreamStatus,
        errorCode: upstreamErrorCode,
        failureShape,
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
