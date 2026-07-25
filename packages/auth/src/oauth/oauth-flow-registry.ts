import { randomUUID } from "node:crypto";

import { parseOAuthCallback, type OAuthCallbackResult } from "./callback.js";
import {
  createOAuthAuthorizationRequest,
  type OAuthAuthorizationRequest,
  type CreateOAuthAuthorizationRequestOptions,
} from "./pkce.js";
import {
  transitionOAuthFlow,
  type OAuthFlowState,
  OAuthFlowTransitionError,
} from "./oauth-flow-state.js";

const FLOW_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_COLLISION_ATTEMPTS = 8;
const DEFAULT_MAX_ACTIVE_FLOWS = 8;
const DEFAULT_MAX_RETAINED_FLOWS = 32;

export type OAuthFlowRegistryErrorCode =
  | "FLOW_CAPACITY_REACHED"
  | "FLOW_DISPOSED"
  | "FLOW_ID_COLLISION"
  | "FLOW_NOT_FOUND"
  | "FLOW_NOT_READY_FOR_EXCHANGE";

export class OAuthFlowRegistryError extends Error {
  public constructor(
    public readonly code: OAuthFlowRegistryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OAuthFlowRegistryError";
  }
}

export type OAuthFlowId = string & { readonly OAuthFlowId: unique symbol };

export interface OAuthFlowStart {
  readonly authorizationUrl: string;
  readonly flowId: OAuthFlowId;
  readonly redirectUri: string;
}

export interface OAuthFlowSnapshot {
  readonly flowId: OAuthFlowId;
  readonly state: OAuthFlowState;
}

export interface OAuthExchangeInput {
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
}

export type OAuthCallbackRoutingResult =
  | {
      readonly type: "matched";
      readonly flowId: OAuthFlowId;
      readonly callback: OAuthCallbackResult;
    }
  | {
      readonly type: "unmatched";
      readonly callback: Extract<OAuthCallbackResult, { readonly type: "failure" }>;
    };

export interface OAuthFlowRegistryOptions {
  readonly createAuthorizationRequest?: (
    options?: CreateOAuthAuthorizationRequestOptions,
  ) => OAuthAuthorizationRequest;
  readonly createFlowId?: () => string;
  readonly maxActiveFlows?: number;
  readonly maxRetainedFlows?: number;
}

interface OAuthFlowRecord {
  authorizationCode: string | undefined;
  authorizationRequest: OAuthAuthorizationRequest | undefined;
  readonly flowId: OAuthFlowId;
  state: OAuthFlowState;
}

const stateValidatedFailureCodes = new Set([
  "ambiguous-response",
  "duplicate-code",
  "invalid-code",
  "missing-code",
  "provider-error",
]);

function isTerminal(state: OAuthFlowState): boolean {
  return ["cancelled", "completed", "failed", "timed-out"].includes(state);
}

function isMatchedCallback(result: OAuthCallbackResult): boolean {
  return (
    result.type === "authorization-code" ||
    (result.type === "failure" && stateValidatedFailureCodes.has(result.code))
  );
}

function validateLimit(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1_024) {
    throw new TypeError(`${label} must be an integer from 1 through 1024`);
  }
  return value;
}

export class OAuthFlowRegistry {
  readonly #createAuthorizationRequest: NonNullable<
    OAuthFlowRegistryOptions["createAuthorizationRequest"]
  >;
  readonly #createFlowId: NonNullable<OAuthFlowRegistryOptions["createFlowId"]>;
  readonly #maxActiveFlows: number;
  readonly #maxRetainedFlows: number;
  readonly #records = new Map<OAuthFlowId, OAuthFlowRecord>();
  #disposed = false;

