import { Readable } from "node:stream";

import { describe, expect, it, vi } from "vitest";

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
    const onSpoolProgress = vi.fn();
    const onReadProgress = vi.fn();
    const writer = new ReplayableJsonBodyWriter({
      maxBytes: 16_384,
      memoryBytes: 32,
      onSpoolProgress,
    });
    await writer.write('{"model":"gpt-test","input":"');
    await writer.write("x".repeat(1_024));
    await writer.write('"}');
    const body = await writer.finish();
    try {
      expect(body.storage).toBe("file");
      expect(body.byteLength).toBeGreaterThan(1_024);
      const first = await body.readText(2_048, onReadProgress);
      const second = await body.readText(2_048);
      expect(onSpoolProgress).toHaveBeenCalled();
      expect(onReadProgress).toHaveBeenCalled();
      expect(second).toBe(first);
      expect(JSON.parse(first)).toMatchObject({ model: "gpt-test" });
    } finally {
      await body.dispose();
    }
    await expect(body.readText(2_048)).rejects.toThrow("disposed");
  });

  it("distinguishes invalid UTF-8 from filesystem read failures", async () => {
    const body = await collectReplayableJsonBody(
      Readable.from([
        Buffer.concat([Buffer.from('{"input":"'), Buffer.of(0xff), Buffer.from('"}')]),
      ]),
    );
    try {
      await expect(materializeReplayableJsonBody(body)).rejects.toThrow("invalid-json");
      const readError = Object.assign(new Error("file unavailable"), { code: "ENOENT" });
      await expect(
        materializeReplayableJsonBody({
          ...body,
          byteLength: 1,
          open: () => body.open(),
          readText: () => Promise.reject(readError),
          dispose: () => body.dispose(),
        }),
      ).rejects.toBe(readError);
    } finally {
      await body.dispose();
    }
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
