import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocalUsageReadWorker } from "./usage-summary-read-worker-client.js";
import type {
  LocalUsageReadMessage,
  LocalUsageReadRequest,
  LocalUsageReadSnapshot,
} from "./usage-summary-read-worker-protocol.js";

const REQUEST: LocalUsageReadRequest = {
  startAt: "2026-09-01T00:00:00.000Z",
  endAt: "2026-10-01T00:00:00.000Z",
  budgetBytes: 100 * 1024 * 1024,
};
const SNAPSHOT: LocalUsageReadSnapshot = {
  routingUsage: {
    observedEventCount: 0,
    requestCount: 0,
    completedCount: 0,
    failedCount: 0,
    switchedRequestCount: 0,
    activeAccountSwitchCount: 0,
    accounts: [],
    days: [],
  },
  tokenUsage: {
    totals: {
      responseCount: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 0,
    },
    accounts: [],
    models: [],
    days: [],
  },
  storage: {
    budgetBytes: REQUEST.budgetBytes,
    usedBytes: 0,
    oldestRetainedAt: null,
    eventCount: 0,
    requestCount: 0,
    tokenRecordCount: 0,
  },
};

class FakeWorker extends EventEmitter {
  readonly postMessage = vi.fn<(message: LocalUsageReadMessage) => void>();
  readonly terminate = vi.fn(() => Promise.resolve(0));
  readonly unref = vi.fn();
}

afterEach(() => vi.useRealTimers());