  public constructor(options: OAuthFlowRegistryOptions = {}) {
    this.#createAuthorizationRequest =
      options.createAuthorizationRequest ?? createOAuthAuthorizationRequest;
    this.#createFlowId = options.createFlowId ?? randomUUID;
    this.#maxActiveFlows = validateLimit(
      options.maxActiveFlows ?? DEFAULT_MAX_ACTIVE_FLOWS,
      "maxActiveFlows",
    );
    this.#maxRetainedFlows = validateLimit(
      options.maxRetainedFlows ?? DEFAULT_MAX_RETAINED_FLOWS,
      "maxRetainedFlows",
    );
    if (this.#maxRetainedFlows < this.#maxActiveFlows) {
      throw new TypeError("maxRetainedFlows must be at least maxActiveFlows");
    }
  }

  public create(options: CreateOAuthAuthorizationRequestOptions = {}): OAuthFlowStart {
    this.#assertOpen();
    if (this.#activeCount() >= this.#maxActiveFlows) {
      throw new OAuthFlowRegistryError(
        "FLOW_CAPACITY_REACHED",
        "Too many OAuth flows are already active",
      );
    }
    this.#pruneTerminalRecords();

    for (let attempt = 0; attempt < MAX_COLLISION_ATTEMPTS; attempt += 1) {
      const flowIdCandidate = this.#createFlowId();
      if (!FLOW_ID_PATTERN.test(flowIdCandidate)) {
        throw new TypeError("OAuth flow ID factory must return a canonical UUID v4");
      }
      const flowId = flowIdCandidate as OAuthFlowId;
      const authorizationRequest = this.#createAuthorizationRequest(options);
      const duplicateState = [...this.#records.values()].some(
        (record) => record.authorizationRequest?.state === authorizationRequest.state,
      );
      if (this.#records.has(flowId) || duplicateState) continue;

      this.#records.set(flowId, {
        authorizationCode: undefined,
        authorizationRequest,
        flowId,
        state: "created",
      });
      return {
        authorizationUrl: authorizationRequest.authorizationUrl,
        flowId,
        redirectUri: authorizationRequest.redirectUri,
      };
    }
    throw new OAuthFlowRegistryError(
      "FLOW_ID_COLLISION",
      "Could not allocate an isolated OAuth flow",
    );
  }

  public markListening(flowId: OAuthFlowId): OAuthFlowSnapshot {
    return this.#transition(flowId, "listening");
  }

  public markBrowserOpened(flowId: OAuthFlowId): OAuthFlowSnapshot {
    return this.#transition(flowId, "browser-opened");
  }

  public acceptCallback(flowId: OAuthFlowId, requestTarget: string): OAuthCallbackResult {
    this.#assertOpen();
    const record = this.#require(flowId);
    const request = record.authorizationRequest;
    if (request === undefined || isTerminal(record.state)) {
      return { type: "failure", code: "state-mismatch" };
    }
    const callback = parseOAuthCallback({
      expectedState: request.state,
      requestTarget,
    });
    if (isMatchedCallback(callback)) this.#applyMatchedCallback(record, callback);
    return callback;
  }

  public routeCallback(requestTarget: string): OAuthCallbackRoutingResult {
    this.#assertOpen();
    let unmatched: Extract<OAuthCallbackResult, { readonly type: "failure" }> = {
      type: "failure",
      code: "state-mismatch",
    };
    for (const record of this.#records.values()) {
      if (record.authorizationRequest === undefined || isTerminal(record.state)) continue;
      const callback = parseOAuthCallback({
        expectedState: record.authorizationRequest.state,
        requestTarget,
      });
      if (isMatchedCallback(callback)) {
        this.#applyMatchedCallback(record, callback);
        return { type: "matched", flowId: record.flowId, callback };
      }
      if (callback.type === "failure" && callback.code !== "state-mismatch") {
        unmatched = callback;
      }
    }
    return { type: "unmatched", callback: unmatched };
  }

  public takeExchangeInput(flowId: OAuthFlowId): OAuthExchangeInput {
    this.#assertOpen();
    const record = this.#require(flowId);
    if (
      record.state !== "callback-received" ||
      record.authorizationCode === undefined ||
      record.authorizationRequest === undefined
    ) {
      throw new OAuthFlowRegistryError(
        "FLOW_NOT_READY_FOR_EXCHANGE",
        "OAuth flow is not ready for token exchange",
      );
    }
    const exchangeInput = {
      authorizationCode: record.authorizationCode,
      codeVerifier: record.authorizationRequest.codeVerifier,
      redirectUri: record.authorizationRequest.redirectUri,
    };
    record.state = transitionOAuthFlow(record.state, "exchanging");
    record.authorizationCode = undefined;
    record.authorizationRequest = undefined;
    return exchangeInput;
  }

  public complete(flowId: OAuthFlowId): OAuthFlowSnapshot {
    return this.#transitionAndWipe(flowId, "completed");
  }

  public fail(flowId: OAuthFlowId): OAuthFlowSnapshot {
    return this.#transitionAndWipe(flowId, "failed");
  }

  public cancel(flowId: OAuthFlowId): OAuthFlowSnapshot {
    return this.#transitionAndWipe(flowId, "cancelled");
  }

  public timeout(flowId: OAuthFlowId): OAuthFlowSnapshot {
    return this.#transitionAndWipe(flowId, "timed-out");
  }

  public snapshot(flowId: OAuthFlowId): OAuthFlowSnapshot {
    this.#assertOpen();
    const record = this.#require(flowId);
    return { flowId: record.flowId, state: record.state };
  }

  public list(): readonly OAuthFlowSnapshot[] {
    this.#assertOpen();
    return [...this.#records.values()].map((record) => ({
      flowId: record.flowId,
      state: record.state,
    }));
  }

  public dispose(): void {
    if (this.#disposed) return;
    for (const record of this.#records.values()) {
      if (!isTerminal(record.state)) {
        try {
          record.state = transitionOAuthFlow(record.state, "cancelled");
        } catch (error) {
          if (!(error instanceof OAuthFlowTransitionError)) throw error;
        }
      }
      this.#wipe(record);
    }
    this.#records.clear();
    this.#disposed = true;
  }

  #applyMatchedCallback(record: OAuthFlowRecord, callback: OAuthCallbackResult): void {
    if (callback.type === "authorization-code") {
      record.state = transitionOAuthFlow(record.state, "callback-received");
      record.authorizationCode = callback.authorizationCode;
      return;
    }
    record.state = transitionOAuthFlow(record.state, "failed");
    this.#wipe(record);
  }

  #transition(flowId: OAuthFlowId, next: OAuthFlowState): OAuthFlowSnapshot {
    this.#assertOpen();
    const record = this.#require(flowId);
    record.state = transitionOAuthFlow(record.state, next);
    return { flowId: record.flowId, state: record.state };
  }

  #transitionAndWipe(flowId: OAuthFlowId, next: OAuthFlowState): OAuthFlowSnapshot {
    const snapshot = this.#transition(flowId, next);
    this.#wipe(this.#require(flowId));
    return snapshot;
  }

  #wipe(record: OAuthFlowRecord): void {
    record.authorizationCode = undefined;
    record.authorizationRequest = undefined;
  }

  #require(flowId: OAuthFlowId): OAuthFlowRecord {
    const record = this.#records.get(flowId);
    if (record === undefined) {
      throw new OAuthFlowRegistryError("FLOW_NOT_FOUND", "OAuth flow was not found");
    }
    return record;
  }

  #activeCount(): number {
    let count = 0;
    for (const record of this.#records.values()) {
      if (!isTerminal(record.state)) count += 1;
    }
    return count;
  }

  #pruneTerminalRecords(): void {
    if (this.#records.size < this.#maxRetainedFlows) return;
    for (const [flowId, record] of this.#records) {
      if (this.#records.size < this.#maxRetainedFlows) break;
      if (isTerminal(record.state)) this.#records.delete(flowId);
    }
    if (this.#records.size >= this.#maxRetainedFlows) {
      throw new OAuthFlowRegistryError(
        "FLOW_CAPACITY_REACHED",
        "OAuth flow history is at capacity",
      );
    }
  }

  #assertOpen(): void {
    if (this.#disposed) {
      throw new OAuthFlowRegistryError("FLOW_DISPOSED", "OAuth flow registry is disposed");
    }
  }
}
