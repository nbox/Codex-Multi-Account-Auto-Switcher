import { existsSync } from "node:fs";

export const MACOS_KEYCHAIN_ACCESS_PATHS = [
  "/System/Library/CoreServices/Applications/Keychain Access.app",
  "/System/Applications/Utilities/Keychain Access.app",
  "/Applications/Utilities/Keychain Access.app",
] as const;

type OpenPath = (path: string) => Promise<string>;
type PathExists = (path: string) => boolean;

export async function openMacosKeychainAccess(
  openPath: OpenPath,
  pathExists: PathExists = existsSync,
): Promise<void> {
  const applicationPath = MACOS_KEYCHAIN_ACCESS_PATHS.find(pathExists);
  if (applicationPath === undefined) {
    throw new Error("Keychain Access is not installed in a supported system location");
  }
  const openError = await openPath(applicationPath);
  if (openError.length > 0) {
    throw new Error("Keychain Access could not be opened", { cause: new Error(openError) });
  }
}
