import { atomicWriteFile, type AtomicWriteOptions } from "@codex-switcher/platform-node";
import path from "node:path";

import type { DiagnosticPreview } from "./diagnostic-bundle.js";

export type DiagnosticExportErrorCode = "INVALID_TARGET" | "WRITE_FAILED";

export class DiagnosticExportError extends Error {
  public constructor(
    public readonly code: DiagnosticExportErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DiagnosticExportError";
  }
}

export type DiagnosticExportOptions = Pick<
  AtomicWriteOptions,
  "platform" | "signal" | "retry" | "fileSystem"
>;

export interface DiagnosticExportResult {
  readonly target: string;
  readonly byteLength: number;
  readonly generatedAt: string;
}

function validateTarget(target: string, platform: string): void {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  if (
    target.includes("\0") ||
    !pathApi.isAbsolute(target) ||
    pathApi.extname(target).toLowerCase() !== ".json"
  ) {
    throw new DiagnosticExportError(
      "INVALID_TARGET",
      "Diagnostic export target must be an absolute JSON file path",
    );
  }
}

export async function exportDiagnosticPreview(
  target: string,
  preview: DiagnosticPreview,
  options: DiagnosticExportOptions = {},
): Promise<DiagnosticExportResult> {
  validateTarget(target, options.platform ?? process.platform);
  try {
    await atomicWriteFile(target, preview.json, {
      ...options,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
  } catch (error) {
    if (error instanceof DiagnosticExportError) throw error;
    throw new DiagnosticExportError("WRITE_FAILED", "Unable to write diagnostic export", {
      cause: error,
    });
  }
  return {
    target,
    byteLength: preview.byteLength,
    generatedAt: preview.bundle.generatedAt,
  };
}
