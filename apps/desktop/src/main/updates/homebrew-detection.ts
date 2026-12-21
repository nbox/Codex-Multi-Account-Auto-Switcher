import { access } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const KNOWN_BREW_PATHS = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"] as const;

/** Detect Homebrew without invoking a shell or running a package command. */
export async function detectHomebrew(
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (platform !== "darwin") return false;
  for (const candidate of KNOWN_BREW_PATHS) {
    try {
      await access(candidate);
      return true;
    } catch {
      // Try the user's PATH below.
    }
  }
  try {
    const result = await execFileAsync("/usr/bin/which", ["brew"], {
      timeout: 2_000,
      maxBuffer: 8 * 1024,
      windowsHide: true,
    });
    return result.stdout.trim().length > 0;
  } catch {
    return false;
  }
}
