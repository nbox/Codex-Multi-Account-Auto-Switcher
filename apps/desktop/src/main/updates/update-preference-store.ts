import { lstatSync, readFileSync } from "node:fs";

import { atomicWriteFile } from "@codex-switcher/platform-node";

const MAX_FILE_BYTES = 4 * 1024;

export interface UpdatePreferences {
  readonly skippedVersion: string | null;
  readonly updatesDisabled: boolean;
}

export interface UpdatePreferenceStore {
  read(): UpdatePreferences;
  write(preferences: UpdatePreferences): Promise<void>;
}

function missingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

export class FileUpdatePreferenceStore implements UpdatePreferenceStore {
  public constructor(
    private readonly filePath: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  public read(): UpdatePreferences {
    try {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) {
        return { skippedVersion: null, updatesDisabled: false };
      }
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).some(
          (key) => !["version", "skippedVersion", "updatesDisabled"].includes(key),
        ) ||
        (parsed as { readonly version?: unknown }).version !== 1
      ) {
        return { skippedVersion: null, updatesDisabled: false };
      }
      const skippedVersion = (parsed as { readonly skippedVersion?: unknown }).skippedVersion;
      const updatesDisabled = (parsed as { readonly updatesDisabled?: unknown }).updatesDisabled;
      return {
        skippedVersion:
          skippedVersion === null || typeof skippedVersion === "string" ? skippedVersion : null,
        updatesDisabled: typeof updatesDisabled === "boolean" ? updatesDisabled : false,
      };
    } catch (error) {
      return missingFile(error)
        ? { skippedVersion: null, updatesDisabled: false }
        : { skippedVersion: null, updatesDisabled: false };
    }
  }

  public async write(preferences: UpdatePreferences): Promise<void> {
    if (
      (preferences.skippedVersion !== null && typeof preferences.skippedVersion !== "string") ||
      typeof preferences.updatesDisabled !== "boolean"
    ) {
      throw new TypeError("Update preferences are invalid");
    }
    await atomicWriteFile(this.filePath, JSON.stringify({ version: 1, ...preferences }) + "\n", {
      platform: this.platform,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
  }
}
