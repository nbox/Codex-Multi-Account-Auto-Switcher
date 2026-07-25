import { lstatSync, readFileSync } from "node:fs";

import { atomicWriteFile } from "@codex-switcher/platform-node";

const MAX_FILE_BYTES = 4 * 1024;

export interface NotificationPreferencesStore {
  readQuietMode(): boolean;
  writeQuietMode(enabled: boolean): Promise<void>;
}

export class FileNotificationPreferencesStore implements NotificationPreferencesStore {
  public constructor(
    private readonly filePath: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  public readQuietMode(): boolean {
    try {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) return false;
      const content = readFileSync(this.filePath);
      const parsed: unknown = JSON.parse(content.toString("utf8"));
      return (
        typeof parsed === "object" &&
        parsed !== null &&
        "quietMode" in parsed &&
        typeof parsed.quietMode === "boolean" &&
        parsed.quietMode
      );
    } catch {
      return false;
    }
  }

  public async writeQuietMode(enabled: boolean): Promise<void> {
    await atomicWriteFile(
      this.filePath,
      `${JSON.stringify({ version: 1, quietMode: enabled })}\n`,
      {
        platform: this.platform,
        directoryMode: 0o700,
        fileMode: 0o600,
      },
    );
  }
}
