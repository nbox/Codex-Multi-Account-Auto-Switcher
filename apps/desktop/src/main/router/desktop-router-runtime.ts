import {
  CODEX_BACKEND_BASE_PATH,
  createAccountAwareWebSocketPrewarmHandler,
  createAccountAwareUnaryHandler,
  createAccountAwareResponsesHandler,
  createConstantTimeTokenVerifier,
  createModelCatalogProvider,
  createWebSocketHttpBridge,
  LoopbackCodexRouterServer,
  type AccountCredentialPort,
  type AccountResponseMetadataSink,
  type AccountSelectionPort,
  type AccountUpstreamPort,
  type AccountUnaryUpstreamPort,
  type AccountWebSocketUpstreamPort,
  type ModelCatalogProvider,
  type RequestBodyEvent,
  type LocalRouteRejectionEvent,
  type LocalAdmissionRejectionEvent,
  type ResponseAnchorOwnershipPort,
  type ResponseTokenUsageSink,
  type RouterProtocolTraceSink,
  type LocalWebSocketMessageDiagnostic,
  type UpstreamSseFailureDiagnostic,
  type RoutingEventSink,
} from "@codex-switcher/router";
import {
  CODEX_SWITCHER_CLIENT_TOKEN_HEADER,
  DEFAULT_PROTOCOL_FEATURE_FLAGS,
  type ProtocolFeatureFlags,
} from "@codex-switcher/codex-integration";
import { requestId as routingRequestId, type RoutingEvent } from "@codex-switcher/core";
import type { RouterRecoveryStop } from "@codex-switcher/shared-ipc";

import {
  PersistedContinuationGuard,
  blockedContinuationResponse,
  type ContinuationFenceLookup,
} from "./persisted-continuation-guard.js";
import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import { GPT_61_SOL_CODEX_MODEL } from "./codex-emergency-models.js";
import {
  FetchAccountUnaryUpstream,
  FetchAccountUpstream,
  type HttpAttemptFailureDiagnostic,
  type HttpAttemptHeadersDiagnostic,
  type HttpErrorResponseBodyDiagnostic,
} from "./fetch-account-upstream.js";
import { UndiciAccountWebSocketUpstream } from "./undici-account-websocket-upstream.js";
import { RecoveryProgress } from "./recovery-progress.js";

const EXTENDED_REASONING = [
  { effort: "low", description: "Low reasoning effort" },
  { effort: "medium", description: "Medium reasoning effort" },
  { effort: "high", description: "High reasoning effort" },
  { effort: "xhigh", description: "Extra high reasoning effort" },
] as const;

const MAX_REASONING = [
  { effort: "low", description: "Fast responses with lighter reasoning" },
  { effort: "medium", description: "Balances speed and reasoning depth for everyday tasks" },
  { effort: "high", description: "Greater reasoning depth for complex problems" },
  { effort: "xhigh", description: "Extra high reasoning depth for complex problems" },
  { effort: "max", description: "Maximum reasoning depth for the hardest problems" },
] as const;

const ULTRA_REASONING = [
  ...MAX_REASONING,
  { effort: "ultra", description: "Maximum reasoning with automatic task delegation" },
] as const;

