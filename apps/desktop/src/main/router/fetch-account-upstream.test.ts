import { accountId } from "@codex-switcher/core";
import { describe, expect, it, vi } from "vitest";

import { FetchAccountUpstream } from "./fetch-account-upstream.js";

const REQUEST = {
  requestId: "timeout-test",
  accountId: accountId("00000000-0000-4000-8000-000000000701"),
  providerAccountId: "provider-account",
  accessToken: "ephemeral-test-token",
  model: "gpt-5.6-sol",
  body: { model: "gpt-5.6-sol" },
  headers: {},
} as const;

function hangingFetch(): typeof fetch {
  return vi.fn((_input: string | URL | Request, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted === true) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
        once: true,
      });
    });
  });
}

describe("FetchAccountUpstream", () => {
  it("bounds an upstream that hangs before producing headers", async () => {
    const upstream = new FetchAccountUpstream(hangingFetch(), "https://example.invalid", 10);
    const startedAt = Date.now();

    await expect(
      upstream.send({ ...REQUEST, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("preserves caller cancellation and rejects invalid timeout configuration", async () => {
    const controller = new AbortController();
    const upstream = new FetchAccountUpstream(hangingFetch(), "https://example.invalid", 1_000);
    const pending = upstream.send({ ...REQUEST, signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(() => new FetchAccountUpstream(hangingFetch(), "https://example.invalid", 0)).toThrow(
      RangeError,
    );
  });

  it("applies the timeout only until headers arrive and keeps a long response stream alive", async () => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(
                  new TextEncoder().encode('data: {"type":"response.completed"}\n\n'),
                );
                controller.close();
              }, 30);
            },
          }),
          { status: 200 },
        ),
      ),
    );
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 10);

    const response = await upstream.send({
      ...REQUEST,
      signal: new AbortController().signal,
    });
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) chunks.push(chunk);

    expect(new TextDecoder().decode(Buffer.concat(chunks))).toContain("response.completed");
  });

  it("returns exact quota headers while filtering credentials and unrelated metadata", async () => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response("ok", {
          headers: {
            authorization: "must-not-cross-boundary",
            "content-type": "text/event-stream",
            "set-cookie": "must-not-cross-boundary",
            "x-codex-primary-used-percent": "42",
            "x-codex-credits-balance": "3",
            "x-codex-turn-state": "opaque-turn-state",
            "x-unrelated": "private",
          },
          status: 200,
        }),
      ),
    );
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 1_000);

    const response = await upstream.send({
      ...REQUEST,
      signal: new AbortController().signal,
    });

    expect(response.headers).toMatchObject({
      "content-type": "text/event-stream",
      "x-codex-primary-used-percent": "42",
      "x-codex-credits-balance": "3",
      "x-codex-turn-state": "opaque-turn-state",
    });
    expect(response.headers).not.toHaveProperty("authorization");
    expect(response.headers).not.toHaveProperty("set-cookie");
    expect(response.headers).not.toHaveProperty("x-unrelated");
  });

  it("preserves the native request fingerprint but replaces all account credentials", async () => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('data: {"type":"response.completed"}\n\n', { status: 200 })),
    );
    const upstream = new FetchAccountUpstream(request, "https://example.invalid", 1_000);

    await upstream.send({
      ...REQUEST,
      headers: {
        authorization: "Bearer native-codex-token",
        cookie: "must-not-cross",
        originator: "codex_app",
        session_id: "session-1",
        "user-agent": "Codex Desktop/1.2.3",
        version: "1.2.3",
        "x-codex-switcher-client-token": "local-capability",
        "x-codex-turn-metadata": JSON.stringify({
          installation_id: "native-account-installation",
          turn_id: "turn-1",
        }),
        "x-openai-client-os": "macos",
      },
      signal: new AbortController().signal,
    });

    const init = request.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${REQUEST.accessToken}`);
    expect(headers.get("chatgpt-account-id")).toBe(REQUEST.providerAccountId);
    expect(headers.get("originator")).toBe("codex_app");
    expect(headers.get("session_id")).toBe("session-1");
    expect(headers.get("user-agent")).toBe("Codex Desktop/1.2.3");
    expect(headers.get("version")).toBe("1.2.3");
    expect(headers.get("x-openai-client-os")).toBe("macos");
    expect(headers.get("x-codex-installation-id")).toBe(REQUEST.accountId);
    expect(JSON.parse(headers.get("x-codex-turn-metadata") ?? "{}")).toEqual({
      installation_id: REQUEST.accountId,
      turn_id: "turn-1",
    });
    expect(headers.has("cookie")).toBe(false);
    expect(headers.has("x-codex-switcher-client-token")).toBe(false);
  });
});
