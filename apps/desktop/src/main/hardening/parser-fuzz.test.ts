// Cross-package fuzzing lives in the desktop consumer, which depends on every exercised boundary.
import {
  parseOAuthCallback,
  parseOAuthTokenCredential,
  validateOAuthAuthorizationUrl,
} from "@codex-switcher/auth";
import {
  createCodexConfigBindingPlan,
  hasCodexSwitcherBinding,
  parseQuotaHeaders,
  parseCodexBindingBackup,
  parseCodexBindingState,
  parseOneRunAccountPinDeepLink,
  restoreCodexConfig,
} from "@codex-switcher/codex-integration";
import { accountId, parsePlainSemVer, type HeaderReader } from "@codex-switcher/core";
import { redactText, sanitizeLogValue } from "@codex-switcher/diagnostics";
import {
  createWebSocketHttpBridge,
  type LoopbackWebSocketConnection,
} from "@codex-switcher/router";
import { describe, expect, it, vi } from "vitest";

const FUZZ_CASES = 512;
const CHARACTER_CORPUS = [
  "\u0000",
  "\u0001",
  "\t",
  "\n",
  "\r",
  " ",
  '"',
  "'",
  "\\",
  "/",
  "?",
  "&",
  "=",
  "#",
  "%",
  "[",
  "]",
  "{",
  "}",
  ":",
  ",",
  ".",
  "-",
  "_",
  "a",
  "A",
  "0",
  "9",
  "é",
  "Ж",
  "😀",
] as const;

class DeterministicCorpus {
  private state = 0x9e3779b9;

  public next(): number {
    let value = this.state;
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    this.state = value >>> 0;
    return this.state;
  }

  public string(maxLength = 256): string {
    const length = this.next() % (maxLength + 1);
    let result = "";
    for (let index = 0; index < length; index += 1) {
      result += CHARACTER_CORPUS[this.next() % CHARACTER_CORPUS.length];
    }
    return result;
  }

  public value(depth = 0): unknown {
    const kind = this.next() % (depth >= 3 ? 6 : 9);
    switch (kind) {
      case 0:
        return null;
      case 1:
        return this.next() % 2 === 0;
      case 2:
        return this.next() - 0x80000000;
      case 3:
        return this.string(128);
      case 4:
        return undefined;
      case 5:
        return Number.NaN;
      case 6:
        return Array.from({ length: this.next() % 8 }, () => this.value(depth + 1));
      case 7: {
        const result: Record<string, unknown> = {};
        for (let index = 0; index < this.next() % 8; index += 1) {
          result[this.string(24)] = this.value(depth + 1);
        }
        return result;
      }
      default:
        return BigInt(this.next());
    }
  }
}

function strings(): readonly string[] {
  const corpus = new DeterministicCorpus();
  return [
    "",
    "\u0000",
    "a".repeat(8_193),
    "%".repeat(2_048),
    '{"type":"response.create"}',
    ...Array.from({ length: FUZZ_CASES }, () => corpus.string()),
  ];
}

