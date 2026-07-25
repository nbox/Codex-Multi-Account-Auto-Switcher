import { readFile } from "node:fs/promises";

const DOS_SIGNATURE = 0x5a4d;
const PE_SIGNATURE = 0x0000_4550;
const PE32_MAGIC = 0x010b;
const PE32_PLUS_MAGIC = 0x020b;
const CERTIFICATE_DIRECTORY_INDEX = 4;
const AMD64_MACHINE = 0x8664;

export interface PeInspection {
  readonly machine: number;
  readonly isAmd64: boolean;
  readonly hasAuthenticode: boolean;
  readonly certificateOffset: number;
  readonly certificateSize: number;
}

function boundedOffset(buffer: Buffer, offset: number, size: number, label: string): number {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > buffer.length) {
    throw new Error(`${label} is outside the PE file`);
  }
  return offset;
}

export function inspectPe(buffer: Buffer): PeInspection {
  if (buffer.length < 64 || buffer.readUInt16LE(0) !== DOS_SIGNATURE) {
    throw new Error("File does not have a DOS executable header");
  }
  const peOffset = boundedOffset(buffer, buffer.readUInt32LE(0x3c), 24, "PE header");
  if (buffer.readUInt32LE(peOffset) !== PE_SIGNATURE) {
    throw new Error("File does not have a PE signature");
  }
  const machine = buffer.readUInt16LE(peOffset + 4);
  const optionalHeaderSize = buffer.readUInt16LE(peOffset + 20);
  const optionalHeaderOffset = boundedOffset(
    buffer,
    peOffset + 24,
    optionalHeaderSize,
    "PE optional header",
  );
  const magic = buffer.readUInt16LE(optionalHeaderOffset);
  const directoryOffset =
    magic === PE32_MAGIC
      ? optionalHeaderOffset + 96
      : magic === PE32_PLUS_MAGIC
        ? optionalHeaderOffset + 112
        : -1;
  if (directoryOffset < 0) throw new Error("PE optional-header format is unsupported");
  const certificateEntryOffset = boundedOffset(
    buffer,
    directoryOffset + CERTIFICATE_DIRECTORY_INDEX * 8,
    8,
    "PE certificate directory",
  );
  const certificateOffset = buffer.readUInt32LE(certificateEntryOffset);
  const certificateSize = buffer.readUInt32LE(certificateEntryOffset + 4);
  if ((certificateOffset === 0) !== (certificateSize === 0)) {
    throw new Error("PE certificate directory is incomplete");
  }
  if (certificateSize > 0) {
    boundedOffset(buffer, certificateOffset, certificateSize, "Authenticode certificate table");
  }
  return {
    machine,
    isAmd64: machine === AMD64_MACHINE,
    hasAuthenticode: certificateSize > 0,
    certificateOffset,
    certificateSize,
  };
}

export async function inspectPeFile(filePath: string): Promise<PeInspection> {
  return inspectPe(await readFile(filePath));
}

export async function assertUnsignedPeFile(filePath: string): Promise<PeInspection> {
  const inspection = await inspectPeFile(filePath);
  if (inspection.hasAuthenticode) {
    throw new Error("PE artifact contains an Authenticode certificate table");
  }
  return inspection;
}