describe("LocalUsageReadWorker", () => {
  it("starts lazily and coalesces identical active and queued reads", async () => {
    const worker = new FakeWorker();
    const create = vi.fn(() => worker);
    const reader = new LocalUsageReadWorker("/test/metadata.sqlite3", create);
    expect(create).not.toHaveBeenCalled();
    const active = reader.read(REQUEST);
    expect(reader.read({ ...REQUEST })).toBe(active);
    const nextRequest = { ...REQUEST, budgetBytes: 500 * 1024 * 1024 };
    const next = reader.read(nextRequest);
    expect(reader.read(nextRequest)).toBe(next);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    const firstId = worker.postMessage.mock.calls[0]?.[0].id;
    worker.emit("message", { id: firstId, snapshot: SNAPSHOT });
    await expect(active).resolves.toEqual(SNAPSHOT);
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    worker.emit("message", { id: worker.postMessage.mock.calls[1]?.[0].id, snapshot: SNAPSHOT });
    await expect(next).resolves.toEqual(SNAPSHOT);
    await reader.close();
  });

  it("keeps only the latest queued range and ignores stale worker replies", async () => {
    const worker = new FakeWorker();
    const reader = new LocalUsageReadWorker("/test/metadata.sqlite3", () => worker);
    const active = reader.read(REQUEST);
    let latest = active;
    const superseded: Promise<void>[] = [];
    for (let index = 1; index <= 100; index += 1) {
      if (index > 1) superseded.push(expect(latest).rejects.toMatchObject({ code: "SUPERSEDED" }));
      latest = reader.read({ ...REQUEST, budgetBytes: REQUEST.budgetBytes + index });
    }
    await Promise.all(superseded);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    const firstId = worker.postMessage.mock.calls[0]?.[0].id;
    worker.emit("message", { id: firstId, snapshot: SNAPSHOT });
    await active;
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    expect(worker.postMessage.mock.calls[1]?.[0].request.budgetBytes).toBe(
      REQUEST.budgetBytes + 100,
    );
    worker.emit("message", { id: firstId, failed: true });
    worker.emit("message", { id: worker.postMessage.mock.calls[1]?.[0].id, snapshot: SNAPSHOT });
    await expect(latest).resolves.toEqual(SNAPSHOT);
    await reader.close();
  });

  it.each(["error", "exit"])(
    "releases a worker after %s before recovery and ignores old replies",
    async (event) => {
      const first = new FakeWorker();
      const second = new FakeWorker();
      let release!: (code: number) => void;
      first.terminate.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const create = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
      const reader = new LocalUsageReadWorker("/test/metadata.sqlite3", create);
      const active = reader.read(REQUEST);
      const queued = reader.read({ ...REQUEST, budgetBytes: REQUEST.budgetBytes + 1 });
      const failedActive = expect(active).rejects.toMatchObject({ code: "FAILED" });
      const failedQueued = expect(queued).rejects.toMatchObject({ code: "FAILED" });
      first.emit(event, event === "error" ? new Error("test crash") : 1);
      await Promise.all([failedActive, failedQueued]);
      const recovery = reader.read(REQUEST);
      expect(create).toHaveBeenCalledTimes(1);
      release(1);
      await Promise.resolve();
      await Promise.resolve();
      expect(create).toHaveBeenCalledTimes(2);
      first.emit("exit", 1);
      first.emit("message", { id: second.postMessage.mock.calls[0]?.[0].id, snapshot: SNAPSHOT });
      second.emit("message", { id: second.postMessage.mock.calls[0]?.[0].id, snapshot: SNAPSHOT });
      await expect(recovery).resolves.toEqual(SNAPSHOT);
      await reader.close();
    },
  );

  it("cleans up a worker when posting the job fails", async () => {
    const worker = new FakeWorker();
    worker.postMessage.mockImplementation(() => {
      throw new Error("posting failed");
    });
    const reader = new LocalUsageReadWorker("/test/metadata.sqlite3", () => worker);
    await expect(reader.read(REQUEST)).rejects.toMatchObject({ code: "FAILED" });
    expect(worker.terminate).toHaveBeenCalledOnce();
    await reader.close();
  });

  it("cleans up a failed query while keeping the healthy worker reusable", async () => {
    const worker = new FakeWorker();
    const reader = new LocalUsageReadWorker("/test/metadata.sqlite3", () => worker);
    const failed = reader.read(REQUEST);
    const rejected = expect(failed).rejects.toMatchObject({ code: "FAILED" });
    worker.emit("message", { id: worker.postMessage.mock.calls[0]?.[0].id, failed: true });
    await rejected;
    const next = reader.read(REQUEST);
    worker.emit("message", { id: worker.postMessage.mock.calls[1]?.[0].id, snapshot: SNAPSHOT });
    await expect(next).resolves.toEqual(SNAPSHOT);
    expect(worker.terminate).not.toHaveBeenCalled();
    await reader.close();
  });

  it("terminates a stalled read after thirty seconds and can recover", async () => {
    vi.useFakeTimers();
    const first = new FakeWorker();
    const second = new FakeWorker();
    const reader = new LocalUsageReadWorker(
      "/test/metadata.sqlite3",
      vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second),
    );
    const stalled = reader.read(REQUEST);
    const rejected = expect(stalled).rejects.toMatchObject({ code: "FAILED" });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(first.terminate).toHaveBeenCalledOnce();
    const recovery = reader.read(REQUEST);
    second.emit("message", { id: second.postMessage.mock.calls[0]?.[0].id, snapshot: SNAPSHOT });
    await expect(recovery).resolves.toEqual(SNAPSHOT);
    await reader.close();
  });

  it("closes active and queued reads, awaits termination and never respawns", async () => {
    const worker = new FakeWorker();
    let release!: (code: number) => void;
    worker.terminate.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const create = vi.fn(() => worker);
    const reader = new LocalUsageReadWorker("/test/metadata.sqlite3", create);
    const active = reader.read(REQUEST);
    const queued = reader.read({ ...REQUEST, budgetBytes: REQUEST.budgetBytes + 1 });
    const rejectedActive = expect(active).rejects.toMatchObject({ code: "CLOSED" });
    const rejectedQueued = expect(queued).rejects.toMatchObject({ code: "CLOSED" });
    const closing = reader.close();
    expect(reader.close()).toBe(closing);
    await Promise.all([rejectedActive, rejectedQueued]);
    await expect(reader.read(REQUEST)).rejects.toMatchObject({ code: "CLOSED" });
    release(1);
    await closing;
    expect(create).toHaveBeenCalledOnce();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it("handles construction failures and closing before any read", async () => {
    const create = vi.fn(() => {
      throw new Error("worker unavailable");
    });
    const reader = new LocalUsageReadWorker("/test/metadata.sqlite3", create);
    await expect(reader.read(REQUEST)).rejects.toMatchObject({ code: "FAILED" });
    await reader.close();
    const neverStarted = new LocalUsageReadWorker("/test/metadata.sqlite3", create);
    await neverStarted.close();
    await expect(neverStarted.read(REQUEST)).rejects.toMatchObject({ code: "CLOSED" });
    expect(create).toHaveBeenCalledOnce();
  });
});
