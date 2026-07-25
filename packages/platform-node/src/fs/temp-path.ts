import { randomBytes } from "node:crypto";

export interface TempPathRuntime {
  readonly processId: number;
  now(): number;
  randomBytes(size: number): Uint8Array;
}

const systemRuntime: TempPathRuntime = {
  processId: process.pid,
  now: Date.now,
  randomBytes,
};

export function tempFileNonce(runtime: TempPathRuntime = systemRuntime): string {
  const suffix = Buffer.from(runtime.randomBytes(4));
  if (suffix.length !== 4) {
    suffix.fill(0);
    throw new TypeError("Random source must return exactly 4 bytes");
  }
  try {
    return `${runtime.processId}.${runtime.now()}.${suffix.toString("hex")}`;
  } finally {
    suffix.fill(0);
  }
}

export function tempPathFor(targetPath: string, runtime: TempPathRuntime = systemRuntime): string {
  return `${targetPath}.${tempFileNonce(runtime)}.tmp`;
}
