import { redactText, sanitizeLogValue, type RedactedValue } from "./redaction.js";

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
