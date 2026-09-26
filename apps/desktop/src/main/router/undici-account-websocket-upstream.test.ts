import { accountId } from "@codex-switcher/core";
import { WebSocket } from "undici";
import { describe, expect, it, vi } from "vitest";

import { UndiciAccountWebSocketUpstream } from "./undici-account-websocket-upstream.js";

class FakeWebSocket extends EventTarget {
  public readyState = WebSocket.CONNECTING;
  public readonly sent: string[] = [];
  public readonly closed: Array<{ readonly code: number; readonly reason: string }> = [];

  public open(): void {
    this.readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  public message(payload: string): void {
    const event = new Event("message");
    Object.defineProperty(event, "data", { value: payload });
    this.dispatchEvent(event);
  }

  public send(payload: string): void {
    this.sent.push(payload);
  }

  public close(code = 1000, reason = ""): void {
    this.readyState = WebSocket.CLOSED;
    this.closed.push({ code, reason });
    const event = new Event("close");
    Object.defineProperty(event, "code", { value: code });
    this.dispatchEvent(event);
  }
}

describe("UndiciAccountWebSocketUpstream", () => {
  it("uses the native endpoint fingerprint while replacing account credentials", async () => {
    const socket = new FakeWebSocket();
    const factory = vi.fn(
      (
        _url: string,
        _options: { readonly headers: Readonly<Record<string, string>> },
      ): InstanceType<typeof WebSocket> => {
        void _url;
        void _options;
        queueMicrotask(() => socket.open());
        return socket as unknown as InstanceType<typeof WebSocket>;
      },
    );
    const upstream = new UndiciAccountWebSocketUpstream(
      "https://chatgpt.com/backend-api/codex/responses",
      1_000,
      1_000,
      factory,
    );
    const selectedAccount = accountId("00000000-0000-4000-8000-000000000701");

    const connection = await upstream.connect({
      requestId: "request-1",
      accountId: selectedAccount,
      providerAccountId: "provider-account",
      accessToken: "selected-account-token",
      headers: {
        authorization: "Bearer native-account-token",
        cookie: "must-not-cross",
        originator: "codex_app",
        "openai-beta": "responses=experimental",
        "x-codex-switcher-client-token": "local-capability",
        "x-codex-turn-metadata": JSON.stringify({
          installation_id: "native-installation",
          request_kind: "prewarm",
        }),
        "x-openai-client-os": "macos",
      },
      signal: new AbortController().signal,
    });

    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory.mock.calls[0]?.[0]).toBe("wss://chatgpt.com/backend-api/codex/responses");
    const headers = new Headers(factory.mock.calls[0]?.[1].headers);
    expect(headers.get("authorization")).toBe("Bearer selected-account-token");
    expect(headers.get("chatgpt-account-id")).toBe("provider-account");
    expect(headers.get("x-codex-installation-id")).toBe(selectedAccount);
    expect(headers.get("openai-beta")).toBe("responses_websockets=2026-02-06");
    expect(headers.get("originator")).toBe("codex_app");
    expect(headers.get("x-openai-client-os")).toBe("macos");
    expect(headers.has("content-type")).toBe(false);
    expect(headers.has("cookie")).toBe(false);
    expect(headers.has("x-codex-switcher-client-token")).toBe(false);
    expect(JSON.parse(headers.get("x-codex-turn-metadata") ?? "{}")).toMatchObject({
      installation_id: selectedAccount,
      request_kind: "prewarm",
    });

    await connection.sendText('{"type":"response.create"}');
    expect(socket.sent).toEqual(['{"type":"response.create"}']);
    socket.message('{"type":"response.created"}');
    await expect(connection.receive()).resolves.toEqual({
      kind: "text",
      text: '{"type":"response.created"}',
    });
  });

  it.each(["timeout", "error", "abort"] as const)(
    "closes a connecting socket after a %s failure",
    async (failure) => {
      const socket = new FakeWebSocket();
      const controller = new AbortController();
      const upstream = new UndiciAccountWebSocketUpstream(
        "https://chatgpt.com/backend-api/codex/responses",
        10,
        1_000,
        () => socket as unknown as InstanceType<typeof WebSocket>,
      );
      const pending = upstream.connect({
        requestId: "request-2",
        accountId: accountId("00000000-0000-4000-8000-000000000702"),
        providerAccountId: "provider-account",
        accessToken: "selected-account-token",
        headers: {},
        signal: controller.signal,
      });

      if (failure === "error") socket.dispatchEvent(new Event("error"));
      if (failure === "abort") controller.abort();

      await expect(pending).rejects.toThrow(
        failure === "timeout"
          ? "upstream-connect-timeout"
          : failure === "error"
            ? "upstream-connect-failed"
            : "request-cancelled",
      );
      expect(socket.readyState).toBe(WebSocket.CLOSED);
      expect(socket.closed).toEqual([
        { code: 1000, reason: failure === "abort" ? "request cancelled" : "exchange complete" },
      ]);
    },
  );
});
