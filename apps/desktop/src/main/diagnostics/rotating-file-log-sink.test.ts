import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { RotatingJsonFileLogSink } from "./bounded-log-store.js";
import { RedactedLogger } from "./redacted-logger.js";

describe("RotatingJsonFileLogSink", () => {
  it("persists explicitly authorized sensitive response bytes without redaction or truncation", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-sensitive-logs-"));
    const filePath = path.join(directory, "application.log");
    const logger = new RedactedLogger(new RotatingJsonFileLogSink(filePath));
    const body = JSON.stringify({
      detail: "Bearer private-response-token",
      text: "x".repeat(20_000),
    });
    logger.sensitiveUpstreamErrorBody(
      {
        requestId: "fixture",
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
    const entry = JSON.parse(await readFile(filePath, "utf8")) as {
      details: { bodyText: string; bodyBase64: string };
    };
    expect(entry.details.bodyText).toBe(body);
    expect(Buffer.from(entry.details.bodyBase64, "base64").toString()).toBe(body);
    if (process.platform !== "win32") expect((await stat(filePath)).mode & 0o777).toBe(0o600);
  });

  it("persists redacted local JSON lines with owner-only permissions", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-logs-"));
    const filePath = path.join(directory, "nested", "application.log");
    const logger = new RedactedLogger(
      new RotatingJsonFileLogSink(filePath, 1_024),
      () => "2026-07-23T10:00:00.000Z",
    );

    logger.error("CRASH_RECORDED", "Bearer secret-value", {
      accessToken: "secret-value",
    });

    const content = await readFile(filePath, "utf8");
    expect(content).toContain("CRASH_RECORDED");
    expect(content).not.toContain("secret-value");
    if (process.platform !== "win32") {
      expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    }
  });

  it("keeps one bounded previous file on rotation", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-logs-"));
    const filePath = path.join(directory, "application.log");
    const sink = new RotatingJsonFileLogSink(filePath, 1_024);
    const logger = new RedactedLogger(sink, () => "2026-07-23T10:00:00.000Z");

    for (let index = 0; index < 20; index += 1) {
      logger.info("BOUNDED_EVENT", "x".repeat(100), { index });
    }

    await expect(stat(filePath)).resolves.toBeDefined();
    await expect(stat(`${filePath}.previous`)).resolves.toBeDefined();
  });
});
