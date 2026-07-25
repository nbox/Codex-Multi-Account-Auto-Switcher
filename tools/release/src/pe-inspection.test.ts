import { describe, expect, it } from "vitest";

import { inspectPe } from "./pe-inspection.js";

function peFixture(options: {
  readonly magic: 0x010b | 0x020b;
  readonly machine: number;
  readonly certificateSize?: number;
}): Buffer {
  const peOffset = 0x80;
  const optionalHeaderSize = options.magic === 0x010b ? 224 : 240;
  const directoryOffset = peOffset + 24 + (options.magic === 0x010b ? 96 : 112);
  const certificateOffset = 0x200;
  const certificateSize = options.certificateSize ?? 0;
  const buffer = Buffer.alloc(certificateOffset + certificateSize);
  buffer.writeUInt16LE(0x5a4d, 0);
  buffer.writeUInt32LE(peOffset, 0x3c);
  buffer.writeUInt32LE(0x0000_4550, peOffset);
  buffer.writeUInt16LE(options.machine, peOffset + 4);
  buffer.writeUInt16LE(optionalHeaderSize, peOffset + 20);
  buffer.writeUInt16LE(options.magic, peOffset + 24);
  buffer.writeUInt32LE(certificateSize === 0 ? 0 : certificateOffset, directoryOffset + 32);
  buffer.writeUInt32LE(certificateSize, directoryOffset + 36);
  return buffer;
}

describe("PE artifact inspection", () => {
  it("recognizes an unsigned AMD64 executable", () => {
    expect(inspectPe(peFixture({ magic: 0x020b, machine: 0x8664 }))).toEqual({
      machine: 0x8664,
      isAmd64: true,
      hasAuthenticode: false,
      certificateOffset: 0,
      certificateSize: 0,
    });
  });

  it("detects an Authenticode certificate table without parsing untrusted certificates", () => {
    expect(
      inspectPe(peFixture({ magic: 0x010b, machine: 0x014c, certificateSize: 32 })),
    ).toMatchObject({
      isAmd64: false,
      hasAuthenticode: true,
      certificateOffset: 0x200,
      certificateSize: 32,
    });
  });

  it("rejects malformed and truncated PE inputs", () => {
    expect(() => inspectPe(Buffer.from("not a PE file"))).toThrow("DOS executable header");
    const truncated = peFixture({ magic: 0x020b, machine: 0x8664 });
    truncated.writeUInt32LE(0xffff_ffff, 0x3c);
    expect(() => inspectPe(truncated)).toThrow("PE header is outside");
  });
});
