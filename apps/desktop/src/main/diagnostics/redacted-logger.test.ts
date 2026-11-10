import { describe, expect, it, vi } from "vitest";

import { JsonLineLogSink, RedactedLogger, type RedactedLogEntry } from "./redacted-logger.js";
import { redactText, safeErrorMessage, sanitizeLogValue } from "./redaction.js";

const FIXTURE_SECRETS = [
  "access-token-test-value",
  "refresh-token-test-value",
  "id-token-test-value",
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
] as const;

describe("diagnostic redaction", () => {
  it("intentionally preserves full sensitive upstream error bodies without changing normal redaction", () => {
    const lines: string[] = [];
    const logger = new RedactedLogger(new JsonLineLogSink((line) => lines.push(line)));
    const body = JSON.stringify({
      detail: "private@example.com",
      access_token: FIXTURE_SECRETS[0],
      text: "x".repeat(20_000),
    });
    logger.sensitiveUpstreamErrorBody(
      {
        requestId: "fixture-request",
        transport: "http",
        upstreamStatus: 400,
        phase: "chunk",
        chunkIndex: 0,
        bytesReceived: Buffer.byteLength(body),
        bodyText: body,
        bodyBase64: Buffer.from(body).toString("base64"),
      },
      "fixture-build",
    );
    const entry = JSON.parse(lines[0] ?? "{}") as {
      details: { bodyText: string; bodyBase64: string };
    };
    expect(entry.details.bodyText).toBe(body);
    expect(Buffer.from(entry.details.bodyBase64, "base64").toString()).toBe(body);
    logger.warn("REGULAR_EVENT", "redaction stays enabled", { access_token: FIXTURE_SECRETS[0] });
    expect(lines[1]).not.toContain(FIXTURE_SECRETS[0]);
    const broken = new RedactedLogger({
      write() {
        throw new Error("sink failure");
      },
    });
    expect(() =>
      broken.sensitiveUpstreamErrorBody(
        {
          requestId: "fixture-request",
          transport: "http",
          upstreamStatus: 400,
          phase: "complete",
          chunkIndex: 0,
          bytesReceived: 0,
          bodyText: "",
          bodyBase64: "",
        },
        "fixture-build",
      ),
    ).not.toThrow();
  });

  it("preserves a full local forensic frame only through the sensitive sink", () => {
    const lines: string[] = [];
    const logger = new RedactedLogger(new JsonLineLogSink((line) => lines.push(line)));
    const body = JSON.stringify({
      type: "response.cancel",
      unexpected: { value: "access-token-private-frame" },
    });
    logger.sensitiveLocalWebSocketMessage(
      {
        requestId: "local-request",
        transport: "websocket-http",
        route: "responses",
        stage: "parse-message",
        reason: "unexpected-message-type",
        messageType: "response.cancel",
        ingressBytes: Buffer.byteLength(body),
        storage: "memory",
        complete: true,
        rawBodyText: body,
        rawBodyBase64: Buffer.from(body).toString("base64"),
      },
      "fixture-build",
    );
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      eventCode: "ROUTER_LOCAL_MESSAGE_SENSITIVE",
      details: { rawBodyText: body, messageType: "response.cancel" },
    });
    logger.warn("REGULAR_EVENT", "redacted operational log", { body });
    expect(lines[1]).not.toContain("access-token-private-frame");
  });

  it("redacts bearer, JWT, assignment, prefixed-token, and URL query forms", () => {
    const input = [
      `Bearer ${FIXTURE_SECRETS[0]}`,
      FIXTURE_SECRETS[3],
      `refresh_token=${FIXTURE_SECRETS[1]}`,
      `x-codex-switcher-client-token: ${FIXTURE_SECRETS[0]}`,
      `https://localhost/callback?code=oauth-code-value&state=csrf-state-value`,
      FIXTURE_SECRETS[2],
    ].join(" ");
    const output = redactText(input);

    for (const secret of FIXTURE_SECRETS) expect(output).not.toContain(secret);
    expect(output).toContain("[REDACTED]");
    expect(output).not.toContain("oauth-code-value");
    expect(output).not.toContain("csrf-state-value");
  });

  it("masks complete email addresses", () => {
    const output = redactText("account owner@example.com and x@example.org");

    expect(output).not.toContain("owner@example.com");
    expect(output).not.toContain("x@example.org");
    expect(output).toContain("o***@example.com");
    expect(output).toContain("***@example.org");
  });

  it("sanitizes nested sensitive keys, errors, circular values, and collection bounds", () => {
    const value: Record<string, unknown> = {
      accessToken: FIXTURE_SECRETS[0],
      nested: {
        tokenVersion: 3,
        authorization: `Bearer ${FIXTURE_SECRETS[1]}`,
      },
      error: Object.assign(new Error(`request failed: ${FIXTURE_SECRETS[2]}`), {
        code: "EAUTH",
        stack: `stack contains ${FIXTURE_SECRETS[0]}`,
        cause: Object.assign(new Error(`refresh_token=${FIXTURE_SECRETS[1]}`), {
          response: { status: 401, accessToken: FIXTURE_SECRETS[0] },
        }),
      }),
    };
    value["self"] = value;

    const serialized = JSON.stringify(sanitizeLogValue(value));
    for (const secret of FIXTURE_SECRETS) expect(serialized).not.toContain(secret);
    expect(serialized).toContain('"tokenVersion":3');
    expect(serialized).toContain("stack contains [REDACTED]");
    expect(serialized).toContain('"code":"EAUTH"');
    expect(serialized).toContain('"status":401');
    expect(serialized).toContain('"cause"');
    expect(serialized).toContain("[CIRCULAR]");
  });

  it("emits stable JSON lines containing no fixture secret", () => {
    const entries: RedactedLogEntry[] = [];
    const lines: string[] = [];
    const sink = {
      write(entry: RedactedLogEntry) {
        entries.push(entry);
      },
    };
    const logger = new RedactedLogger(sink, () => "2026-07-21T00:00:00.000Z");
    const jsonSink = new JsonLineLogSink((line) => lines.push(line));

    logger.error("APP_START_FAILED", `Bearer ${FIXTURE_SECRETS[0]}`, {
      refreshToken: FIXTURE_SECRETS[1],
      safeCode: "VAULT_LOCKED",
    });
    jsonSink.write(
      entries[0] ??
        (() => {
          throw new Error("Expected log entry");
        })(),
    );

    const output = lines.join("");
    for (const secret of FIXTURE_SECRETS) expect(output).not.toContain(secret);
    expect(JSON.parse(output)).toMatchObject({
      timestamp: "2026-07-21T00:00:00.000Z",
      level: "error",
      eventCode: "APP_START_FAILED",
      details: { refreshToken: "[REDACTED]", safeCode: "VAULT_LOCKED" },
    });
  });

  it("redacts generated secret placements without leaking their sentinels", () => {
    for (let index = 0; index < 128; index += 1) {
      const sentinel = `access-token-property-${index.toString(36).padStart(4, "0")}`;
      const variants: unknown[] = [
        `Bearer ${sentinel}`,
        `https://localhost/callback?code=${sentinel}&state=${sentinel}`,
        { accessToken: sentinel },
        { nested: [{ authorization: `Bearer ${sentinel}` }] },
        new Error(`access_token=${sentinel}`),
      ];

      for (const variant of variants) {
        expect(JSON.stringify(sanitizeLogValue(variant))).not.toContain(sentinel);
      }
    }
  });

  it("does not let sink failures escape lifecycle code", () => {
    const logger = new RedactedLogger({
      write: vi.fn(() => {
        throw new Error("broken sink");
      }),
    });
    expect(() => logger.warn("TEST_SINK_FAILURE", "still safe")).not.toThrow();
    expect(safeErrorMessage(new Error(`Bearer ${FIXTURE_SECRETS[0]}`), "fallback")).not.toContain(
      FIXTURE_SECRETS[0],
    );
  });
});
