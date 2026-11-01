import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IPC_API_VERSION, type SessionHistoryStatusResponse } from "@codex-switcher/shared-ipc";
import { SessionHistoryReadWorker } from "./session-history-read-worker-client.js";

class FakeWorker extends EventEmitter {
  readonly postMessage = vi.fn();
  readonly unref = vi.fn();
  readonly terminate = vi.fn(() => Promise.resolve(0));
}
const preview = {
  sourceProvider: "openai" as const,
  targetProvider: "codex-switcher" as const,
  jsonlFilesScanned: 1,
  jsonlFilesMatched: 1,
  jsonlRecordsMatched: 2,
  sqliteDatabasesScanned: 0,
  sqliteDatabasesMatched: 0,
  sqliteRowsMatched: 0,
  methods: ["jsonl" as const],
};
const status: SessionHistoryStatusResponse = {
  apiVersion: IPC_API_VERSION,
  forward: preview,
  reverse: { ...preview, sourceProvider: "codex-switcher", targetProvider: "openai" },
  repairRequired: false,
  backupAvailable: false,
  recovery: null,
};

afterEach(() => vi.useRealTimers());

describe("session history read worker", () => {
  it("coalesces cold reads without reporting a fabricated empty snapshot", async () => {
    const worker = new FakeWorker();
    const reader = new SessionHistoryReadWorker("/fixture", () => worker);
    const pending = reader.read();
    expect(reader.read()).toBe(pending);
    let resolved = false;
    void pending.then(() => {
      resolved = true;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    worker.emit("message", { status });
    await expect(pending).resolves.toEqual(status);
    await reader.close();
    expect(worker.terminate).toHaveBeenCalledOnce();
    await expect(reader.read()).rejects.toThrow("closed");
  });

  it("fails boundedly and terminates a stuck reader without returning false counts", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker();
    const reader = new SessionHistoryReadWorker("/fixture", () => worker);
    const pending = reader.read();
    const rejected = expect(pending).rejects.toThrow("unavailable");
    await vi.advanceTimersByTimeAsync(120_000);
    await rejected;
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await reader.close();
  });

  it("ignores stale replies after worker failure and waits for termination before replacement", async () => {
    const first = new FakeWorker();
    const second = new FakeWorker();
    let finish!: (code: number) => void;
    first.terminate.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValue(second);
    const reader = new SessionHistoryReadWorker("/fixture", factory);
    const pending = reader.read();
    const rejected = expect(pending).rejects.toThrow("unavailable");
    first.emit("error", new Error("fixture"));
    await rejected;
    const next = reader.read();
    expect(factory).toHaveBeenCalledOnce();
    finish(0);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(factory).toHaveBeenCalledTimes(2);
    first.emit("message", { status });
    second.emit("message", { status });
    await expect(next).resolves.toEqual(status);
    await reader.close();
  });
});
