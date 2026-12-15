import http from "node:http";

import { parseOAuthCallback, type OAuthCallbackResult } from "./callback.js";
import { MANAGED_OAUTH_CALLBACK } from "./oauth-constants.js";
import { OAuthProtocolError } from "./oauth-errors.js";

const MAX_HEADER_BYTES = 8 * 1024;
const SOCKET_TIMEOUT_MS = 5_000;
const DEFAULT_CALLBACK_TIMEOUT_MS = 5 * 60 * 1_000;
const MAX_CALLBACK_TIMEOUT_MS = 15 * 60 * 1_000;

export type OAuthProtocolScheme = "codex-switcher" | "codex-switcher-dev";
const DEFAULT_OAUTH_PROTOCOL_SCHEME: OAuthProtocolScheme = "codex-switcher";

export interface OAuthCallbackBinding {
  readonly listenHost: string;
  readonly port: number;
  readonly path: string;
  readonly redirectOrigin: string;
}

export interface OAuthCallbackDispatch {
  readonly callback: OAuthCallbackResult;
  readonly terminal: boolean;
}

export type OAuthCallbackDispatcher = (requestTarget: string) => OAuthCallbackDispatch;

export interface OAuthCallbackServerOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly protocolScheme?: OAuthProtocolScheme;
}

export interface OAuthCallbackServer {
  readonly callbackUrl: string;
  readonly result: Promise<OAuthCallbackResult>;
  close(): Promise<void>;
}

function responseHeaders(contentType: string): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'",
    "Content-Type": contentType,
    Pragma: "no-cache",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
}