function localModel(input: {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly minimalClientVersion: string;
  readonly defaultReasoning?: string;
  readonly reasoning?: readonly Readonly<Record<string, string>>[];
  readonly contextWindow?: number;
  readonly plans?: readonly string[];
  readonly priority?: number;
  readonly defaultVerbosity?: string;
  readonly gpt56MultiAgentVersion?: "v1" | "v2";
  readonly maxContextWindow?: number;
}) {
  return {
    id: input.id,
    slug: input.id,
    display_name: input.displayName,
    description: input.description ?? input.displayName,
    base_instructions: "",
    default_reasoning_level: input.defaultReasoning ?? "medium",
    supported_reasoning_levels: input.reasoning ?? EXTENDED_REASONING,
    supported_in_api: true,
    priority: input.priority ?? 0,
    minimal_client_version: input.minimalClientVersion,
    supports_reasoning_summaries: true,
    support_verbosity: true,
    default_verbosity: input.defaultVerbosity ?? "low",
    supports_parallel_tool_calls: true,
    context_window: input.contextWindow ?? 272_000,
    max_context_window: input.maxContextWindow ?? input.contextWindow ?? 272_000,
    input_modalities: ["text", "image"],
    // The emergency catalog is intentionally not an authorization source. Live
    // per-account discovery decides whether an identity can use a model.
    available_in_plans: input.plans ?? [],
    prefer_websockets: true,
    visibility: "list",
    shell_type: "shell_command",
    truncation_policy: { mode: "tokens", limit: 10_000 },
    experimental_supported_tools: [],
    ...(input.gpt56MultiAgentVersion === undefined
      ? {}
      : {
          tool_mode: "code_mode_only",
          multi_agent_version: input.gpt56MultiAgentVersion,
          use_responses_lite: true,
          include_skills_usage_instructions: false,
          auto_review_model_override: null,
          auto_compact_token_limit: null,
          comp_hash: "3000",
          reasoning_summary_format: "experimental",
          default_reasoning_summary: "none",
          availability_nux: null,
          upgrade: null,
          apply_patch_tool_type: "freeform",
          web_search_tool_type: "text_and_image",
          supports_image_detail_original: true,
          supports_search_tool: true,
          default_service_tier: null,
          service_tiers: [
            {
              id: "priority",
              name: "Fast",
              description: "1.5x speed, increased usage",
            },
          ],
          additional_speed_tiers: ["fast"],
        }),
  };
}

export const LOCAL_MODELS = [
  localModel({
    id: "gpt-6-astra",
    displayName: "GPT-6 Astra",
    description: "OpenAI flagship model for complex coding work.",
    minimalClientVersion: "0.153.0",
    defaultReasoning: "low",
    reasoning: MAX_REASONING,
    contextWindow: 272_000,
    maxContextWindow: 872_000,
    plans: [],
    priority: 0,
    gpt56MultiAgentVersion: "v2",
  }),
  localModel({
    id: "gpt-5.6-sol",
    displayName: "GPT-5.6-Sol",
    description: "Latest frontier agentic coding model.",
    minimalClientVersion: "0.144.0",
    defaultReasoning: "low",
    reasoning: ULTRA_REASONING,
    contextWindow: 272_000,
    plans: [],
    priority: 1,
    gpt56MultiAgentVersion: "v2",
  }),
  localModel({
    id: "gpt-5.6-terra",
    displayName: "GPT-5.6-Terra",
    description: "Balanced agentic coding model for everyday work.",
    minimalClientVersion: "0.144.0",
    reasoning: ULTRA_REASONING,
    contextWindow: 272_000,
    plans: [],
    priority: 2,
    gpt56MultiAgentVersion: "v2",
  }),
  localModel({
    id: "gpt-5.6-luna",
    displayName: "GPT-5.6-Luna",
    description: "Fast and affordable agentic coding model.",
    minimalClientVersion: "0.144.0",
    reasoning: MAX_REASONING,
    contextWindow: 272_000,
    plans: [],
    priority: 3,
    gpt56MultiAgentVersion: "v1",
  }),
  localModel({
    id: "gpt-5.5",
    displayName: "GPT-5.5",
    minimalClientVersion: "0.124.0",
  }),
  GPT_61_SOL_CODEX_MODEL,
] as const;

