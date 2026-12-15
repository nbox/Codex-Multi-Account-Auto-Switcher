import type { AccountId } from "@codex-switcher/core";

import { extractOAuthIdentity, type OAuthIdentity } from "../identity/identity-extractor.js";
import {
  launchOAuthFlowInBrowser,
  type OAuthBrowserPort,
  type OAuthBrowserLaunchOutcome,
} from "../oauth/browser-launch.js";
import type { OAuthCallbackResult } from "../oauth/callback.js";
import {
  startOAuthCallbackRouterServer,
  type OAuthCallbackBinding,
  type OAuthCallbackDispatch,
  type OAuthCallbackDispatcher,
  type OAuthCallbackServer,
  type OAuthProtocolScheme,
} from "../oauth/node-callback-server.js";
import { MANAGED_OAUTH_CALLBACK } from "../oauth/oauth-constants.js";
import {
  OAuthFlowRegistry,
  type OAuthFlowId,
  type OAuthFlowStart,
} from "../oauth/oauth-flow-registry.js";
import { exchangeAuthorizationCode, type OAuthTokenCredential } from "../oauth/token-exchange.js";
import type { AccountEnrollmentResult, AccountEnrollmentService } from "./account-enrollment.js";

export type AccountAuthorizationErrorCode =
  "AUTHORIZATION_CANCELLED" | "AUTHORIZATION_FAILED" | "AUTHORIZATION_SERVICE_DISPOSED";

export class AccountAuthorizationError extends Error {
  public constructor(
    public readonly code: AccountAuthorizationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AccountAuthorizationError";
  }
}

export interface AuthorizeAccountInput {
  readonly targetAccountId?: AccountId;
  readonly signal?: AbortSignal;
}

export interface AccountAuthorizationResult extends AccountEnrollmentResult {
  readonly browser: "opened" | "manual-required";
}

export interface AccountAuthorizationStart {
  readonly flowId: OAuthFlowId;
  readonly authorizationUrl: string;
  readonly browser: "opened" | "manual-required";
  readonly result: Promise<AccountAuthorizationResult>;
}

export interface AccountAuthorizationServiceOptions {
  readonly browser: OAuthBrowserPort;
  readonly enrollment: AccountEnrollmentService;
  readonly registry?: OAuthFlowRegistry;
  readonly binding?: OAuthCallbackBinding;
  readonly protocolScheme?: OAuthProtocolScheme;
  readonly startCallbackServer?: (
    dispatch: OAuthCallbackDispatcher,
    binding: OAuthCallbackBinding,
  ) => Promise<OAuthCallbackServer>;
  readonly exchange?: (input: {
    readonly authorizationCode: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
    readonly signal?: AbortSignal;
  }) => Promise<OAuthTokenCredential>;
  readonly extractIdentity?: (credential: OAuthTokenCredential) => OAuthIdentity;
}

interface PendingFlow {
  readonly flow: OAuthFlowStart;
  readonly callback: Promise<OAuthCallbackResult>;
  resolve: (result: OAuthCallbackResult) => void;
  readonly controller: AbortController;
  readonly removeExternalAbort: () => void;
}

function waitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) {
    return Promise.reject(
      new AccountAuthorizationError("AUTHORIZATION_CANCELLED", "Authorization was cancelled"),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(
        new AccountAuthorizationError("AUTHORIZATION_CANCELLED", "Authorization was cancelled"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error("Authorization failed"));
      },
    );
  });
}

/** Coordinates concurrent browser OAuth flows over one caller-owned callback listener. */
export class AccountAuthorizationService {
  readonly #browser: OAuthBrowserPort;
  readonly #enrollment: AccountEnrollmentService;
  readonly #registry: OAuthFlowRegistry;
  readonly #binding: OAuthCallbackBinding;
  readonly #startCallbackServer: NonNullable<
    AccountAuthorizationServiceOptions["startCallbackServer"]
  >;
  readonly #exchange: NonNullable<AccountAuthorizationServiceOptions["exchange"]>;
  readonly #extractIdentity: NonNullable<AccountAuthorizationServiceOptions["extractIdentity"]>;
  readonly #pending = new Map<OAuthFlowId, PendingFlow>();
  #listener: OAuthCallbackServer | undefined;
  #listenerStart: Promise<OAuthCallbackServer> | undefined;
  #disposed = false;

