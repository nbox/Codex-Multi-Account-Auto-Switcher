import { Readable } from "node:stream";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  collectReplayableJsonBody,
  ReplayableBodySpoolBudget,
  ReplayableJsonBodyWriter,
} from "./replayable-json-body.js";

const filesystem = vi.hoisted(() => ({
  mkdtemp: vi.fn(),
  open: vi.fn(),
  rm: vi.fn(),
  statfs: vi.fn(),
}));

vi.mock("node:fs/promises", () => filesystem);

const PAYLOAD = JSON.stringify({ model: "gpt-test", input: "synthetic request body" });

function state(signal?: AbortSignal) {
  const handle = {
    write: vi.fn((_chunk: Uint8Array, _offset: number, length: number) =>
      Promise.resolve({ bytesWritten: length }),
    ),
    sync: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
  };
  filesystem.open.mockResolvedValue(handle);
  const budget = new ReplayableBodySpoolBudget(1_024);
  const release = vi.spyOn(budget, "release");
  const options = {
    maxBytes: 1_024,
    memoryBytes: 8,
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
