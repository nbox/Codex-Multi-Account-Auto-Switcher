import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import {
  collectReplayableJsonBody,
  materializeReplayableJsonBody,
  ReplayableBodySpoolBudget,
  ReplayableJsonBodyWriter,
} from "./replayable-json-body.js";

function chunks(...values: readonly string[]): AsyncIterable<string> {
  return Readable.from(values);
}

describe("replayable JSON request bodies", () => {
  it("keeps small bodies in memory and extracts bounded routing metadata", async () => {
    const body = await collectReplayableJsonBody(
      chunks(
        '{"model":"gpt-test","prompt_cache_key":"thread-a",',
        '"previous_response_id":"resp-a","input":"hello"}',
      ),
      { maxBytes: 4_096 },
    );
    try {
      expect(body.storage).toBe("memory");
      expect(body.metadata).toEqual({
        accountScopedReferences: false,
        model: "gpt-test",
        promptCacheKey: "thread-a",
        previousResponseId: "resp-a",
      });
      await expect(materializeReplayableJsonBody(body)).resolves.toMatchObject({
        model: "gpt-test",
        input: "hello",
      });
    } finally {
      await body.dispose();
    }
  });

  it("spills across chunks and remains replayable without retaining the source", async () => {
    const writer = new ReplayableJsonBodyWriter({ maxBytes: 16_384, memoryBytes: 32 });
    await writer.write('{"model":"gpt-test","input":"');
    await writer.write("x".repeat(1_024));
    await writer.write('"}');
    const body = await writer.finish();
    try {
      expect(body.storage).toBe("file");
      expect(body.byteLength).toBeGreaterThan(1_024);
      const first = await body.readText(2_048);
      const second = await body.readText(2_048);
      expect(second).toBe(first);
      expect(JSON.parse(first)).toMatchObject({ model: "gpt-test" });
    } finally {
      await body.dispose();
    }
    await expect(body.readText(2_048)).rejects.toThrow("disposed");
  });

  it("rejects the first byte beyond the configured ingress ceiling", async () => {
    await expect(
      collectReplayableJsonBody(chunks('{"model":"gpt-test","input":"too-large"}'), {
        maxBytes: 16,
      }),
    ).rejects.toThrow("body-too-large");
  });

  it("rejects unterminated root JSON before routing", async () => {
    await expect(
      collectReplayableJsonBody(chunks('{"model":"gpt-test"'), { maxBytes: 4_096 }),
    ).rejects.toThrow("invalid-json");
  });

  it("bounds aggregate temporary storage and releases it with the body", async () => {
    const budget = new ReplayableBodySpoolBudget(1_024);
    const firstWriter = new ReplayableJsonBodyWriter({
      maxBytes: 2_048,
      memoryBytes: 16,
      spoolBudget: budget,
    });
    await firstWriter.write(JSON.stringify({ input: "x".repeat(700) }));
    const first = await firstWriter.finish();
    expect(budget.usedBytes).toBe(first.byteLength);

    const secondWriter = new ReplayableJsonBodyWriter({
      maxBytes: 2_048,
      memoryBytes: 16,
      spoolBudget: budget,
    });
    await expect(secondWriter.write(JSON.stringify({ input: "y".repeat(700) }))).rejects.toThrow(
      "spool-budget-exhausted",
    );
    await secondWriter.abort();

    await first.dispose();
    expect(budget.usedBytes).toBe(0);
  });
});

describe("bounded semantic reference inspection and abort cleanup", () => {
  it("detects escaped account-scoped keys across ingress chunks without retaining input", async () => {
    const body = await collectReplayableJsonBody(
      chunks('{"input":[{"fi', 'le_\\u0069d" : "opaque"}]}'),
    );
    expect(body.metadata.accountScopedReferences).toBe(true);
    expect(JSON.stringify(body.metadata)).not.toContain("opaque");
    await body.dispose();
  });

  it("aborts an open spool source and releases its file and reservation", async () => {
    const { mkdtemp, readdir, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const root = await mkdtemp(path.join(tmpdir(), "spool-abort-test-"));
    const budget = new ReplayableBodySpoolBudget(2 * 1024 * 1024);
    const body = await collectReplayableJsonBody(
      chunks(JSON.stringify({ input: "x".repeat(1024 * 1024) })),
      { temporaryRoot: root, spoolBudget: budget, memoryBytes: 16 },
    );
    try {
      const controller = new AbortController();
      const iterator = body.open(controller.signal)[Symbol.asyncIterator]();
      expect((await iterator.next()).done).toBe(false);
      controller.abort();
      await expect(iterator.next()).rejects.toMatchObject({ name: "AbortError" });
      await body.dispose();
      expect(budget.usedBytes).toBe(0);
      expect(await readdir(root)).toEqual([]);
    } finally {
      await body.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("provider resource reference forms", () => {
  it.each([
    '{"tools":[{"type":"code_interpreter","container":"cntr_owned_a"}]}',
    '{"tools":[{"type":"code_interpreter","container":{"type":"auto","file_ids":["file_owned_a"]}}]}',
    '{"input":[{"type":"item_reference","id":"item_owned_a"}]}',
  ])("marks %s as account-scoped for streaming ingress", async (payload) => {
    const body = await collectReplayableJsonBody(chunks(payload));
    try {
      expect(body.metadata.accountScopedReferences).toBe(true);
    } finally {
      await body.dispose();
    }
  });
});
