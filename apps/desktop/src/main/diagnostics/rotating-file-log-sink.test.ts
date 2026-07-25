import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { RotatingJsonFileLogSink } from "./bounded-log-store.js";
import { RedactedLogger } from "./redacted-logger.js";

describe("RotatingJsonFileLogSink", () => {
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
