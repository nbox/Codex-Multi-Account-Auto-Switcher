import { describe, expect, it } from "vitest";

import { accountId } from "@codex-switcher/core";

import { resolveResponseAnchor } from "./response-anchor.js";

const ACCOUNT_A = accountId("00000000-0000-4000-8000-000000000071");
const ACCOUNT_B = accountId("00000000-0000-4000-8000-000000000072");

describe("resolveResponseAnchor", () => {
  it("keeps a request unanchored when neither client nor session supplies continuity", () => {
    const payload = { type: "response.create", input: [] };
    expect(resolveResponseAnchor({ payload })).toEqual({ kind: "unanchored", payload });
  });

  it("preserves an explicit client anchor and all unknown payload fields", () => {
    const payload = {
      type: "response.create",
      previous_response_id: "resp_explicit",
      future_field: { keep: true },
    };
    expect(
      resolveResponseAnchor({
        payload,
        clientOwner: { kind: "owner", accountId: ACCOUNT_A },
        sessionAnchor: { accountId: ACCOUNT_B, responseId: "resp_stored" },
      }),
    ).toEqual({
      kind: "anchored",
      source: "client-supplied",
      responseId: "resp_explicit",
      requiredAccountId: ACCOUNT_A,
      payload,
    });
  });

  it("injects a stored anchor only with its owning account", () => {
    expect(
      resolveResponseAnchor({
        payload: { type: "response.create" },
        sessionAnchor: { accountId: ACCOUNT_A, responseId: "resp_stored" },
        selectedAccountId: ACCOUNT_A,
      }),
    ).toEqual({
      kind: "anchored",
      source: "session-injected",
      responseId: "resp_stored",
      requiredAccountId: ACCOUNT_A,
      payload: { type: "response.create", previous_response_id: "resp_stored" },
    });
  });

  it("treats explicit null as unanchored and allows a same-owner session anchor", () => {
    expect(
      resolveResponseAnchor({
        payload: { previous_response_id: null },
        sessionAnchor: { accountId: ACCOUNT_A, responseId: "resp_stored" },
      }),
    ).toMatchObject({ kind: "anchored", source: "session-injected" });
  });

  it("rejects unknown, missing and conflicting explicit-anchor ownership", () => {
    const payload = { previous_response_id: "resp_explicit" };
    expect(resolveResponseAnchor({ payload })).toEqual({
      kind: "rejected",
      reason: "owner-unknown",
    });
    expect(resolveResponseAnchor({ payload, clientOwner: { kind: "missing" } })).toEqual({
      kind: "rejected",
      reason: "stale-anchor",
    });
    expect(resolveResponseAnchor({ payload, clientOwner: { kind: "conflict" } })).toEqual({
      kind: "rejected",
      reason: "owner-conflict",
    });
  });

  it("rejects selection on a different account from the resolved anchor owner", () => {
    expect(
      resolveResponseAnchor({
        payload: { previous_response_id: "resp_explicit" },
        clientOwner: { kind: "owner", accountId: ACCOUNT_A },
        selectedAccountId: ACCOUNT_B,
      }),
    ).toEqual({ kind: "rejected", reason: "account-mismatch" });
  });

  it("rejects malformed anchors without rewriting the payload", () => {
    for (const value of ["", " resp", "x".repeat(513), 42, { id: "resp" }]) {
      expect(resolveResponseAnchor({ payload: { previous_response_id: value } })).toEqual({
        kind: "rejected",
        reason: "invalid-anchor",
      });
    }
  });
});