export interface DesktopRouterRuntimeOptions {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly localToken: string;
  readonly verifyNativeBearer?: (token: string) => Promise<boolean>;
  readonly continuationFenceReader?: ContinuationFenceLookup;
  readonly selector: AccountSelectionPort;
  readonly credentials: AccountCredentialPort;
  readonly events: RoutingEventSink;
  readonly responseAnchors: ResponseAnchorOwnershipPort;
  readonly tokenUsage?: ResponseTokenUsageSink;
  readonly responseMetadata?: AccountResponseMetadataSink;
  readonly features?: ProtocolFeatureFlags;
  readonly upstream?: AccountUpstreamPort;
  readonly unaryUpstream?: AccountUnaryUpstreamPort;
  readonly websocketUpstream?: AccountWebSocketUpstreamPort;
  readonly onRequestBodyEvent?: (event: RequestBodyEvent) => void;
  readonly onHttpAttemptFailure?: (event: HttpAttemptFailureDiagnostic) => void;
  readonly onHttpAttemptHeaders?: (event: HttpAttemptHeadersDiagnostic) => void;
  readonly onHttpErrorResponseBody?: (event: HttpErrorResponseBodyDiagnostic) => void;
  readonly onSensitiveLocalMessage?: (event: LocalWebSocketMessageDiagnostic) => void;
  readonly onLocalRouteRejection?: (event: LocalRouteRejectionEvent) => void;
  readonly onLocalAdmissionRejection?: (event: LocalAdmissionRejectionEvent) => void;
  readonly protocolTrace?: RouterProtocolTraceSink;
  readonly onRecoveryStopped?: (result: RouterRecoveryStop) => void;
  readonly onSensitiveSseFailure?: (event: UpstreamSseFailureDiagnostic) => void;
  readonly modelCatalog?: ModelCatalogProvider;
  readonly retryPolicy?: () => Promise<{
    readonly retryTransientErrors: boolean;
    readonly retryCapacityErrors: boolean;
    readonly maxAttempts: number;
    readonly maxAttemptsPerAccount: number;
    readonly recoveryTimeoutMs?: number;
    readonly retryIntervalMs?: number;
    readonly poolRetryIntervalMs?: number;
  }>;
}

export interface DesktopRouterConnection {
  readonly baseUrl: string;
  readonly bearerToken: string;
  readonly supportsWebSockets: boolean;
  readonly nativeProviderDiagnostic?: boolean;
}

interface RouterRequestScope {
  readonly requestId: string;
  readonly signal: AbortSignal;
  readonly onAbort: () => void;
  accepted: boolean;
  accountId: RoutingEvent["accountId"];
  operationKind: RoutingEvent["operationKind"];
}

interface RouterLocalLifetime {
  accepting: boolean;
  readonly shutdown: AbortController;
  readonly pending: Set<Promise<unknown>>;
  readonly requests: Map<string, RouterRequestScope>;
}

function localLifetime(): RouterLocalLifetime {
  return {
    accepting: true,
    shutdown: new AbortController(),
    pending: new Set(),
    requests: new Map(),
  };
}

const TERMINAL_ROUTING_EVENTS = new Set<RoutingEvent["kind"]>([
  "request-completed",
  "request-cancelled",
  "request-interrupted",
  "request-failed",
]);

export class DesktopRouterRuntime implements LifecycleService {
  readonly name = "desktop-router-runtime";
  #server: LoopbackCodexRouterServer;
  readonly #options: DesktopRouterRuntimeOptions;
  #lifetime = localLifetime();
  readonly #recovery = new RecoveryProgress();
  #stopping: Promise<void> | undefined;
  readonly #token: string;
  readonly #host: "127.0.0.1";
  readonly #features: ProtocolFeatureFlags;

  public constructor(options: DesktopRouterRuntimeOptions) {
    this.#options = options;
    this.#token = options.localToken;
    this.#host = options.host;
    this.#features = options.features ?? DEFAULT_PROTOCOL_FEATURE_FLAGS;
    this.#server = this.#createServer(this.#lifetime);
  }

