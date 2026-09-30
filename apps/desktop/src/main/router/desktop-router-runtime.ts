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
  type RoutingEventSink,
} from "@codex-switcher/router";
import {
  CODEX_SWITCHER_CLIENT_TOKEN_HEADER,
  DEFAULT_PROTOCOL_FEATURE_FLAGS,
  type ProtocolFeatureFlags,
} from "@codex-switcher/codex-integration";

import type { LifecycleService } from "../bootstrap/service-lifecycle.js";
import { GPT_61_SOL_CODEX_MODEL } from "./codex-emergency-models.js";
import { FetchAccountUnaryUpstream, FetchAccountUpstream } from "./fetch-account-upstream.js";
import { UndiciAccountWebSocketUpstream } from "./undici-account-websocket-upstream.js";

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
  readonly onLocalRouteRejection?: (event: LocalRouteRejectionEvent) => void;
  readonly onLocalAdmissionRejection?: (event: LocalAdmissionRejectionEvent) => void;
  readonly protocolTrace?: RouterProtocolTraceSink;
  readonly modelCatalog?: ModelCatalogProvider;
  readonly retryPolicy?: () => Promise<{
    readonly retryTransientErrors: boolean;
    readonly retryCapacityErrors: boolean;
    readonly maxAttempts: number;
    readonly maxAttemptsPerAccount: number;
    readonly recoveryTimeoutMs?: number;
    readonly retryIntervalMs?: number;
  }>;
}

export interface DesktopRouterConnection {
  readonly baseUrl: string;
  readonly bearerToken: string;
  readonly supportsWebSockets: boolean;
}

export class DesktopRouterRuntime implements LifecycleService {
  readonly name = "desktop-router-runtime";
  readonly #server: LoopbackCodexRouterServer;
  readonly #token: string;
  readonly #host: "127.0.0.1";
  readonly #features: ProtocolFeatureFlags;

  public constructor(options: DesktopRouterRuntimeOptions) {
    this.#token = options.localToken;
    this.#host = options.host;
    this.#features = options.features ?? DEFAULT_PROTOCOL_FEATURE_FLAGS;
    const responses = createAccountAwareResponsesHandler({
      selector: options.selector,
      credentials: options.credentials,
      upstream: options.upstream ?? new FetchAccountUpstream(),
      events: options.events,
      responseAnchors: options.responseAnchors,
      ...(options.tokenUsage === undefined ? {} : { tokenUsage: options.tokenUsage }),
      ...(options.responseMetadata === undefined
        ? {}
        : { responseMetadata: options.responseMetadata }),
      ...(options.protocolTrace === undefined ? {} : { protocolTrace: options.protocolTrace }),
      ...(options.retryPolicy === undefined ? {} : { retryPolicy: options.retryPolicy }),
    });
    const models = createModelCatalogProvider(() => Promise.resolve(LOCAL_MODELS));
    const unary = createAccountAwareUnaryHandler({
      selector: options.selector,
      credentials: options.credentials,
      upstream: options.unaryUpstream ?? new FetchAccountUnaryUpstream(),
      events: options.events,
      ...(options.responseMetadata === undefined
        ? {}
        : { responseMetadata: options.responseMetadata }),
      ...(options.protocolTrace === undefined ? {} : { protocolTrace: options.protocolTrace }),
      ...(options.retryPolicy === undefined ? {} : { retryPolicy: options.retryPolicy }),
    });
    const nativePrewarm = createAccountAwareWebSocketPrewarmHandler({
      selector: options.selector,
      credentials: options.credentials,
      upstream: options.websocketUpstream ?? new UndiciAccountWebSocketUpstream(),
      events: options.events,
      responseAnchors: options.responseAnchors,
      ...(options.retryPolicy === undefined ? {} : { retryPolicy: options.retryPolicy }),
      ...(options.protocolTrace === undefined ? {} : { protocolTrace: options.protocolTrace }),
    });
    this.#server = new LoopbackCodexRouterServer({
      host: options.host,
      port: options.port,
      clientTokenVerifier: createConstantTimeTokenVerifier(options.localToken),
      clientTokenHeader: CODEX_SWITCHER_CLIENT_TOKEN_HEADER,
      ...(options.onRequestBodyEvent === undefined
        ? {}
        : { onRequestBodyEvent: options.onRequestBodyEvent }),
      ...(options.onLocalRouteRejection === undefined
        ? {}
        : { onLocalRouteRejection: options.onLocalRouteRejection }),
      ...(options.onLocalAdmissionRejection === undefined
        ? {}
        : { onLocalAdmissionRejection: options.onLocalAdmissionRejection }),
      models: (request) => (options.modelCatalog ?? models).list(request),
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
                ...(options.protocolTrace === undefined
                  ? {}
                  : { protocolTrace: options.protocolTrace }),
                ...(options.onRequestBodyEvent === undefined
                  ? {}
                  : { onRequestBodyEvent: options.onRequestBodyEvent }),
              }),
            },
          }
        : {}),
    });
  }

  public get status() {
    return this.#server.status;
  }

  public connection(): DesktopRouterConnection | null {
    const address = this.#server.status.address;
    if (this.#server.status.state !== "running" || address === null) return null;
    return {
      baseUrl: `http://${this.#host}:${String(address.port)}${CODEX_BACKEND_BASE_PATH}`,
      bearerToken: this.#token,
      supportsWebSockets: this.#features.webSocketResponses,
    };
  }

  public start(): Promise<void> {
    return this.#server.start();
  }

  public stop(): Promise<void> {
    return this.#server.stop();
  }
}