function connection(sent: string[]): LoopbackWebSocketConnection {
  return {
    id: "fuzz-connection",
    remoteAddress: "127.0.0.1",
    signal: new AbortController().signal,
    oneRunAccountId: undefined,
    upstreamHeaders: {},
    sendText: (payload) => {
      sent.push(payload);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

describe("bounded parser and event fuzzing", () => {
  it("fails closed across OAuth, SemVer, deep-link, and binding artifact parsers", () => {
    const failureCodes = new Set([
      "ambiguous-response",
      "duplicate-code",
      "duplicate-state",
      "invalid-code",
      "malformed-request",
      "missing-code",
      "missing-state",
      "provider-error",
      "state-mismatch",
      "unexpected-origin",
    ]);

    for (const input of strings()) {
      const callback = parseOAuthCallback({
        expectedState: "expected-state",
        requestTarget: input,
      });
      if (callback.type === "failure") {
        expect(failureCodes.has(callback.code)).toBe(true);
      } else {
        expect(callback.authorizationCode.length).toBeGreaterThan(0);
        expect(callback.authorizationCode).not.toMatch(/[\u0000-\u001f\u007f]/u);
      }

      expect(typeof validateOAuthAuthorizationUrl(input)).toBe("boolean");

      try {
        const version = parsePlainSemVer(input);
        expect(version.value).toBe(input);
        expect(version.major).toBeGreaterThanOrEqual(0);
        expect(version.minor).toBeGreaterThanOrEqual(0);
        expect(version.patch).toBeGreaterThanOrEqual(0);
      } catch (error) {
        expect(error).toBeInstanceOf(TypeError);
      }

      try {
        const pin = parseOneRunAccountPinDeepLink(input);
        expect(pin.accountId).toMatch(/^[0-9a-f-]{36}$/u);
        expect(pin.launchId).toMatch(/^[0-9a-f-]{36}$/u);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }

      const state = parseCodexBindingState(input);
      const backup = parseCodexBindingBackup(input);
      expect(state === null || state.version === 1).toBe(true);
      expect(backup === null || backup.version === 1).toBe(true);
    }
  });

  it("keeps arbitrary TOML-like input bounded, reversible, and idempotently owned", () => {
    const options = {
      baseUrl: "http://127.0.0.1:48537/v1",
      bearerToken: "fuzz-router-token-that-is-not-in-the-corpus",
    };

    for (const input of strings().slice(0, FUZZ_CASES)) {
      try {
        const plan = createCodexConfigBindingPlan(input, options);
        expect(plan.previousConfig).toBe(input);
        expect(hasCodexSwitcherBinding(plan.nextConfig)).toBe(true);
        const repeated = createCodexConfigBindingPlan(plan.nextConfig, options);
        expect(repeated.nextConfig).toBe(plan.nextConfig);
        expect(typeof restoreCodexConfig(plan.nextConfig, input)).toBe("string");
        expect(plan.nextConfig.length).toBeLessThanOrEqual(input.length + 1_024);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
  });

  it("redacts generated credential placements and bounds hostile object graphs", () => {
    const corpus = new DeterministicCorpus();
    for (let index = 0; index < FUZZ_CASES; index += 1) {
      const secret = `access-token-fuzz-${index.toString(36).padStart(8, "0")}`;
      const input = `${corpus.string(64)} access_token=${secret} ${corpus.string(64)}`;
      const output = redactText(input);
      expect(output).not.toContain(secret);
      expect(output.length).toBeLessThanOrEqual(4_120);
      expect(() => JSON.stringify(sanitizeLogValue(corpus.value()))).not.toThrow();
    }

    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    Object.defineProperty(circular, "unreadable", {
      enumerable: true,
      get() {
        throw new Error("hostile getter");
      },
    });
    expect(JSON.stringify(sanitizeLogValue(circular))).not.toContain("hostile getter");
  });

  it("handles arbitrary WebSocket commands with one stable bounded response", async () => {
    const responses = vi.fn().mockResolvedValue({ status: 503 });
    const bridge = createWebSocketHttpBridge({
      responses,
      createRequestId: () => "fuzz-request",
    });

    for (const payload of strings().slice(0, FUZZ_CASES)) {
      const sent: string[] = [];
      await bridge(connection(sent), payload);
      expect(sent).toHaveLength(1);
      const result: unknown = JSON.parse(sent[0] ?? "");
      if (typeof result !== "object" || result === null || Array.isArray(result)) {
        throw new TypeError("Bridge error response must be an object");
      }
      const error = (result as Record<string, unknown>)["error"];
      if (typeof error !== "object" || error === null || Array.isArray(error)) {
        throw new TypeError("Bridge error detail must be an object");
      }
      expect((result as Record<string, unknown>)["type"]).toBe("error");
      expect((error as Record<string, unknown>)["code"]).toMatch(
        /^(?:invalid_request|upstream_503)$/u,
      );
      expect(Buffer.byteLength(sent[0] ?? "", "utf8")).toBeLessThan(1_024);
    }
  });

  it("fails boundedly on arbitrary upstream SSE event payloads", async () => {
    for (const payload of strings().slice(0, 256)) {
      const singleLinePayload = payload.replaceAll("\r", "\\r").replaceAll("\n", "\\n");
      const sent: string[] = [];
      const bridge = createWebSocketHttpBridge({
        responses: () =>
          Promise.resolve({
            status: 200,
            body: `data: ${singleLinePayload}\n\n`,
          }),
      });
      let validJson = true;
      try {
        JSON.parse(singleLinePayload);
      } catch {
        validJson = false;
      }

      if (singleLinePayload === "[DONE]") {
        await expect(
          bridge(connection(sent), JSON.stringify({ type: "response.create" })),
        ).resolves.toBeUndefined();
        expect(sent).toEqual([]);
      } else if (validJson) {
        const parsedPayload: unknown = JSON.parse(singleLinePayload);
        const terminalObserved =
          typeof parsedPayload === "object" &&
          parsedPayload !== null &&
          !Array.isArray(parsedPayload) &&
          ["response.completed", "response.failed", "error"].includes(
            (parsedPayload as Record<string, unknown>)["type"] as string,
          );
        await expect(
          bridge(connection(sent), JSON.stringify({ type: "response.create" })),
        ).resolves.toBeUndefined();
        expect(sent).toEqual(
          terminalObserved
            ? [singleLinePayload]
            : [
                singleLinePayload,
                JSON.stringify({
                  type: "error",
                  status: 502,
                  error: {
                    type: "invalid_request_error",
                    code: "stream_closed_before_terminal",
                    message: "Request could not be completed",
                  },
                }),
              ],
        );
      } else {
        await expect(
          bridge(connection(sent), JSON.stringify({ type: "response.create" })),
        ).resolves.toBeUndefined();
        expect(sent).toEqual([
          JSON.stringify({
            type: "error",
            status: 502,
            error: {
              type: "invalid_request_error",
              code: "invalid_upstream_event",
              message: "Request could not be completed",
            },
          }),
        ]);
      }
    }
  });

  it("rejects arbitrary token response values unless every secret field is valid", () => {
    const corpus = new DeterministicCorpus();
    for (let index = 0; index < FUZZ_CASES; index += 1) {
      const credential = parseOAuthTokenCredential(corpus.value());
      if (credential === null) continue;
      expect(credential.accessToken.length).toBeGreaterThan(0);
      expect(credential.refreshToken.length).toBeGreaterThan(0);
      expect(credential.expiresInSeconds).toBeGreaterThan(0);
    }
  });

  it("normalizes arbitrary quota header values without retaining their raw contents", () => {
    const corpus = new DeterministicCorpus();
    const id = accountId("00000000-0000-4000-8000-000000000099");
    for (let index = 0; index < FUZZ_CASES; index += 1) {
      const primary = corpus.string();
      const reset = corpus.string();
      const unknown = corpus.string();
      const values = new Map<string, string>([
        ["x-codex-primary-used-percent", primary],
        ["x-codex-primary-reset-at", reset],
        ["x-codex-fuzz-unknown", unknown],
      ]);
      const headers: HeaderReader = {
        get: (name) => values.get(name) ?? null,
        keys: () => values.keys(),
      };

      const parsed = parseQuotaHeaders({
        accountId: id,
        headers,
        observedAt: new Date("2026-07-23T00:00:00.000Z"),
        status: 429,
      });
      expect(parsed?.snapshot.windows.length ?? 0).toBeLessThanOrEqual(3);
      expect(parsed?.unknownHeaders).toEqual(["x-codex-fuzz-unknown"]);
      expect(parsed?.unknownHeaders).not.toContain(unknown);
      for (const window of parsed?.snapshot.windows ?? []) {
        if (window.usedPercent !== undefined) {
          expect(window.usedPercent).toBeGreaterThanOrEqual(0);
          expect(window.usedPercent).toBeLessThanOrEqual(100);
        }
      }
    }
  });
});
