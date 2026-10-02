import { lstatSync, readFileSync } from "node:fs";

import { atomicWriteFile } from "@codex-switcher/platform-node";

const MAX_FILE_BYTES = 4 * 1024;

export class FileQuotaPoolOverlayPreferenceStore {
  public constructor(
    private readonly filePath: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  public readEnabled(): boolean {
    try {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) return false;
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).some((key) => key !== "version" && key !== "enabled") ||
        (parsed as { readonly version?: unknown }).version !== 1
      ) {
        return false;
      }
      const enabled = (parsed as { readonly enabled?: unknown }).enabled;
      return typeof enabled === "boolean" ? enabled : false;
    } catch (error) {
      return (
        typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
      );
    }
  }

  public async writeEnabled(enabled: boolean): Promise<void> {
    if (typeof enabled !== "boolean") throw new TypeError("Overlay preference must be a boolean");
    await atomicWriteFile(this.filePath, `${JSON.stringify({ version: 1, enabled })}\n`, {
      platform: this.platform,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
  }
}