  public constructor(options: AccountAuthorizationServiceOptions) {
    this.#browser = options.browser;
    this.#enrollment = options.enrollment;
    this.#registry = options.registry ?? new OAuthFlowRegistry();
    this.#binding = options.binding ?? MANAGED_OAUTH_CALLBACK;
    const protocolScheme = options.protocolScheme;
    this.#startCallbackServer =
      options.startCallbackServer ??
      ((dispatch, binding) =>
        startOAuthCallbackRouterServer(
          dispatch,
          binding,
          protocolScheme === undefined ? {} : { protocolScheme },
        ));
    this.#exchange =
      options.exchange ??
      ((input) =>
        exchangeAuthorizationCode({
          authorizationCode: input.authorizationCode,
          codeVerifier: input.codeVerifier,
          redirectUri: input.redirectUri,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        }));
    this.#extractIdentity =
      options.extractIdentity ??
      ((credential) => extractOAuthIdentity(credential.accessToken, credential.idToken));
  }

  public async authorize(input: AuthorizeAccountInput = {}): Promise<AccountAuthorizationResult> {
    const started = await this.start(input);
    return started.result;
  }

  public async start(input: AuthorizeAccountInput = {}): Promise<AccountAuthorizationStart> {
    if (this.#disposed) {
      throw new AccountAuthorizationError(
        "AUTHORIZATION_SERVICE_DISPOSED",
        "Authorization service is disposed",
      );
    }
    const flow = this.#registry.create();
    let resolveCallback!: (result: OAuthCallbackResult) => void;
    const callback = new Promise<OAuthCallbackResult>((resolve) => {
      resolveCallback = resolve;
    });
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    input.signal?.addEventListener("abort", onExternalAbort, { once: true });
    this.#pending.set(flow.flowId, {
      flow,
      callback,
      resolve: resolveCallback,
      controller,
      removeExternalAbort: () => input.signal?.removeEventListener("abort", onExternalAbort),
    });

    let launch: OAuthBrowserLaunchOutcome | undefined;
    try {
      await this.#ensureListener();
      this.#registry.markListening(flow.flowId);
      launch = await launchOAuthFlowInBrowser(this.#registry, flow, this.#browser);
      return {
        flowId: flow.flowId,
        authorizationUrl: flow.authorizationUrl,
        browser: launch.type === "browser-opened" ? "opened" : "manual-required",
        result: this.#complete(flow, callback, input, controller, launch),
      };
    } catch (error) {
      await this.#failStart(flow.flowId, error);
      throw error instanceof Error
        ? error
        : new AccountAuthorizationError("AUTHORIZATION_FAILED", "Authorization failed");
    }
  }

  public cancel(flowId: OAuthFlowId): boolean {
    const pending = this.#pending.get(flowId);
    if (pending === undefined) return false;
    pending.controller.abort();
    pending.resolve({ type: "failure", code: "listener-cancelled" });
    return true;
  }

  public cancelAll(): number {
    let cancelled = 0;
    for (const flowId of [...this.#pending.keys()]) {
      if (this.cancel(flowId)) cancelled += 1;
    }
    return cancelled;
  }

  public get pendingCount(): number {
    return this.#pending.size;
  }

  async #complete(
    flow: OAuthFlowStart,
    callback: Promise<OAuthCallbackResult>,
    input: AuthorizeAccountInput,
    controller: AbortController,
    launch: OAuthBrowserLaunchOutcome,
  ): Promise<AccountAuthorizationResult> {
    try {
      const callbackResult = await waitWithAbort(callback, controller.signal);
      if (callbackResult.type !== "authorization-code") {
        if (controller.signal.aborted || callbackResult.code === "listener-cancelled") {
          throw new AccountAuthorizationError(
            "AUTHORIZATION_CANCELLED",
            "Authorization was cancelled",
          );
        }
        throw new AccountAuthorizationError(
          "AUTHORIZATION_FAILED",
          "Authorization callback was rejected",
        );
      }
      const exchangeInput = this.#registry.takeExchangeInput(flow.flowId);
      const credential = await this.#exchange({
        ...exchangeInput,
        signal: controller.signal,
      });
      const enrollment = await this.#enrollment.enroll(
        {
          credential,
          identity: this.#extractIdentity(credential),
          ...(input.targetAccountId === undefined
            ? {}
            : { targetAccountId: input.targetAccountId }),
        },
        controller.signal,
      );
      this.#registry.complete(flow.flowId);
      return {
        ...enrollment,
        browser: launch.type === "browser-opened" ? "opened" : "manual-required",
      };
    } catch (error) {
      const snapshot = this.#safeSnapshot(flow.flowId);
      if (
        snapshot !== undefined &&
        !["cancelled", "completed", "failed", "timed-out"].includes(snapshot)
      ) {
        if (
          error instanceof AccountAuthorizationError &&
          error.code === "AUTHORIZATION_CANCELLED"
        ) {
          this.#registry.cancel(flow.flowId);
        } else {
          this.#registry.fail(flow.flowId);
        }
      }
      throw error instanceof Error
        ? error
        : new AccountAuthorizationError("AUTHORIZATION_FAILED", "Authorization failed");
    } finally {
      this.#pending.get(flow.flowId)?.removeExternalAbort();
      this.#pending.delete(flow.flowId);
      if (this.#pending.size === 0) await this.#closeListener();
    }
  }

  async #failStart(flowId: OAuthFlowId, error: unknown): Promise<void> {
    const pending = this.#pending.get(flowId);
    pending?.removeExternalAbort();
    this.#pending.delete(flowId);
    const snapshot = this.#safeSnapshot(flowId);
    if (
      snapshot !== undefined &&
      !["cancelled", "completed", "failed", "timed-out"].includes(snapshot)
    ) {
      if (error instanceof AccountAuthorizationError && error.code === "AUTHORIZATION_CANCELLED") {
        this.#registry.cancel(flowId);
      } else {
        this.#registry.fail(flowId);
      }
    }
    if (this.#pending.size === 0) await this.#closeListener();
  }

  public async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const pending of this.#pending.values()) {
      pending.resolve({ type: "failure", code: "listener-cancelled" });
    }
    await this.#closeListener();
    this.#registry.dispose();
    await this.#enrollment.dispose();
  }

  async #ensureListener(): Promise<OAuthCallbackServer> {
    if (this.#listener !== undefined) return this.#listener;
    if (this.#listenerStart !== undefined) return this.#listenerStart;
    const dispatch: OAuthCallbackDispatcher = (requestTarget) => this.#dispatch(requestTarget);
    this.#listenerStart = this.#startCallbackServer(dispatch, this.#binding);
    try {
      const listener = await this.#listenerStart;
      this.#listener = listener;
      void listener.result.then((result) => {
        if (result.type === "failure") {
          for (const pending of this.#pending.values()) pending.resolve(result);
        }
        if (this.#listener === listener) this.#listener = undefined;
      });
      return listener;
    } finally {
      this.#listenerStart = undefined;
    }
  }

  #dispatch(requestTarget: string): OAuthCallbackDispatch {
    const routed = this.#registry.routeCallback(requestTarget);
    if (routed.type === "matched") {
      this.#pending.get(routed.flowId)?.resolve(routed.callback);
      return { callback: routed.callback, terminal: false };
    }
    return { callback: routed.callback, terminal: false };
  }

  async #closeListener(): Promise<void> {
    const listener = this.#listener;
    this.#listener = undefined;
    if (listener !== undefined) await listener.close();
  }

  #safeSnapshot(flowId: OAuthFlowId): string | undefined {
    try {
      return this.#registry.snapshot(flowId).state;
    } catch {
      return undefined;
    }
  }
}
