import { Readable } from "node:stream";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  collectReplayableJsonBody,
  DEFAULT_MAX_INGRESS_BODY_BYTES,
  DEFAULT_MEMORY_BODY_BYTES,
  ReplayableBodySpoolBudget,
  ReplayableJsonBodyWriter,
  SpoolCapacityError,
} from "./replayable-json-body.js";

const filesystem = vi.hoisted(() => ({
  mkdtemp: vi.fn(),
  open: vi.fn(),
  rm: vi.fn(),
  statfs: vi.fn(),
}));

vi.mock("node:fs/promises", () => filesystem);

const PAYLOAD = JSON.stringify({ model: "gpt-test", input: "synthetic request body" });
const MIB = 1_024 * 1_024;
const HEADROOM = 64 * MIB;

function latch<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function state(signal?: AbortSignal, maxBytes = 1_024, memoryBytes = 8) {
  const handle = {
    write: vi.fn((_chunk: Uint8Array, _offset: number, length: number) =>
      Promise.resolve({ bytesWritten: length }),
    ),
    sync: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
  };
  filesystem.open.mockResolvedValue(handle);
  const budget = new ReplayableBodySpoolBudget(maxBytes);
  const release = vi.spyOn(budget, "release");
  const options = {
    maxBytes,
    memoryBytes,
    spoolBudget: budget,
    temporaryRoot: "/synthetic-only",
    ...(signal === undefined ? {} : { signal }),
  };
  return { handle, budget, release, options, writer: new ReplayableJsonBodyWriter(options) };
}

beforeEach(() => {
  filesystem.mkdtemp.mockResolvedValue("/synthetic-only/codex-switcher-body-test");
  filesystem.rm.mockResolvedValue(undefined);
  filesystem.statfs.mockResolvedValue({ bavail: 1_000_000, bsize: 4_096 });
});

