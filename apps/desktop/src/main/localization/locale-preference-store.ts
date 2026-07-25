import { lstatSync, readFileSync } from "node:fs";

import { isLocalePreference, type LocalePreference } from "@codex-switcher/localization";
import { atomicWriteFile } from "@codex-switcher/platform-node";

const MAX_FILE_BYTES = 4 * 1024;

export interface LocalePreferenceStore {
  read(): LocalePreference;
  write(preference: LocalePreference): Promise<void>;
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

export class FileLocalePreferenceStore implements LocalePreferenceStore {
  public constructor(
    private readonly filePath: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  public read(): LocalePreference {
    try {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) return "system";
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).some((key) => key !== "version" && key !== "preference") ||
        (parsed as { readonly version?: unknown }).version !== 1
      ) {
        return "system";
      }
      const preference = (parsed as { readonly preference?: unknown }).preference;
      return isLocalePreference(preference) ? preference : "system";
    } catch (error) {
      return isMissingFile(error) ? "system" : "system";
    }
  }

  public async write(preference: LocalePreference): Promise<void> {
    if (!isLocalePreference(preference)) {
      throw new TypeError(`Unknown locale preference: ${String(preference)}`);
    }
    await atomicWriteFile(this.filePath, `${JSON.stringify({ version: 1, preference })}\n`, {
      platform: this.platform,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
  }
}
