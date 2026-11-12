import type { LogLevel, LogSink, RedactedLogEntry } from "./redacted-logger.js";
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

const DEFAULT_CAPACITY = 1_000;
const MAX_REPEAT_COUNT = 1_000_000;

function fingerprint(entry: RedactedLogEntry): string {
  return JSON.stringify({
    level: entry.level,
    eventCode: entry.eventCode,
    message: entry.message,
    details: entry.details,
  });
}

export interface LogSearchInput {
  readonly query: string;
  readonly levels?: readonly LogLevel[];
  readonly limit: number;
  readonly excludeSensitive?: boolean;
}

function boundedCapacity(capacity: number | undefined): number {
  const selected = capacity ?? DEFAULT_CAPACITY;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > 10_000) {
    throw new RangeError("Log store capacity is invalid");
  }
  return selected;
}

export class BoundedLogStore implements LogSink {
  readonly #capacity: number;
  readonly #entries: RedactedLogEntry[] = [];

  public constructor(capacity?: number) {
    this.#capacity = boundedCapacity(capacity);
  }

  public write(entry: RedactedLogEntry): void {
    const previous = this.#entries.at(-1);
    if (previous !== undefined && fingerprint(previous) === fingerprint(entry)) {
      this.#entries[this.#entries.length - 1] = {
        ...previous,
        timestamp: entry.timestamp,
        repeatCount: Math.min(MAX_REPEAT_COUNT, (previous.repeatCount ?? 1) + 1),
      };
      return;
    }
    this.#entries.push(entry);
    if (this.#entries.length > this.#capacity) {
      this.#entries.splice(0, this.#entries.length - this.#capacity);
    }
  }

  public search(input: LogSearchInput): readonly RedactedLogEntry[] {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 200) {
      throw new RangeError("Log search limit is invalid");
    }
    const query = input.query.trim().toLocaleLowerCase();
    const levels = input.levels === undefined ? null : new Set(input.levels);
    return this.#entries
      .filter(
        ({ eventCode }) =>
          !input.excludeSensitive ||
          (eventCode !== "ROUTER_UPSTREAM_ERROR_BODY_SENSITIVE" &&
            eventCode !== "ROUTER_LOCAL_MESSAGE_SENSITIVE"),
      )
      .filter((entry) => levels === null || levels.has(entry.level))
      .filter((entry) => {
        if (query.length === 0) return true;
        return `${entry.eventCode}\n${entry.message}`.toLocaleLowerCase().includes(query);
      })
      .slice(-input.limit)
      .reverse();
  }
}

export class CompositeLogSink implements LogSink {
  readonly #sinks: LogSink[];

  public constructor(sinks: readonly LogSink[]) {
    this.#sinks = [...sinks];
  }

  public add(sink: LogSink): void {
    this.#sinks.push(sink);
  }

  public write(entry: RedactedLogEntry): void {
    for (const sink of this.#sinks) {
      try {
        sink.write(entry);
      } catch {
        // One diagnostic sink must not block the others.
      }
    }
  }

  public flush(): void {
    for (const sink of this.#sinks) {
      try {
        sink.flush?.();
      } catch {
        // One diagnostic sink must not block the others.
      }
    }
  }
}

/**
 * Coalesces only adjacent identical entries for sinks that are persisted to disk.
 * The first occurrence is written immediately; a compact summary is emitted when
 * the run changes or the sink is flushed, so a crash can never hide the first event.
 */
export class ConsecutiveCoalescingLogSink implements LogSink {
  readonly #sink: LogSink;
  #last: RedactedLogEntry | undefined;
  #lastTimestamp: string | undefined;
  #repeatCount = 0;

  public constructor(sink: LogSink) {
    this.#sink = sink;
  }

  public write(entry: RedactedLogEntry): void {
    if (this.#last !== undefined && fingerprint(this.#last) === fingerprint(entry)) {
      this.#repeatCount = Math.min(MAX_REPEAT_COUNT, this.#repeatCount + 1);
      this.#lastTimestamp = entry.timestamp;
      return;
    }
    this.#flushRepeatSummary();
    this.#sink.write(entry);
    this.#last = entry;
    this.#lastTimestamp = entry.timestamp;
    this.#repeatCount = 1;
  }

  public flush(): void {
    this.#flushRepeatSummary();
    this.#last = undefined;
    this.#lastTimestamp = undefined;
    this.#repeatCount = 0;
    this.#sink.flush?.();
  }

  #flushRepeatSummary(): void {
    if (this.#last === undefined || this.#repeatCount < 2) return;
    this.#sink.write({
      timestamp: this.#lastTimestamp ?? this.#last.timestamp,
      level: "debug",
      eventCode: "LOG_REPEAT_SUMMARY",
      message: "Previous log entry repeated",
      details: {
        originalEventCode: this.#last.eventCode,
        repeatCount: this.#repeatCount,
        firstTimestamp: this.#last.timestamp,
        lastTimestamp: this.#lastTimestamp ?? this.#last.timestamp,
      },
    });
    this.#repeatCount = 1;
  }
}

const DEFAULT_MAX_LOG_BYTES = 2 * 1024 * 1024;

export class RotatingJsonFileLogSink implements LogSink {
  readonly #filePath: string;
  readonly #maxBytes: number;

  public constructor(filePath: string, maxBytes: number = DEFAULT_MAX_LOG_BYTES) {
    if (
      filePath.includes("\0") ||
      !path.isAbsolute(filePath) ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1_024 ||
      maxBytes > 64 * 1024 * 1024
    ) {
      throw new Error("Local log sink configuration is invalid");
    }
    this.#filePath = filePath;
    this.#maxBytes = maxBytes;
  }

  public write(entry: RedactedLogEntry): void {
    mkdirSync(path.dirname(this.#filePath), { recursive: true, mode: 0o700 });
    const line = `${JSON.stringify(entry)}\n`;
    let currentSize = 0;
    try {
      currentSize = statSync(this.#filePath).size;
    } catch {
      // A missing file is created by appendFileSync.
    }
    if (currentSize + Buffer.byteLength(line, "utf8") > this.#maxBytes) {
      const previousPath = `${this.#filePath}.previous`;
      rmSync(previousPath, { force: true });
      try {
        renameSync(this.#filePath, previousPath);
      } catch {
        // The first rotation can race only with a missing file; append still creates it safely.
      }
    }
    appendFileSync(this.#filePath, line, { encoding: "utf8", mode: 0o600 });
  }
}