describe("capacity for growing temporary files", () => {
  it("spools a 10 MiB request with 400 MiB free without budgeting the 512 MiB ceiling", async () => {
    const current = state(undefined, DEFAULT_MAX_INGRESS_BODY_BYTES, DEFAULT_MEMORY_BODY_BYTES);
    filesystem.statfs.mockResolvedValue({ bavail: 400, bsize: MIB });
    const prefix = '{"model":"gpt-test","input":"';
    const body = await collectReplayableJsonBody(
      Readable.from([prefix, "x".repeat(10 * MIB), '"}']),
      current.options,
    );
    try {
      expect(body.storage).toBe("file");
      expect(body.byteLength).toBe(10 * MIB + prefix.length + 2);
      expect(filesystem.statfs).toHaveBeenCalledTimes(3);
    } finally {
      await body.dispose();
    }
    expect(current.budget.usedBytes).toBe(0);
  });

  it("rejects growth measuring actual remaining bytes near the headroom floor", async () => {
    const current = state(undefined, 10 * MIB);
    filesystem.statfs
      .mockResolvedValueOnce({ bavail: HEADROOM + 4 * MIB, bsize: 1 })
      .mockResolvedValueOnce({ bavail: HEADROOM + 1, bsize: 1 });
    const prefix = '{"input":"';
    try {
      await current.writer.write(prefix + "x".repeat(4 * MIB - prefix.length));
      const result = await current.writer.write('"}').catch((error: unknown) => error);
      expect(result).toBeInstanceOf(SpoolCapacityError);
      expect(result).toMatchObject({
        availableBytes: HEADROOM + 1,
        requestedBytes: 2,
        headroomBytes: HEADROOM,
        pendingBytes: 0,
      });
      expect(filesystem.statfs).toHaveBeenCalledTimes(2);
      expect(current.handle.write).toHaveBeenCalledTimes(1);
    } finally {
      await current.writer.abort();
    }
    expect(current.budget.usedBytes).toBe(0);
  });

  it("allows a write fitting exactly above the reserve without requiring a whole window", async () => {
    const current = state();
    filesystem.statfs.mockResolvedValue({
      bavail: HEADROOM + Buffer.byteLength(PAYLOAD),
      bsize: 1,
    });
    const body = await collectReplayableJsonBody(Readable.from([PAYLOAD]), current.options);
    await body.dispose();
    expect(current.budget.usedBytes).toBe(0);
  });

  it("continues to count live files for the process budget without double-charging their disk use", async () => {
    const first = state();
    const length = Buffer.byteLength(PAYLOAD);
    filesystem.statfs.mockResolvedValue({ bavail: HEADROOM + 2 * length, bsize: 1 });
    const live = await collectReplayableJsonBody(Readable.from([PAYLOAD]), first.options);
    try {
      expect(first.budget.usedBytes).toBe(length);
      // The first file is still live. statfs already reflects those bytes,
      // and finish must not leave the remainder of its window charged.
      const second = state();
      filesystem.statfs.mockResolvedValue({ bavail: HEADROOM + length, bsize: 1 });
      const body = await collectReplayableJsonBody(Readable.from([PAYLOAD]), {
        ...second.options,
        spoolBudget: first.budget,
      });
      expect(first.budget.usedBytes).toBe(2 * length);
      await body.dispose();
    } finally {
      await live.dispose();
    }
    expect(first.budget.usedBytes).toBe(0);
  });

  it("does not give another writer bytes that are still reserved", async () => {
    const first = state();
    const second = state();
    const length = Buffer.byteLength(PAYLOAD);
    const writing = latch<void>();
    const releaseWrite = latch<{ bytesWritten: number }>();
    filesystem.open.mockResolvedValueOnce(first.handle);
    filesystem.statfs.mockResolvedValue({ bavail: HEADROOM + length, bsize: 1 });
    first.handle.write.mockImplementationOnce(() => {
      writing.resolve();
      return releaseWrite.promise;
    });
    const pending = first.writer.write(PAYLOAD);
    await writing.promise;
    try {
      await expect(second.writer.write(PAYLOAD)).rejects.toMatchObject({
        message: "spool-capacity-exhausted",
        pendingBytes: length,
      });
      expect(second.handle.write).not.toHaveBeenCalled();
    } finally {
      releaseWrite.resolve({ bytesWritten: length });
      await pending;
      await first.writer.abort();
      await second.writer.abort();
    }
  });

  it("accounts for a write completing while another writer samples free space", async () => {
    const first = state();
    const second = state();
    const length = Buffer.byteLength(PAYLOAD);
    const writing = latch<void>();
    const releaseWrite = latch<{ bytesWritten: number }>();
    const sampling = latch<void>();
    const releaseSample = latch<{ bavail: number; bsize: number }>();
    filesystem.open.mockResolvedValueOnce(first.handle);
    filesystem.statfs
      .mockResolvedValueOnce({ bavail: HEADROOM + length, bsize: 1 })
      .mockImplementationOnce(() => {
        sampling.resolve();
        return releaseSample.promise;
      });
    first.handle.write.mockImplementationOnce(() => {
      writing.resolve();
      return releaseWrite.promise;
    });
    const pending = first.writer.write(PAYLOAD);
    await writing.promise;
    const secondWrite = second.writer.write(PAYLOAD);
    await sampling.promise;
    releaseWrite.resolve({ bytesWritten: length });
    await pending;
    releaseSample.resolve({ bavail: HEADROOM + length, bsize: 1 });
    try {
      await expect(secondWrite).rejects.toMatchObject({
        message: "spool-capacity-exhausted",
        pendingBytes: length,
      });
      expect(second.handle.write).not.toHaveBeenCalled();
    } finally {
      await first.writer.abort();
      await second.writer.abort();
    }
  });

  it("releases capacity and closes the file when abort races a pending capacity check", async () => {
    const current = state();
    const sampling = latch<void>();
    const releaseSample = latch<{ bavail: number; bsize: number }>();
    const stats = { bavail: HEADROOM + Buffer.byteLength(PAYLOAD), bsize: 1 };
    filesystem.statfs.mockResolvedValue(stats).mockImplementationOnce(() => {
      sampling.resolve();
      return releaseSample.promise;
    });
    const write = current.writer.write(PAYLOAD);
    await sampling.promise;
    const cleanup = current.writer.abort();
    expect(current.handle.close).not.toHaveBeenCalled();
    releaseSample.resolve(stats);
    await expect(write).rejects.toThrow("aborted");
    await cleanup;
    expect(current.handle.write).not.toHaveBeenCalled();
    expect(current.handle.close).toHaveBeenCalledOnce();
    expect(current.budget.usedBytes).toBe(0);

    const next = state();
    const body = await collectReplayableJsonBody(Readable.from([PAYLOAD]), next.options);
    await body.dispose();
    expect(next.budget.usedBytes).toBe(0);
  });
});

