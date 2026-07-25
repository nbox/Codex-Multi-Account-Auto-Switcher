import { describe, expect, it } from "vitest";

import { analyzeDevelopmentTrace } from "../scripts/analyze-development-trace.mjs";

function entry(
  timestamp: string,
  eventCode: string,
  details: Record<string, unknown> = {},
  level = "info",
) {
  return { timestamp, level, eventCode, message: eventCode, details };
}

describe("development trace analyzer", () => {
  it("accepts a complete, clean manual smoke trace", () => {
    const sessionId = "session-1";
    const report = analyzeDevelopmentTrace([
      entry("2026-07-23T12:00:00.000Z", "DEV_SESSION_STARTED", {
        sessionId,
        appVersion: "0.1.0",
        platform: "darwin",
        architecture: "arm64",
      }),
      entry("2026-07-23T12:00:01.000Z", "DEV_IPC_ACTION", {
        sessionId,
        channel: "codex-switcher:accounts:authorize",
        outcome: "success",
        durationMs: 10,
      }),
      entry("2026-07-23T12:00:02.000Z", "DEV_ROUTER_REQUEST", {
        sessionId,
        outcome: "request-completed",
        durationMs: 100,
      }),
      entry("2026-07-23T12:00:03.000Z", "DEV_RENDER_SUMMARY", {
        sessionId,
        samples: [{ commits: 2, maxActualDurationMs: 10 }],
      }),
      entry("2026-07-23T12:01:00.000Z", "DEV_SESSION_ENDED", { sessionId }),
    ]);

    expect(report.status).toBe("pass");
    expect(report.actions.total).toBe(1);
    expect(report.router.completed).toBe(1);
    expect(report.renderer.commits).toBe(2);
  });

  it("fails an incomplete session with action and operational errors", () => {
    const sessionId = "session-2";
    const report = analyzeDevelopmentTrace([
      entry("2026-07-23T12:00:00.000Z", "DEV_SESSION_STARTED", { sessionId }),
      entry("2026-07-23T12:00:01.000Z", "DEV_IPC_ACTION", {
        sessionId,
        outcome: "error",
      }),
      entry("2026-07-23T12:00:02.000Z", "APP_FAILURE", {}, "error"),
    ]);

    expect(report.status).toBe("fail");
    expect(report.findings.map((finding) => finding.code)).toEqual(
      expect.arrayContaining(["session-not-closed", "failed-actions", "operational-errors"]),
    );
  });
});
