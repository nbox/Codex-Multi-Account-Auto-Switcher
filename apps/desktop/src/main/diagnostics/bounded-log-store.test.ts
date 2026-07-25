import { describe, expect, it } from "vitest";

import {
  BoundedLogStore,
  CompositeLogSink,
  ConsecutiveCoalescingLogSink,
} from "./bounded-log-store.js";
import { RedactedLogger, type RedactedLogEntry } from "./redacted-logger.js";

describe("BoundedLogStore", () => {
  it("searches newest redacted entries and enforces capacity", () => {
    const store = new BoundedLogStore(2);
    const logger = new RedactedLogger(store, () => "2026-07-23T10:00:00.000Z");
    logger.info("FIRST", "discarded");
    logger.warn("ROUTER_WAIT", "Waiting for owner@example.com");
    logger.error("ROUTER_FAILED", "Bearer access-token-secret");

    const results = store.search({ query: "router", limit: 10 });
    expect(results).toHaveLength(2);
    expect(results[0]?.eventCode).toBe("ROUTER_FAILED");
    expect(JSON.stringify(results)).not.toContain("access-token-secret");
    expect(JSON.stringify(results)).not.toContain("owner@example.com");
    expect(store.search({ query: "discarded", limit: 10 })).toEqual([]);
  });

  it("keeps remaining sinks alive when one sink throws", () => {
    const entries: RedactedLogEntry[] = [];
    const sink = new CompositeLogSink([
      {
        write: () => {
          throw new Error("failed");
        },
      },
      { write: (entry) => entries.push(entry) },
    ]);
    new RedactedLogger(sink).info("SAFE", "still recorded");
    expect(entries).toHaveLength(1);
  });

  it("collapses adjacent in-memory duplicates but preserves changed entries", () => {
    const store = new BoundedLogStore();
    const timestamps = [
      "2026-07-23T10:00:00.000Z",
      "2026-07-23T10:00:01.000Z",
      "2026-07-23T10:00:02.000Z",
      "2026-07-23T10:00:03.000Z",
    ];
    const logger = new RedactedLogger(store, () => timestamps.shift() ?? timestamps[0] ?? "");
    logger.info("POLL", "same", { state: "ready" });
    logger.info("POLL", "same", { state: "ready" });
    logger.info("POLL", "same", { state: "ready" });
    logger.info("POLL", "changed", { state: "error" });

    const entries = store.search({ query: "poll", limit: 10 });
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      timestamp: "2026-07-23T10:00:02.000Z",
      repeatCount: 3,
    });
    expect(entries[0]).not.toHaveProperty("repeatCount");
  });

  it("persists a compact repeat summary on change or flush", () => {
    const entries: RedactedLogEntry[] = [];
    const sink = new ConsecutiveCoalescingLogSink({
      write: (entry) => entries.push(entry),
    });
    const repeated = {
      timestamp: "2026-07-23T10:00:00.000Z",
      level: "info",
      eventCode: "POLL",
      message: "same",
    } as const;

    sink.write(repeated);
    sink.write({ ...repeated, timestamp: "2026-07-23T10:00:01.000Z" });
    sink.write({ ...repeated, timestamp: "2026-07-23T10:00:02.000Z" });
    expect(entries).toHaveLength(1);
    sink.flush();

    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      eventCode: "LOG_REPEAT_SUMMARY",
      details: {
        originalEventCode: "POLL",
        repeatCount: 3,
        firstTimestamp: "2026-07-23T10:00:00.000Z",
        lastTimestamp: "2026-07-23T10:00:02.000Z",
      },
    });
  });
});