describe("request spool finalization ownership", () => {
  it.each(["sync", "close"] as const)(
    "cleans up after a writer %s failure and preserves its original error",
    async (operation) => {
      const current = state();
      const failure = new Error(`synthetic ${operation} failure`);
      current.handle[operation].mockRejectedValueOnce(failure);
      await current.writer.write(PAYLOAD);
      expect(current.budget.usedBytes).toBe(Buffer.byteLength(PAYLOAD));

      await expect(current.writer.finish()).rejects.toBe(failure);
      expect(current.handle.close).toHaveBeenCalledTimes(operation === "sync" ? 1 : 2);
      expect(filesystem.rm).toHaveBeenCalledExactlyOnceWith(
        "/synthetic-only/codex-switcher-body-test",
        { recursive: true, force: true },
      );
      expect(current.budget.usedBytes).toBe(0);
      expect(current.release).toHaveBeenCalledExactlyOnceWith(Buffer.byteLength(PAYLOAD));

      await current.writer.abort();
      await current.writer.abort();
      expect(filesystem.rm).toHaveBeenCalledTimes(1);
      expect(current.release).toHaveBeenCalledTimes(1);
      await expect(current.writer.finish()).rejects.toThrow("already finished");
    },
  );

  it.each(["sync", "close"] as const)(
    "the collector releases storage when finalization fails at %s",
    async (operation) => {
      const current = state();
      const failure = new Error(`synthetic collector ${operation} failure`);
      current.handle[operation].mockRejectedValueOnce(failure);

      await expect(
        collectReplayableJsonBody(Readable.from([PAYLOAD]), current.options),
      ).rejects.toBe(failure);
      expect(filesystem.rm).toHaveBeenCalledTimes(1);
      expect(current.budget.usedBytes).toBe(0);
      expect(current.release).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves the sync failure if cleanup also cannot close or remove the spool", async () => {
    const current = state();
    const failure = new Error("synthetic sync failure");
    current.handle.sync.mockRejectedValueOnce(failure);
    current.handle.close.mockRejectedValue(new Error("synthetic cleanup close failure"));
    filesystem.rm.mockRejectedValueOnce(new Error("synthetic cleanup removal failure"));
    await current.writer.write(PAYLOAD);

    await expect(current.writer.finish()).rejects.toBe(failure);
    expect(current.handle.close).toHaveBeenCalledTimes(1);
    expect(filesystem.rm).toHaveBeenCalledTimes(1);
    expect(current.budget.usedBytes).toBe(0);
    expect(current.release).toHaveBeenCalledTimes(1);
  });

  it("transfers successful storage to the body until its idempotent disposal", async () => {
    const current = state();
    await current.writer.write(PAYLOAD);
    const body = await current.writer.finish();
    expect(body.storage).toBe("file");
    expect(current.handle.sync).toHaveBeenCalledTimes(1);
    expect(current.handle.close).toHaveBeenCalledTimes(1);

    await current.writer.abort();
    expect(filesystem.rm).not.toHaveBeenCalled();
    expect(current.budget.usedBytes).toBe(body.byteLength);
    await body.dispose();
    await body.dispose();
    expect(filesystem.rm).toHaveBeenCalledTimes(1);
    expect(current.budget.usedBytes).toBe(0);
    expect(current.release).toHaveBeenCalledTimes(1);
  });

  it("cleans up a spooled request cancelled before finalization", async () => {
    const controller = new AbortController();
    const current = state(controller.signal);
    await current.writer.write(PAYLOAD);
    controller.abort();

    await expect(current.writer.finish()).rejects.toThrow("aborted");
    await current.writer.abort();
    expect(current.handle.sync).not.toHaveBeenCalled();
    expect(current.handle.close).toHaveBeenCalledTimes(1);
    expect(filesystem.rm).toHaveBeenCalledTimes(1);
    expect(current.budget.usedBytes).toBe(0);
    expect(current.release).toHaveBeenCalledTimes(1);
  });
});
