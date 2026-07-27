import { afterEach, describe, expect, it, vi } from "vitest";

import { createOAuthRequestGuard, readBoundedOAuthJsonResponse } from "./bounded-json-response.js";

describe("bounded OAuth JSON response", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("parses a normal token-sized JSON response", async () => {
    const guard = createOAuthRequestGuard(undefined, 1_000);
    try {
      await expect(
        readBoundedOAuthJsonResponse(
          new Response(JSON.stringify({ access_token: "access" })),
          guard.signal,
        ),
      ).resolves.toEqual({ access_token: "access" });
    } finally {
      guard.dispose();
    }
  });

  it("rejects a declared response larger than two MiB without reading it", async () => {
    const guard = createOAuthRequestGuard(undefined, 1_000);
    try {
      await expect(
        readBoundedOAuthJsonResponse(
          new Response("{}", { headers: { "content-length": String(2 * 1024 * 1024 + 1) } }),
          guard.signal,
        ),
      ).rejects.toMatchObject({ failure: "too-large" });
    } finally {
      guard.dispose();
    }
  });

  it("enforces the byte limit when content-length is absent", async () => {
    const oversizedBody = new Uint8Array(2 * 1024 * 1024 + 1);
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(oversizedBody);
          controller.close();
        },
      }),
    );
    const guard = createOAuthRequestGuard(undefined, 1_000);
    try {
      await expect(readBoundedOAuthJsonResponse(response, guard.signal)).rejects.toMatchObject({
        failure: "too-large",
      });
    } finally {
      guard.dispose();
    }
  });

  it("normalizes malformed JSON without exposing its body", async () => {
    const providerSecret = "provider-secret";
    const guard = createOAuthRequestGuard(undefined, 1_000);
    try {
      let error: unknown;
      try {
        await readBoundedOAuthJsonResponse(
          new Response(`{"secret":"${providerSecret}"`),
          guard.signal,
        );
      } catch (caught) {
        error = caught;
      }
      expect(error).toMatchObject({
        failure: "invalid-json",
      });
      expect(String(error)).not.toContain(providerSecret);
    } finally {
      guard.dispose();
    }
  });

  it("aborts a stalled response body at the configured timeout", async () => {
    vi.useFakeTimers();
    const response = new Response(new ReadableStream<Uint8Array>());
    const guard = createOAuthRequestGuard(undefined, 50);
    const reading = readBoundedOAuthJsonResponse(response, guard.signal);
    const result = reading.catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(50);

    await expect(result).resolves.toMatchObject({
      failure: "aborted",
    });
    expect(guard.timedOut).toBe(true);
    guard.dispose();
  });

  it("propagates caller cancellation independently from timeout", async () => {
    const caller = new AbortController();
    const response = new Response(new ReadableStream<Uint8Array>());
    const guard = createOAuthRequestGuard(caller.signal, 1_000);
    const reading = readBoundedOAuthJsonResponse(response, guard.signal);
    const result = reading.catch((error: unknown) => error);

    caller.abort();

    await expect(result).resolves.toMatchObject({
      failure: "aborted",
    });
    expect(guard.timedOut).toBe(false);
    guard.dispose();
  });
});
