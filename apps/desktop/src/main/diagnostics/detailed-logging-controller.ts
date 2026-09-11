import { lstatSync, readFileSync } from "node:fs";

import { atomicWriteFile } from "@codex-switcher/platform-node";

const MAX_FILE_BYTES = 4 * 1024;
export const DETAILED_LOGGING_DURATION_MS = 24 * 60 * 60 * 1_000;

export interface DetailedLoggingStatus {
  readonly enabled: boolean;
  readonly expiresAt: string | null;
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

/**
 * Owns the opt-in diagnostic logging window in the main process. The setting is
 * intentionally time-bounded so a forgotten debugging session cannot keep
 * producing high-volume traces indefinitely.
 */
export class DetailedLoggingController {
  public constructor(
    private readonly filePath: string,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public status(): DetailedLoggingStatus {
    try {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) {
        return { enabled: false, expiresAt: null };
      }
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).some((key) => key !== "version" && key !== "expiresAt") ||
        (parsed as { readonly version?: unknown }).version !== 1
      ) {
        return { enabled: false, expiresAt: null };
      }
      const expiresAt = (parsed as { readonly expiresAt?: unknown }).expiresAt;
      if (typeof expiresAt !== "string") return { enabled: false, expiresAt: null };
      const expiration = Date.parse(expiresAt);
      if (!Number.isFinite(expiration) || expiration <= this.now().getTime()) {
        return { enabled: false, expiresAt: null };
      }
      return { enabled: true, expiresAt: new Date(expiration).toISOString() };
    } catch (error) {
      if (!isMissingFile(error)) {
        // Corrupt or inaccessible diagnostic preferences fail closed.
      }
      return { enabled: false, expiresAt: null };
    }
  }

  public isEnabled(): boolean {
    return this.status().enabled;
  }

  public async setEnabled(enabled: boolean): Promise<DetailedLoggingStatus> {
    const expiresAt = enabled
      ? new Date(this.now().getTime() + DETAILED_LOGGING_DURATION_MS).toISOString()
      : null;
    await atomicWriteFile(this.filePath, `${JSON.stringify({ version: 1, expiresAt })}\n`, {
      platform: this.platform,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
    return expiresAt === null ? { enabled: false, expiresAt: null } : { enabled: true, expiresAt };
  }
}
