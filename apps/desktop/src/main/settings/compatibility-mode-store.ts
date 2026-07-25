import { lstatSync, readFileSync } from "node:fs";

import {
  isProtocolCompatibilityMode,
  type ProtocolCompatibilityMode,
} from "@codex-switcher/codex-integration";
import { atomicWriteFile } from "@codex-switcher/platform-node";

const MAX_FILE_BYTES = 4 * 1024;

export interface CompatibilityModeStore {
  readMode(): ProtocolCompatibilityMode;
  writeMode(mode: ProtocolCompatibilityMode): Promise<void>;
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

export class FileCompatibilityModeStore implements CompatibilityModeStore {
  public constructor(
    private readonly filePath: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  public readMode(): ProtocolCompatibilityMode {
    try {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) {
        return "compatibility";
      }
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).some((key) => key !== "version" && key !== "mode") ||
        (parsed as { readonly version?: unknown }).version !== 1
      ) {
        return "compatibility";
      }
      const mode = (parsed as { readonly mode?: unknown }).mode;
      return isProtocolCompatibilityMode(mode) ? mode : "compatibility";
    } catch (error) {
      return isMissingFile(error) ? "standard" : "compatibility";
    }
  }

  public async writeMode(mode: ProtocolCompatibilityMode): Promise<void> {
    if (!isProtocolCompatibilityMode(mode)) {
      throw new TypeError(`Unknown protocol compatibility mode: ${String(mode)}`);
    }
    await atomicWriteFile(this.filePath, `${JSON.stringify({ version: 1, mode })}\n`, {
      platform: this.platform,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
  }
}
