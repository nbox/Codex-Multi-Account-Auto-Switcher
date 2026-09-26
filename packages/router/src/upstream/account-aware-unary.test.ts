import { describe, expect, it, vi } from "vitest";

import { accountId, type RoutingEvent } from "@codex-switcher/core";

import type { UnaryProxyRequest } from "../server/loopback-proxy-server.js";
import {
  createAccountAwareUnaryHandler,
  type AccountUnaryUpstreamPort,
} from "./account-aware-unary.js";
import type { AccountCredentialPort, AccountSelectionPort } from "./account-aware-responses.js";

const FIRST_ACCOUNT = accountId("00000000-0000-4000-8000-000000000801");
const SECOND_ACCOUNT = accountId("00000000-0000-4000-8000-000000000802");

type TestSelector = AccountSelectionPort & {
  readonly selected: ReturnType<typeof vi.fn<AccountSelectionPort["select"]>>;
  readonly accepted: ReturnType<typeof vi.fn>;
  readonly failed: ReturnType<typeof vi.fn>;
  readonly quotaFailed: ReturnType<typeof vi.fn>;
  readonly unsupported: ReturnType<typeof vi.fn>;
};

function request(overrides: Partial<UnaryProxyRequest> = {}): UnaryProxyRequest {
  return {
    requestId: "00000000-0000-4000-8000-000000000899",
    route: "images-generations",
    requestKind: "image-generation",
    body: { model: "gpt-image-1", prompt: "draw" },
    headers: { "content-type": "application/json" },
    signal: new AbortController().signal,
    ...overrides,
  };
}

function selectorFor(accounts: readonly (typeof FIRST_ACCOUNT)[]): TestSelector {
  const selected = vi.fn<AccountSelectionPort["select"]>(({ excludeAccountIds = [] }) =>
    Promise.resolve(
      accounts
        .filter((candidate) => !excludeAccountIds?.includes(candidate))
        .map((candidate) => ({
          accountId: candidate,
          providerAccountId: `provider-${candidate}`,
        }))[0] ?? null,
    ),
  );
  const accepted = vi.fn();
  const failed = vi.fn();
  const quotaFailed = vi.fn();
  const unsupported = vi.fn();
  return {
    select: selected,
    selected,
    recordAccepted: accepted,
    recordFailure: failed,
    recordQuotaFailure: quotaFailed,
    recordModelUnsupported: unsupported,
    accepted,
    failed,
    quotaFailed,
    unsupported,
  };
}

function credentials(): AccountCredentialPort {
  return {
    get: vi.fn((selectedAccount) =>
      Promise.resolve({
        accessToken: `token-${selectedAccount}`,
        providerAccountId: `provider-${selectedAccount}`,
      }),
    ),
  };
}

