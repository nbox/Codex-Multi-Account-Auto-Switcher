import { accountId } from "@codex-switcher/core";
import { describe, expect, it } from "vitest";

import {
  analyzeFreshReplayInput,
  InMemoryFreshReplayContinuityStore,
} from "./fresh-replay-continuity.js";

const ACCOUNT = accountId("00000000-0000-4000-8000-000000000811");

const firstRequest = {
  model: "gpt-test",
  input: [{ type: "message", role: "user", content: "hello" }],
};
const firstOutput = [{ type: "message", role: "assistant", content: "hi" }];

describe("fresh replay continuity", () => {
  it("retains only fingerprints and prepares an anchored delta with the original fresh body", () => {
    const store = new InMemoryFreshReplayContinuityStore({ now: () => 100 });
    expect(
      store.record({
        sessionKey: "session-1",
        accountId: ACCOUNT,
        responseId: "resp-1",
        completeRequestBody: firstRequest,
        responseOutput: firstOutput,
      }),
    ).toBe(true);
    const fullBody = {
      model: "gpt-test",
      input: [
        ...firstRequest.input,
        ...firstOutput,
        { type: "message", role: "user", content: "continue" },
      ],
      future_field: true,
    };

    expect(store.prepare("session-1", fullBody)).toEqual({
      responseId: "resp-1",
      accountId: ACCOUNT,
      anchoredBody: {
        model: "gpt-test",
        input: [{ type: "message", role: "user", content: "continue" }],
        previous_response_id: "resp-1",
        future_field: true,
      },
      freshBody: fullBody,
    });
  });

  it("requires an exact longer prefix and expires proof", () => {
    let now = 100;
    const store = new InMemoryFreshReplayContinuityStore({ ttlMs: 1_000, now: () => now });
    store.record({
      sessionKey: "session-1",
      accountId: ACCOUNT,
      responseId: "resp-1",
      completeRequestBody: firstRequest,
      responseOutput: firstOutput,
    });
    expect(
      store.prepare("session-1", {
        model: "gpt-test",
        input: [
          { type: "message", role: "user", content: "changed" },
          ...firstOutput,
          { type: "message", role: "user", content: "continue" },
        ],
      }),
    ).toBeNull();
    now = 1_101;
    expect(
      store.prepare("session-1", {
        model: "gpt-test",
        input: [...firstRequest.input, ...firstOutput, { role: "user", content: "continue" }],
      }),
    ).toBeNull();
  });

  it("rejects account-scoped files and unmatched tool outputs", () => {
    expect(
      analyzeFreshReplayInput({
        input: [{ type: "input_file", file_id: "file-account-owned" }],
      }),
    ).toMatchObject({ eligible: false, reason: "account-scoped-file" });
    expect(
      analyzeFreshReplayInput({
        input: [{ type: "function_call_output", call_id: "call-1", output: "done" }],
      }),
    ).toMatchObject({ eligible: false, reason: "tool-output-without-call" });
    expect(
      analyzeFreshReplayInput({
        input: [
          { type: "function_call", call_id: "call-1", name: "read" },
          { type: "function_call_output", call_id: "call-1", output: "done" },
        ],
      }),
    ).toMatchObject({ eligible: true, hasPriorResponseEvidence: true });
  });
});

describe("account-scoped provider resources", () => {
  it.each([
    { tools: [{ type: "code_interpreter", container: "cntr_owned_a" }] },
    {
      tools: [
        { type: "code_interpreter", container: { type: "auto", file_ids: ["file_owned_a"] } },
      ],
    },
    { input: [{ type: "item_reference", id: "item_owned_a" }] },
  ])("fails closed for provider-owned references", (body) => {
    expect(analyzeFreshReplayInput(body).eligible).toBe(false);
  });
});