function callbackPage(outcome: "success" | "failure", protocolScheme: OAuthProtocolScheme): string {
  const success = outcome === "success";
  const title = success ? "Authorization complete" : "Authorization could not be completed";
  const heading = success ? "Account connected" : "Please return to Codex Switcher";
  const description = success
    ? "Your account was authorized successfully. You can close this tab and return to the app."
    : "The authorization link was rejected or expired. Return to Codex Switcher and try again.";
  const icon = success ? "✓" : "!";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    ${success ? `<meta http-equiv="refresh" content="0;url=${protocolScheme}://open">` : ""}
    <title>${title}</title>
    <style>
      :root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b1017; color: #edf5fb; }
      main { width: min(440px, calc(100% - 40px)); padding: 34px; border: 1px solid #263746; border-radius: 22px; background: linear-gradient(145deg, #121d27, #0f161f); box-shadow: 0 22px 70px rgba(0,0,0,.32); text-align: center; }
      .icon { width: 58px; height: 58px; display: grid; place-items: center; margin: 0 auto 20px; border-radius: 18px; color: ${success ? "#a8f0cc" : "#ffd6a0"}; background: ${success ? "#15392f" : "#3b2b18"}; font-size: 30px; font-weight: 700; }
      h1 { margin: 0 0 12px; font-size: 26px; letter-spacing: -.02em; }
      p { margin: 0; color: #9eafbf; line-height: 1.6; font-size: 15px; }
      a { display: inline-block; margin-top: 26px; padding: 12px 18px; border-radius: 11px; color: #effaff; background: #217aa6; text-decoration: none; font-weight: 650; }
      a:hover { background: #2a8dbd; }
      small { display: block; margin-top: 18px; color: #65798b; font-size: 12px; }
    </style>
  </head>
  <body>
    <main>
      <div class="icon" aria-hidden="true">${icon}</div>
      <h1>${heading}</h1>
      <p>${description}</p>
      <a href="${protocolScheme}://open">Open Codex Switcher</a>
      <small>You can close this tab after returning to the app.</small>
    </main>
  </body>
</html>`;
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function bindError(error: unknown): OAuthProtocolError {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  return code === "EADDRINUSE"
    ? new OAuthProtocolError("CALLBACK_PORT_IN_USE", "OAuth callback port is already in use")
    : new OAuthProtocolError("CALLBACK_BIND_FAILED", "OAuth callback listener could not start");
}

function validateBinding(binding: OAuthCallbackBinding): void {
  let redirectOrigin: URL;
  try {
    redirectOrigin = new URL(binding.redirectOrigin);
  } catch {
    throw new TypeError("OAuth callback binding is invalid");
  }
  if (
    binding.listenHost !== "127.0.0.1" ||
    binding.port < 0 ||
    binding.port > 65_535 ||
    !Number.isInteger(binding.port) ||
    binding.path.length === 0 ||
    !binding.path.startsWith("/") ||
    redirectOrigin.protocol !== "http:" ||
    !["localhost", "127.0.0.1"].includes(redirectOrigin.hostname) ||
    redirectOrigin.username.length > 0 ||
    redirectOrigin.password.length > 0 ||
    redirectOrigin.pathname !== "/" ||
    redirectOrigin.search.length > 0 ||
    redirectOrigin.hash.length > 0 ||
    Number(redirectOrigin.port) !== binding.port
  ) {
    throw new TypeError("OAuth callback binding is invalid");
  }
}

function validateTimeout(timeoutMs: number): number {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_CALLBACK_TIMEOUT_MS) {
    throw new TypeError("OAuth callback timeout is outside the supported bound");
  }
  return timeoutMs;
}

export async function startOAuthCallbackServer(
  expectedState: string,
  binding: OAuthCallbackBinding = MANAGED_OAUTH_CALLBACK,
  options: OAuthCallbackServerOptions = {},
): Promise<OAuthCallbackServer> {
  return startOAuthCallbackRouterServer(
    (requestTarget) => ({
      callback: parseOAuthCallback({
        expectedOrigin: binding.redirectOrigin,
        expectedPath: binding.path,
        expectedState,
        requestTarget,
      }),
      terminal: true,
    }),
    binding,
    options,
  );
}

export async function startOAuthCallbackRouterServer(
  dispatch: OAuthCallbackDispatcher,
  binding: OAuthCallbackBinding = MANAGED_OAUTH_CALLBACK,
  options: OAuthCallbackServerOptions = {},
): Promise<OAuthCallbackServer> {
  validateBinding(binding);
  const timeoutMs = validateTimeout(options.timeoutMs ?? DEFAULT_CALLBACK_TIMEOUT_MS);
  const protocolScheme = options.protocolScheme ?? DEFAULT_OAUTH_PROTOCOL_SCHEME;
  if (options.signal?.aborted) {
    throw new OAuthProtocolError("CALLBACK_CANCELLED", "OAuth callback was cancelled");
  }

  let settled = false;
  let resolveResult: (result: OAuthCallbackResult) => void = () => undefined;
  let closePromise: Promise<void> | undefined;
  let timeoutHandle: NodeJS.Timeout | undefined;
  const result = new Promise<OAuthCallbackResult>((resolve) => {
    resolveResult = resolve;
  });

  const server = http.createServer(
    {
      connectionsCheckingInterval: 1_000,
      headersTimeout: SOCKET_TIMEOUT_MS,
      keepAliveTimeout: 1_000,
      maxHeaderSize: MAX_HEADER_BYTES,
      requestTimeout: SOCKET_TIMEOUT_MS,
    },
    (request, response) => {
      if (!isLoopbackAddress(request.socket.remoteAddress)) {
        response.writeHead(403, responseHeaders("text/plain; charset=utf-8"));
        response.end("Forbidden");
        return;
      }

      let target: URL;
      try {
        target = new URL(request.url ?? "", binding.redirectOrigin);
      } catch {
        response.writeHead(400, responseHeaders("text/plain; charset=utf-8"));
        response.end("Invalid callback");
        return;
      }
      if (target.pathname !== binding.path) {
        response.writeHead(404, responseHeaders("text/plain; charset=utf-8"));
        response.end("Not found");
        return;
      }
      if (request.method !== "GET") {
        response.writeHead(405, { ...responseHeaders("text/plain; charset=utf-8"), Allow: "GET" });
        response.end("Method not allowed");
        return;
      }

      let dispatchResult: OAuthCallbackDispatch;
      try {
        dispatchResult = dispatch(request.url ?? "");
      } catch {
        dispatchResult = { callback: { type: "failure", code: "listener-error" }, terminal: true };
      }
      if (dispatchResult.callback.type === "authorization-code") {
        response.writeHead(200, responseHeaders("text/html; charset=utf-8"));
        response.end(callbackPage("success", protocolScheme), () => {
          if (dispatchResult.terminal) settle(dispatchResult.callback);
        });
      } else {
        response.writeHead(400, responseHeaders("text/html; charset=utf-8"));
        response.end(callbackPage("failure", protocolScheme), () => {
          if (dispatchResult.terminal) settle(dispatchResult.callback);
        });
      }
    },
  );

  const closeServer = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    if (!server.listening) {
      closePromise = Promise.resolve();
      return closePromise;
    }
    closePromise = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    return closePromise;
  };

  const removeAbortListener = (): void => {
    options.signal?.removeEventListener("abort", onAbort);
  };

  function settle(callback: OAuthCallbackResult): void {
    if (settled) return;
    settled = true;
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
    }
    removeAbortListener();
    void closeServer().then(() => resolveResult(callback));
  }

  const onAbort = (): void => {
    settle({ type: "failure", code: "listener-cancelled" });
  };

  server.on("clientError", (_error, socket) => {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });
  server.on("error", () => {
    if (!settled && server.listening) settle({ type: "failure", code: "listener-error" });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(binding.port, binding.listenHost);
    });
  } catch (error) {
    server.close();
    throw bindError(error);
  }

  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new OAuthProtocolError("CALLBACK_BIND_FAILED", "OAuth callback address is unavailable");
  }
  const callbackOrigin = `http://${binding.listenHost}:${address.port}`;
  options.signal?.addEventListener("abort", onAbort, { once: true });
  timeoutHandle = setTimeout(() => settle({ type: "failure", code: "timed-out" }), timeoutMs);

  return {
    callbackUrl: `${callbackOrigin}${binding.path}`,
    result,
    async close() {
      if (!settled) settle({ type: "failure", code: "listener-closed" });
      await closeServer();
      server.closeAllConnections();
    },
  };
}