  #createServer(lifetime: RouterLocalLifetime): LoopbackCodexRouterServer {
    const options = this.#options;
    const continuationGuard =
      options.continuationFenceReader === undefined
        ? undefined
        : new PersistedContinuationGuard(options.continuationFenceReader);
    const local = <T>(operation: () => T | Promise<T>, fallback: T): Promise<T> =>
      lifetime.accepting ? this.#trackLocal(lifetime, operation) : Promise.resolve(fallback);
    const selector: AccountSelectionPort = {
      select: async (input) => {
        if (!lifetime.accepting) return null;
        const selected = await options.selector.select({
          ...input,
          signal: AbortSignal.any([input.signal, lifetime.shutdown.signal]),
        });
        return lifetime.accepting ? selected : null;
      },
      takeUnavailableReason: (id) =>
        lifetime.accepting ? options.selector.takeUnavailableReason?.(id) : undefined,
      takeUnavailableState: (id) =>
        lifetime.accepting ? options.selector.takeUnavailableState?.(id) : undefined,
      ...(options.selector.recordAccepted === undefined
        ? {}
        : {
            recordAccepted: (input) =>
              local(() => options.selector.recordAccepted?.(input), undefined),
          }),
      ...(options.selector.recordFailure === undefined
        ? {}
        : {
            recordFailure: (input) => {
              if (lifetime.accepting) options.selector.recordFailure?.(input);
            },
          }),
      ...(options.selector.recordQuotaFailure === undefined
        ? {}
        : {
            recordQuotaFailure: (input) =>
              local(() => options.selector.recordQuotaFailure?.(input), undefined),
          }),
      ...(options.selector.recordModelUnsupported === undefined
        ? {}
        : {
            recordModelUnsupported: (input) =>
              local(() => options.selector.recordModelUnsupported?.(input), undefined),
          }),
    };
    const credentials: AccountCredentialPort = {
      get: async (id, input = {}) => {
        if (!lifetime.accepting) return null;
        const credential = await options.credentials.get(id, {
          ...input,
          signal:
            input.signal === undefined
              ? lifetime.shutdown.signal
              : AbortSignal.any([input.signal, lifetime.shutdown.signal]),
        });
        return lifetime.accepting ? credential : null;
      },
    };
    const events: RoutingEventSink = {
      append: (event) => this.#record(lifetime, event),
    };
    const responseAnchors: ResponseAnchorOwnershipPort = {
      resolveOwner: (id) => local(() => options.responseAnchors.resolveOwner(id), null),
      recordOwner: (input) => local(() => options.responseAnchors.recordOwner(input), undefined),
    };
    const responseMetadata: AccountResponseMetadataSink | undefined =
      options.responseMetadata === undefined
        ? undefined
        : {
            observe: (input) => local(() => options.responseMetadata?.observe(input), undefined),
          };
    const tokenUsage: ResponseTokenUsageSink | undefined =
      options.tokenUsage === undefined
        ? undefined
        : {
            record: (input) => local(() => options.tokenUsage?.record(input), undefined),
          };
    const retryPolicy =
      options.retryPolicy === undefined
        ? undefined
        : () => {
            if (!lifetime.accepting) return Promise.reject(new Error("router-stopping"));
            return this.#trackLocal(lifetime, () => options.retryPolicy!());
          };
    const protocolTrace: RouterProtocolTraceSink = (event) => {
      if (!lifetime.accepting) return;
      if (lifetime.requests.has(event.requestId)) {
        this.#reportRecoveryStop(this.#recovery.observe(event));
      }
      options.protocolTrace?.(event);
    };
    const onHttpAttemptHeaders = (event: HttpAttemptHeadersDiagnostic) => {
      if (!lifetime.accepting) return;
      this.#recovery.receivedHeaders(event.requestId, event.attempt);
      options.onHttpAttemptHeaders?.(event);
    };
    const upstream =
      options.upstream ??
      new FetchAccountUpstream(
        undefined,
        undefined,
        undefined,
        options.onHttpAttemptFailure,
        onHttpAttemptHeaders,
        undefined,
        undefined,
        undefined,
        options.onHttpErrorResponseBody,
      );
    const unaryUpstream =
      options.unaryUpstream ??
      new FetchAccountUnaryUpstream(
        undefined,
        undefined,
        undefined,
        options.onHttpAttemptFailure,
        onHttpAttemptHeaders,
        options.onHttpErrorResponseBody,
      );
    const websocketUpstream = options.websocketUpstream ?? new UndiciAccountWebSocketUpstream();
    const responseHandler = createAccountAwareResponsesHandler({
      selector,
      credentials,
      waitForQuotaReset: this.#features.quotaProbes,
      upstream: {
        send: (input) =>
          lifetime.accepting ? upstream.send(input) : Promise.reject(new Error("router-stopping")),
      },
      events,
      responseAnchors,
      ...(options.onSensitiveSseFailure === undefined
        ? {}
        : {
            onSensitiveSseFailure: (event) => {
              if (lifetime.accepting) options.onSensitiveSseFailure?.(event);
            },
          }),
      ...(tokenUsage === undefined ? {} : { tokenUsage }),
      ...(responseMetadata === undefined ? {} : { responseMetadata }),
      ...(protocolTrace === undefined ? {} : { protocolTrace }),
      ...(retryPolicy === undefined ? {} : { retryPolicy }),
    });
    const responses: typeof responseHandler = (request) =>
      this.#requestScope(lifetime, request.requestId, request.signal, async () => {
        if (
          continuationGuard !== undefined &&
          !(await continuationGuard.allows(request.headers["x-codex-turn-metadata"]))
        )
          return blockedContinuationResponse();
        return responseHandler(request);
      });
    const models = createModelCatalogProvider(() => Promise.resolve(LOCAL_MODELS));
    const unaryHandler = createAccountAwareUnaryHandler({
      selector,
      credentials,
      upstream: {
        send: (input) =>
          lifetime.accepting
            ? unaryUpstream.send(input)
            : Promise.reject(new Error("router-stopping")),
      },
      events,
      ...(responseMetadata === undefined ? {} : { responseMetadata }),
      ...(protocolTrace === undefined ? {} : { protocolTrace }),
      ...(retryPolicy === undefined ? {} : { retryPolicy }),
    });
    const unary: typeof unaryHandler = (request) =>
      this.#requestScope(lifetime, request.requestId, request.signal, async () => {
        const metadata = request.headers["x-codex-turn-metadata"];
        if (
          continuationGuard !== undefined &&
          (request.route === "responses-compact" || metadata !== undefined) &&
          !(await continuationGuard.allows(metadata))
        )
          return blockedContinuationResponse();
        return unaryHandler(request);
      });
    const prewarmHandler = createAccountAwareWebSocketPrewarmHandler({
      selector,
      credentials,
      upstream: {
        connect: (input) =>
          lifetime.accepting
            ? websocketUpstream.connect(input)
            : Promise.reject(new Error("router-stopping")),
      },
      events,
      responseAnchors,
      ...(retryPolicy === undefined ? {} : { retryPolicy }),
      ...(protocolTrace === undefined ? {} : { protocolTrace }),
    });
    const nativePrewarm: typeof prewarmHandler = (connection, payload, requestId) =>
      this.#requestScope(lifetime, requestId, connection.signal, async () => {
        if (
          continuationGuard !== undefined &&
          !(await continuationGuard.allowsPrewarm(payload, connection.upstreamHeaders))
        ) {
          const rejection = JSON.parse(blockedContinuationResponse().body) as {
            error: { code: string; message: string; type: string };
          };
          await connection.sendText(JSON.stringify({ type: "error", ...rejection }));
          await connection.close(1008, "stopped turn cannot be resumed");
          return;
        }
        return prewarmHandler(connection, payload, requestId);
      });
    return new LoopbackCodexRouterServer({
      host: options.host,
      port: options.port,
      clientTokenVerifier: createConstantTimeTokenVerifier(options.localToken),
      clientTokenHeader: CODEX_SWITCHER_CLIENT_TOKEN_HEADER,
      webSocketResponses: this.#features.webSocketResponses,
      ...(protocolTrace === undefined ? {} : { protocolTrace }),
      ...(options.verifyNativeBearer === undefined
        ? {}
        : { nativeBearerVerifier: { verify: options.verifyNativeBearer } }),
      ...(options.onRequestBodyEvent === undefined
        ? {}
        : { onRequestBodyEvent: options.onRequestBodyEvent }),
      ...(options.onLocalRouteRejection === undefined
        ? {}
        : { onLocalRouteRejection: options.onLocalRouteRejection }),
      ...(options.onLocalAdmissionRejection === undefined
        ? {}
        : { onLocalAdmissionRejection: options.onLocalAdmissionRejection }),
      models: (request) =>
        lifetime.accepting
          ? (options.modelCatalog ?? models).list(request)
          : Promise.reject(new Error("router-stopping")),
      responses,
      unary,
      ...(this.#features.webSocketResponses
        ? {
            websocket: {
              paths: [
                "/v1/responses",
                `${CODEX_BACKEND_BASE_PATH}/responses`,
                `${CODEX_BACKEND_BASE_PATH}/guardian`,
                `${CODEX_BACKEND_BASE_PATH}/guardian-classifier`,
              ],
              ...(options.onRequestBodyEvent === undefined
                ? {}
                : { onRequestBodyEvent: options.onRequestBodyEvent }),
              onMessage: createWebSocketHttpBridge({
                responses,
                nativePrewarm,
                ...(protocolTrace === undefined ? {} : { protocolTrace }),
                ...(options.onRequestBodyEvent === undefined
                  ? {}
                  : { onRequestBodyEvent: options.onRequestBodyEvent }),
                ...(options.onSensitiveLocalMessage === undefined
                  ? {}
                  : { onSensitiveLocalMessage: options.onSensitiveLocalMessage }),
              }),
            },
          }
        : {}),
    });
  }

  #trackLocal<T>(lifetime: RouterLocalLifetime, operation: () => T | Promise<T>): Promise<T> {
    const pending = (async () => operation())();
    lifetime.pending.add(pending);
    void pending.finally(() => lifetime.pending.delete(pending)).catch(() => undefined);
    return pending;
  }

  #disposeScope(lifetime: RouterLocalLifetime, scope: RouterRequestScope): void {
    scope.signal.removeEventListener("abort", scope.onAbort);
    if (lifetime.requests.get(scope.requestId) === scope) {
      lifetime.requests.delete(scope.requestId);
      if (lifetime === this.#lifetime) this.#recovery.finish(scope.requestId);
    }
  }

  #cancelScope(lifetime: RouterLocalLifetime, scope: RouterRequestScope): void {
    if (lifetime.requests.get(scope.requestId) !== scope) return;
    const reason = lifetime.accepting ? "request-cancelled" : "router-stopping";
    if (lifetime === this.#lifetime) {
      this.#reportRecoveryStop(this.#recovery.stop(scope.requestId, reason));
    }
    this.#disposeScope(lifetime, scope);
    if (!scope.accepted) return;
    void this.#trackLocal(lifetime, () =>
      this.#options.events.append({
        requestId: routingRequestId(scope.requestId),
        kind: "request-cancelled",
        ...(scope.accountId === undefined ? {} : { accountId: scope.accountId }),
        ...(scope.operationKind === undefined ? {} : { operationKind: scope.operationKind }),
        occurredAt: new Date().toISOString(),
        reasonCode: reason,
      }),
    ).catch(() => undefined);
  }

  #reportRecoveryStop(result: RouterRecoveryStop | undefined): void {
    if (result === undefined) return;
    try {
      this.#options.onRecoveryStopped?.(result);
    } catch {
      // Logging must not alter request handling or cancellation.
    }
  }

  #record(lifetime: RouterLocalLifetime, event: RoutingEvent): Promise<void> {
    if (!lifetime.accepting) return Promise.resolve();
    const scope = lifetime.requests.get(event.requestId);
    if (scope === undefined) return Promise.resolve();
    if (event.kind === "request-accepted") {
      scope.accepted = true;
      scope.operationKind = event.operationKind;
    }
    if (event.accountId !== undefined) scope.accountId = event.accountId;
    if (TERMINAL_ROUTING_EVENTS.has(event.kind)) {
      if (event.kind !== "request-completed") {
        const code =
          event.kind === "request-cancelled"
            ? "request-cancelled"
            : (event.reasonCode ?? "unknown");
        this.#reportRecoveryStop(this.#recovery.stop(event.requestId, code));
      }
      this.#disposeScope(lifetime, scope);
    }
    return this.#trackLocal(lifetime, () => this.#options.events.append(event));
  }

  #requestScope<T>(
    lifetime: RouterLocalLifetime,
    requestId: string,
    signal: AbortSignal,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!lifetime.accepting) return Promise.reject(new Error("router-stopping"));
    const scope: RouterRequestScope = {
      requestId,
      signal,
      accepted: false,
      accountId: undefined,
      operationKind: undefined,
      onAbort: () => this.#cancelScope(lifetime, scope),
    };
    lifetime.requests.set(requestId, scope);
    signal.addEventListener("abort", scope.onAbort, { once: true });
    if (signal.aborted) scope.onAbort();
    return operation()
      .catch(async (error: unknown) => {
        if (scope.accepted && lifetime.accepting) {
          await this.#record(lifetime, {
            requestId: routingRequestId(requestId),
            kind: "request-failed",
            occurredAt: new Date().toISOString(),
            reasonCode: "local-handler-failed",
            ...(scope.accountId === undefined ? {} : { accountId: scope.accountId }),
          }).catch(() => undefined);
        } else this.#disposeScope(lifetime, scope);
        throw error;
      })
      .finally(() => {
        if (!scope.accepted) this.#disposeScope(lifetime, scope);
      });
  }

  public get status() {
    return this.#server.status;
  }

  public get recoveries() {
    return this.#recovery.snapshot();
  }

  public get lastRecoveryStop() {
    return this.#recovery.lastStop;
  }

  public connection(): DesktopRouterConnection | null {
    const address = this.#server.status.address;
    if (this.#server.status.state !== "running" || address === null) return null;
    return {
      baseUrl: `http://${this.#host}:${String(address.port)}${CODEX_BACKEND_BASE_PATH}`,
      bearerToken: this.#token,
      supportsWebSockets: this.#features.webSocketResponses,
      ...(this.#options.verifyNativeBearer === undefined ? {} : { nativeProviderDiagnostic: true }),
    };
  }

  public start(): Promise<void> {
    if (this.#stopping !== undefined || this.#server.status.state !== "stopped") {
      return Promise.reject(
        new Error(`Cannot start router from ${this.#server.status.state} state`),
      );
    }
    this.#lifetime = localLifetime();
    this.#server = this.#createServer(this.#lifetime);
    return this.#server.start();
  }

  public stop(): Promise<void> {
    if (this.#stopping !== undefined) return this.#stopping;
    const lifetime = this.#lifetime;
    lifetime.accepting = false;
    lifetime.shutdown.abort();
    for (const scope of [...lifetime.requests.values()]) this.#cancelScope(lifetime, scope);
    this.#recovery.clear();
    const stop = (async () => {
      try {
        await this.#server.stop();
      } finally {
        while (lifetime.pending.size > 0) await Promise.allSettled([...lifetime.pending]);
      }
    })();
    this.#stopping = stop;
    void stop
      .finally(() => {
        if (this.#stopping === stop) this.#stopping = undefined;
      })
      .catch(() => undefined);
    return stop;
  }
}
