import path from "node:path";

export const APPLICATION_DATA_DIRECTORY_NAME = "Codex Multi-Account Auto-Switcher";

export type SupportedDesktopPlatform = "darwin" | "win32";

export interface ApplicationDataDirectoryInput {
  readonly platform: string;
  readonly homeDirectory: string;
  readonly roamingAppDataDirectory?: string;
}

export class ApplicationDataPathError extends Error {
  public constructor(
    public readonly code: "UNSUPPORTED_PLATFORM" | "INVALID_BASE_DIRECTORY",
    message: string,
  ) {
    super(message);
    this.name = "ApplicationDataPathError";
  }
}

function requireAbsolutePath(value: string, label: string, pathApi: typeof path.posix): string {
  if (value.trim().length === 0 || value.includes("\0") || !pathApi.isAbsolute(value)) {
    throw new ApplicationDataPathError(
      "INVALID_BASE_DIRECTORY",
      `${label} must be a non-empty absolute path`,
    );
  }
  return pathApi.normalize(value);
}

export function resolveApplicationDataDirectory(input: ApplicationDataDirectoryInput): string {
  if (input.platform === "darwin") {
    const homeDirectory = requireAbsolutePath(input.homeDirectory, "homeDirectory", path.posix);
    return path.posix.join(
      homeDirectory,
      "Library",
      "Application Support",
      APPLICATION_DATA_DIRECTORY_NAME,
    );
  }

  if (input.platform === "win32") {
    const baseDirectory =
      input.roamingAppDataDirectory === undefined ||
      input.roamingAppDataDirectory.trim().length === 0
        ? path.win32.join(
            requireAbsolutePath(input.homeDirectory, "homeDirectory", path.win32),
            "AppData",
            "Roaming",
          )
        : requireAbsolutePath(input.roamingAppDataDirectory, "roamingAppDataDirectory", path.win32);
    return path.win32.join(baseDirectory, APPLICATION_DATA_DIRECTORY_NAME);
  }

  throw new ApplicationDataPathError(
    "UNSUPPORTED_PLATFORM",
    `Unsupported desktop platform: ${input.platform}`,
  );
}
