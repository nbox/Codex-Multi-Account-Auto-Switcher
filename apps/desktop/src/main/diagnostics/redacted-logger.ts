import { redactText, sanitizeLogValue, type RedactedValue } from "./redaction.js";
import type { HttpErrorResponseBodyDiagnostic } from "../router/fetch-account-upstream.js";
import type { LocalWebSocketMessageDiagnostic } from "@codex-switcher/router";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface RedactedLogEntry {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly eventCode: string;
  readonly message: string;
  readonly details?: RedactedValue;
  readonly repeatCount?: number;
}

export interface LogSink {
  write(entry: RedactedLogEntry): void;
  flush?(): void;
}

export class JsonLineLogSink implements LogSink {
  public constructor(private readonly writeLine: (line: string) => void) {}

  public write(entry: RedactedLogEntry): void {
    this.writeLine(`${JSON.stringify(entry)}\n`);
  }
}

export class RedactedLogger {
  public constructor(
    private readonly sink: LogSink,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  public debug(eventCode: string, message: string, details?: unknown): void {
    this.#emit("debug", eventCode, message, details);
  }

  public info(eventCode: string, message: string, details?: unknown): void {
    this.#emit("info", eventCode, message, details);
  }

  public warn(eventCode: string, message: string, details?: unknown): void {
    this.#emit("warn", eventCode, message, details);
  }

  public error(eventCode: string, message: string, details?: unknown): void {
    this.#emit("error", eventCode, message, details);
  }

  /** User-authorized diagnostic exception. Never pass request headers or credentials here. */
  public sensitiveUpstreamErrorBody(event: HttpErrorResponseBodyDiagnostic, buildId: string): void {
    try {
      this.sink.write({
        timestamp: this.now(),
        level: "warn",
        eventCode: "ROUTER_UPSTREAM_ERROR_BODY_SENSITIVE",
        message:
          event.format === "sse-event-data"
            ? "Unredacted upstream SSE error event; do not publish this log"
            : "Unredacted HTTP error response body; do not publish this log",
        details: {
          buildId,
          requestId: event.requestId,
          transport: event.transport,
          upstreamStatus: event.upstreamStatus,
          ...(event.format === undefined ? {} : { format: event.format }),
          ...(event.attempt === undefined ? {} : { attempt: event.attempt }),
          ...(event.sendOrdinal === undefined ? {} : { sendOrdinal: event.sendOrdinal }),
          phase: event.phase,
          chunkIndex: event.chunkIndex,
          bytesReceived: event.bytesReceived,
          bodyText: event.bodyText,
          bodyBase64: event.bodyBase64,
        },
      });
    } catch {
      // Sensitive capture is still diagnostic only; it cannot break routing.
    }
  }

  /**
   * Development-only forensic capture. The payload is deliberately written
   * through this separate method so raw protocol frames cannot enter normal
   * redacted logs or shareable diagnostic exports by accident.
   */
  public sensitiveLocalWebSocketMessage(
    event: LocalWebSocketMessageDiagnostic,
    buildId: string,
  ): void {
    try {
      this.sink.write({
        timestamp: this.now(),
        level: "warn",
        eventCode: "ROUTER_LOCAL_MESSAGE_SENSITIVE",
        message: "Unredacted local WebSocket message; do not publish this log",
        details: {
          buildId,
          requestId: event.requestId,
          transport: event.transport,
          route: event.route,
          stage: event.stage,
          reason: event.reason,
          ...(event.messageType === undefined ? {} : { messageType: event.messageType }),
          ingressBytes: event.ingressBytes,
          storage: event.storage,
          complete: event.complete,
          ...(event.rawBodyText === undefined ? {} : { rawBodyText: event.rawBodyText }),
          ...(event.rawBodyBase64 === undefined ? {} : { rawBodyBase64: event.rawBodyBase64 }),
        },
      });
    } catch {
      // Forensic capture must never affect request routing.
    }
  }

  public flush(): void {
    try {
      this.sink.flush?.();
    } catch {
      // Logging failure must not interrupt lifecycle recovery or shutdown.
    }
  }

  #emit(level: LogLevel, eventCode: string, message: string, details?: unknown): void {
    try {
      const entry: RedactedLogEntry = {
        timestamp: this.now(),
        level,
        eventCode: redactText(eventCode),
        message: redactText(message),
        ...(details === undefined ? {} : { details: sanitizeLogValue(details) }),
      };
      this.sink.write(entry);
    } catch {
      // Logging failure must not interrupt lifecycle recovery or shutdown.
    }
  }
}
