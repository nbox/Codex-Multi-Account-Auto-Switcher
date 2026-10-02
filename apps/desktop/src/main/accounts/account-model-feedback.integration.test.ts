import { randomUUID } from "node:crypto";

import { accountId, type AutomaticRoutingPolicy } from "@codex-switcher/core";
import {
  createAccountAwareResponsesHandler,
  createAccountAwareUnaryHandler,
  SessionAffinitySelector,
  SessionAffinityStore,
  type AccountSelectionPort,
  type AccountUpstreamPort,
  type ResponsesProxyRequest,
  type UnaryProxyRequest,
} from "@codex-switcher/router";
import {
  openMetadataDatabase,
  SqliteAccountModelCapabilityRepository,
  SqliteAccountRepository,
} from "@codex-switcher/storage";
import { describe, expect, it, vi } from "vitest";

import { DesktopAccountModelCatalog } from "./account-model-catalog.js";
import { DesktopRouterAccountSelector } from "./account-runtime.js";

const ACCOUNT_A = accountId("22222222-2222-4222-8222-222222222222");
const ACCOUNT_B = accountId("33333333-3333-4333-8333-333333333333");
const NOW = "2026-10-02T12:00:00.000Z";
const MODEL = "gpt-feedback-fixture";

describe("production account model feedback through session affinity", () => {
  it.each(["responses", "compact"] as const)(
    "persists provider rejection and skips that account for a subsequent unanchored %s request",
    async (transport) => {
      const database = await openMetadataDatabase(":memory:", { now: () => NOW });
      const accounts = new SqliteAccountRepository(database);
      const capabilities = new SqliteAccountModelCapabilityRepository(database);
      const credentials = {
        get: (id: typeof ACCOUNT_A) =>
          Promise.resolve({ accessToken: "synthetic-only-token", providerAccountId: String(id) }),
      };
      let policy: AutomaticRoutingPolicy = {
        strategy: "active-first",
        activeAccountId: ACCOUNT_A,
        roundRobinCursorAccountId: null,
        requireModelCompatibility: true,
        updatedAt: NOW,
      };
      const catalog = new DesktopAccountModelCatalog({
        accounts,
        capabilities,
        credentials,
        clock: { now: () => new Date(NOW) },
        localCachePath: "/unused-synthetic-catalog.json",
        // Inline fixture: no real connection or account credentials are used.
        fetchImpl: () =>
          Promise.resolve(
            new Response(JSON.stringify({ models: [{ slug: MODEL }] }), { status: 200 }),
          ),
      });
      const events = { append: () => {} };
      const automaticSelector = new DesktopRouterAccountSelector(
        accounts,
        {
          getGlobalManualPin: () => Promise.resolve(null),
          setGlobalManualPin: () => Promise.resolve(),
        },
        { latestForAccount: () => Promise.resolve(null), save: () => Promise.resolve() },
        {
          get: () => Promise.resolve(policy),
          save: (value) => {
            policy = value;
            return Promise.resolve();
          },
        },
        events,
        { now: () => new Date(NOW) },
        catalog,
      );
      const affinity = new SessionAffinityStore();
      affinity.remember("unrelated-session", ACCOUNT_A);
      const selector: AccountSelectionPort = new SessionAffinitySelector({
        store: affinity,
        eligibleAccounts: {
          resolveEligible: (id, input) =>
            automaticSelector.select({ ...input, oneRunAccountId: id }),
        },
        fallback: automaticSelector,
      });
      const rejection = vi.spyOn(capabilities, "recordRejection");
      const send = vi.fn<
        (
          input: Pick<Parameters<AccountUpstreamPort["send"]>[0], "accountId">,
        ) => ReturnType<AccountUpstreamPort["send"]>
      >((input) =>
        Promise.resolve(
          input.accountId === ACCOUNT_A
            ? {
                status: 404,
                body: '{"error":{"code":"model_not_found","message":"synthetic provider rejection"}}',
              }
            : {
                status: 200,
                body:
                  transport === "responses"
                    ? 'data: {"type":"response.completed","response":{"id":"resp_fixture"}}\n\n'
                    : "{}",
              },
        ),
      );
      const sharedOptions = {
        selector,
        credentials,
        upstream: { send },
        events,
        now: () => new Date(NOW),
        retryPolicy: () =>
          Promise.resolve({
            retryTransientErrors: true,
            retryCapacityErrors: true,
            maxAttempts: 1,
          }),
      };
      const responses = createAccountAwareResponsesHandler(sharedOptions);
      const compact = createAccountAwareUnaryHandler(sharedOptions);
      const invoke = () => {
        const input: ResponsesProxyRequest = {
          requestId: randomUUID(),
          body: { model: MODEL, input: "synthetic" },
          headers: {},
          signal: new AbortController().signal,
        };
        return transport === "responses"
          ? responses(input)
          : compact({
              ...input,
              requestKind: "remote-compaction",
              route: "responses-compact",
            } satisfies UnaryProxyRequest);
      };
      try {
        for (const [id, priority] of [
          [ACCOUNT_A, 5],
          [ACCOUNT_B, 1],
        ] as const) {
          await accounts.create({
            id,
            email: `${String(priority)}@example.invalid`,
            normalizedEmail: `${String(priority)}@example.invalid`,
            enabled: true,
            status: "ready",
            routingPriority: priority,
            manuallyPinned: false,
            createdAt: NOW,
            updatedAt: NOW,
          });
        }
        expect((await invoke()).status).toBe(404);
        await vi.waitFor(async () =>
          expect(await capabilities.find(ACCOUNT_A, MODEL)).toMatchObject({
            state: "unsupported",
            source: "observed-rejection",
            providerCode: "model_not_found",
            expiresAt: "2026-10-02T12:15:00.000Z",
          }),
        );
        expect(rejection).toHaveBeenCalledOnce();
        expect((await invoke()).status).toBe(200);
        expect(send.mock.calls.map(([input]) => input.accountId)).toEqual([ACCOUNT_A, ACCOUNT_B]);
        expect(affinity.getPreferredAccountId("unrelated-session")).toBe(ACCOUNT_A);
      } finally {
        automaticSelector.close();
        await catalog.close();
        database.close();
      }
    },
  );
});