describe("createAccountAwareUnaryHandler", () => {
  it("selects an account and preserves the fixed route on a successful image request", async () => {
    const selector = selectorFor([FIRST_ACCOUNT]);
    const upstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>().mockResolvedValue({
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-codex-imagegen-request-id": "image-request-1",
        },
        body: JSON.stringify({ data: [{ b64_json: "opaque" }] }),
      }),
    };
    const handler = createAccountAwareUnaryHandler({
      selector,
      credentials: credentials(),
      upstream,
    });

    const response = await handler(request());

    expect(response.status).toBe(200);
    expect(upstream.send).toHaveBeenCalledTimes(1);
    expect(upstream.send.mock.calls[0]?.[0]).toMatchObject({
      route: "images-generations",
      accountId: FIRST_ACCOUNT,
      model: "gpt-image-1",
      body: { model: "gpt-image-1", prompt: "draw" },
    });
    expect(selector.selected).toHaveBeenCalledWith(
      expect.objectContaining({ modelCompatibility: "observed-rejections-only" }),
    );
    expect(selector.accepted).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: FIRST_ACCOUNT, responseStatus: 200 }),
    );
  });

  it("records unary completion only after the successful response body is drained", async () => {
    const events: RoutingEvent[] = [];
    const selector = selectorFor([FIRST_ACCOUNT]);
    const upstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>().mockResolvedValue({
        status: 200,
        headers: { "content-type": "application/json" },
        body: (async function* () {
          await Promise.resolve();
          yield Buffer.from('{"data":[]}', "utf8");
        })(),
      }),
    };
    const handler = createAccountAwareUnaryHandler({
      selector,
      credentials: credentials(),
      upstream,
      events: { append: (event) => void events.push(event) },
    });

    const response = await handler(request());
    expect(events.some((event) => event.kind === "request-completed")).toBe(false);
    expect(selector.accepted).not.toHaveBeenCalled();
    for await (const chunk of response.body as AsyncIterable<Uint8Array | string>) void chunk;
    expect(events.at(-1)).toMatchObject({ kind: "request-completed", reasonCode: "success" });
    expect(selector.accepted).toHaveBeenCalledOnce();
  });

  it("does not mark an account successful when a unary body is abandoned", async () => {
    const events: RoutingEvent[] = [];
    const selector = selectorFor([FIRST_ACCOUNT]);
    const handler = createAccountAwareUnaryHandler({
      selector,
      credentials: credentials(),
      upstream: {
        send: () =>
          Promise.resolve({
            status: 200,
            headers: { "content-type": "application/json" },
            body: (async function* () {
              yield Buffer.from("{", "utf8");
              await new Promise<void>(() => undefined);
            })(),
          }),
      },
      events: { append: (event) => void events.push(event) },
    });

    const response = await handler(request());
    const iterator = (response.body as AsyncIterable<Uint8Array | string>)[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return?.();

    expect(selector.accepted).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({
      kind: "request-interrupted",
      reasonCode: "response-body-interrupted",
    });
  });

  it("fails over only after an explicit quota rejection", async () => {
    const selector = selectorFor([FIRST_ACCOUNT, SECOND_ACCOUNT]);
    const upstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>((input) =>
        Promise.resolve(
          input.accountId === FIRST_ACCOUNT
            ? {
                status: 429,
                headers: { "content-type": "application/json", "retry-after": "5" },
                body: JSON.stringify({ error: { code: "usage_limit_reached" } }),
              }
            : {
                status: 200,
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ data: [] }),
              },
        ),
      ),
    };
    const handler = createAccountAwareUnaryHandler({
      selector,
      credentials: credentials(),
      upstream,
      retryPolicy: () => Promise.resolve({ maxAttempts: 10 }),
    });

    const response = await handler(request());

    expect(response.status).toBe(200);
    expect(upstream.send.mock.calls.map(([input]) => input.accountId)).toEqual([
      FIRST_ACCOUNT,
      SECOND_ACCOUNT,
    ]);
    expect(selector.quotaFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: FIRST_ACCOUNT,
        model: "gpt-image-1",
        kind: "quota-exhausted",
        cooldownMs: 5_000,
      }),
    );
  });

  it("refreshes one rejected credential but never replays an ambiguous transport result", async () => {
    const selector = selectorFor([FIRST_ACCOUNT, SECOND_ACCOUNT]);
    const getCredential = vi.fn(
      (
        _accountId: Parameters<AccountCredentialPort["get"]>[0],
        options?: Parameters<AccountCredentialPort["get"]>[1],
      ) =>
        Promise.resolve({
          accessToken: options?.forceRefresh ? "refreshed-token" : "old-token",
          providerAccountId: "provider-first",
        }),
    );
    const credentialPort: AccountCredentialPort = { get: getCredential };
    const refreshedUpstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>((input) =>
        Promise.resolve(
          input.accessToken === "old-token"
            ? {
                status: 401,
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ error: { code: "invalid_token" } }),
              }
            : {
                status: 200,
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ data: [] }),
              },
        ),
      ),
    };
    const refreshHandler = createAccountAwareUnaryHandler({
      selector,
      credentials: credentialPort,
      upstream: refreshedUpstream,
    });

    expect((await refreshHandler(request())).status).toBe(200);
    expect(refreshedUpstream.send).toHaveBeenCalledTimes(2);
    expect(getCredential).toHaveBeenCalledWith(
      FIRST_ACCOUNT,
      expect.objectContaining({ forceRefresh: true, trigger: "upstream-unauthorized" }),
    );

    const ambiguousUpstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>().mockRejectedValue(new Error("socket reset")),
    };
    const ambiguousHandler = createAccountAwareUnaryHandler({
      selector: selectorFor([FIRST_ACCOUNT, SECOND_ACCOUNT]),
      credentials: credentials(),
      upstream: ambiguousUpstream,
      retryPolicy: () => Promise.resolve({ maxAttempts: 10 }),
    });
    const ambiguous = await ambiguousHandler(request());

    expect(ambiguous.status).toBe(502);
    expect(ambiguousUpstream.send).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(
        typeof ambiguous.body === "string" ? ambiguous.body : JSON.stringify(ambiguous.body),
      ),
    ).toMatchObject({
      error: { code: "ambiguous_upstream_result" },
    });
  });

  it("does not replay 5xx responses for non-idempotent unary operations", async () => {
    const upstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>().mockResolvedValue({
        status: 503,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "server_overloaded" } }),
      }),
    };
    const handler = createAccountAwareUnaryHandler({
      selector: selectorFor([FIRST_ACCOUNT, SECOND_ACCOUNT]),
      credentials: credentials(),
      upstream,
      retryPolicy: () => Promise.resolve({ maxAttempts: 10 }),
    });

    const response = await handler(request());

    expect(response.status).toBe(503);
    expect(upstream.send).toHaveBeenCalledTimes(1);
  });

  it.each(["transport", "server"] as const)(
    "retries replay-safe unary routes after a transient %s failure",
    async (failureKind) => {
      const upstream = {
        send: vi
          .fn<AccountUnaryUpstreamPort["send"]>()
          .mockImplementationOnce(() =>
            failureKind === "transport"
              ? Promise.reject(new Error("socket reset"))
              : Promise.resolve({
                  status: 503,
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ error: { code: "service_unavailable" } }),
                }),
          )
          .mockResolvedValueOnce({
            status: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ output: [] }),
          }),
      };
      const handler = createAccountAwareUnaryHandler({
        selector: selectorFor([FIRST_ACCOUNT]),
        credentials: credentials(),
        upstream,
        retryPolicy: () => Promise.resolve({ maxAttempts: 3, retryIntervalMs: 1_000 }),
        retryDelay: () => Promise.resolve(),
      });

      const response = await handler(
        request({
          route: "responses-compact",
          requestKind: "remote-compaction",
          body: { model: "gpt-5.6-sol", input: [] },
        }),
      );

      expect(response.status).toBe(200);
      expect(upstream.send).toHaveBeenCalledTimes(2);
      expect(upstream.send.mock.calls.map(([input]) => input.accountId)).toEqual([
        FIRST_ACCOUNT,
        FIRST_ACCOUNT,
      ]);
    },
  );

  it.each(["transport", "server"] as const)(
    "does not replay a transient %s failure when transient retries are disabled",
    async (failureKind) => {
      const upstream = {
        send: vi.fn<AccountUnaryUpstreamPort["send"]>().mockImplementation(() =>
          failureKind === "transport"
            ? Promise.reject(new Error("socket reset"))
            : Promise.resolve({
                status: 503,
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ error: { code: "service_unavailable" } }),
              }),
        ),
      };
      const retryDelay = vi.fn().mockResolvedValue(undefined);
      const handler = createAccountAwareUnaryHandler({
        selector: selectorFor([FIRST_ACCOUNT]),
        credentials: credentials(),
        upstream,
        retryPolicy: () =>
          Promise.resolve({ maxAttempts: 3, retryIntervalMs: 1_000, retryTransientErrors: false }),
        retryDelay,
      });

      const response = await handler(
        request({
          route: "responses-compact",
          requestKind: "remote-compaction",
          body: { model: "gpt-5.6-sol", input: [] },
        }),
      );

      expect(response.status).toBe(failureKind === "transport" ? 502 : 503);
      expect(upstream.send).toHaveBeenCalledOnce();
      expect(retryDelay).not.toHaveBeenCalled();
    },
  );

  it("uses the separate capacity retry setting for replay-safe unary routes", async () => {
    const upstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>().mockResolvedValue({
        status: 503,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "model_at_capacity" } }),
      }),
    };
    const retryDelay = vi.fn().mockResolvedValue(undefined);
    const handler = createAccountAwareUnaryHandler({
      selector: selectorFor([FIRST_ACCOUNT]),
      credentials: credentials(),
      upstream,
      retryPolicy: () =>
        Promise.resolve({
          maxAttempts: 3,
          retryIntervalMs: 1_000,
          retryTransientErrors: true,
          retryCapacityErrors: false,
        }),
      retryDelay,
    });

    const response = await handler(
      request({
        route: "responses-compact",
        requestKind: "remote-compaction",
        body: { model: "gpt-5.6-sol", input: [] },
      }),
    );

    expect(response.status).toBe(503);
    expect(upstream.send).toHaveBeenCalledOnce();
    expect(retryDelay).not.toHaveBeenCalled();
  });

  it("stops replay-safe unary retries when the request is cancelled", async () => {
    const controller = new AbortController();
    const upstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>().mockRejectedValue(new Error("offline")),
    };
    const handler = createAccountAwareUnaryHandler({
      selector: selectorFor([FIRST_ACCOUNT]),
      credentials: credentials(),
      upstream,
      retryPolicy: () => Promise.resolve({ maxAttempts: 10 }),
      retryDelay: () => {
        controller.abort();
        return Promise.reject(new Error("aborted"));
      },
    });

    const response = await handler(
      request({
        route: "alpha-search",
        requestKind: "standalone-search",
        body: { model: "gpt-5.6-sol", query: "status" },
        signal: controller.signal,
      }),
    );

    expect(response.status).toBe(499);
    expect(upstream.send).toHaveBeenCalledOnce();
  });

  it("normalizes exhausted account authentication without logging Codex out", async () => {
    const upstream = {
      send: vi.fn<AccountUnaryUpstreamPort["send"]>().mockResolvedValue({
        status: 401,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "invalid_token" } }),
      }),
    };
    const handler = createAccountAwareUnaryHandler({
      selector: selectorFor([FIRST_ACCOUNT]),
      credentials: credentials(),
      upstream,
    });

    const response = await handler(request());

    expect(response.status).toBe(503);
    expect(response.headers?.["retry-after"]).toBe("5");
    expect(response.body).toEqual(expect.stringContaining("account_auth_unavailable"));
  });
});
