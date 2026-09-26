import { execFileSync } from "node:child_process";
import { statSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface MacCodexDesktopTarget {
  readonly applicationPath: string;
  readonly executablePath: string;
  readonly auxiliaryExecutablePath: string | null;
}

export type MacCodexDesktopDiscoveryResult =
  | { readonly status: "found"; readonly target: MacCodexDesktopTarget }
  | { readonly status: "ambiguous" }
  | { readonly status: "not-found" };

export interface DiscoverMacCodexDesktopInput {
  readonly applicationPaths?: readonly string[];
  readonly isFile?: (candidate: string) => boolean;
  readonly realpath?: (candidate: string) => string;
  readonly readPlistValue?: (plist: string, key: string) => string | null;
}

function defaultIsFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function defaultRealpath(candidate: string): string {
  try {
    return realpathSync(candidate);
  } catch {
    return candidate;
  }
}

function defaultReadPlistValue(plist: string, key: string): string | null {
  try {
    return execFileSync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist], {
      encoding: "utf8",
      timeout: 3_000,
      maxBuffer: 4_096,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function defaultApplicationPaths(): readonly string[] {
  return ["/Applications", path.join(os.homedir(), "Applications")].flatMap((root) => [
    path.join(root, "ChatGPT.app"),
    path.join(root, "Codex.app"),
  ]);
}

function within(candidate: string, directory: string): boolean {
  const relative = path.relative(directory, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/**
 * The desktop application has its own identity. In particular, the current
 * ChatGPT bundle places its CLI under Resources/codex-cli rather than next to
 * the application's Info.plist. Never infer the process to quit from a CLI on
 * PATH or from CODEX_SWITCHER_CODEX_BIN.
 */
export function discoverMacCodexDesktopApp(
  input: DiscoverMacCodexDesktopInput = {},
): MacCodexDesktopDiscoveryResult {
  const isFile = input.isFile ?? defaultIsFile;
  const realpath = input.realpath ?? defaultRealpath;
  const readPlistValue = input.readPlistValue ?? defaultReadPlistValue;
  const found = new Map<string, MacCodexDesktopTarget>();

  for (const requestedPath of input.applicationPaths ?? defaultApplicationPaths()) {
    const applicationPath = path.resolve(realpath(requestedPath));
    const bundleName = path.basename(applicationPath);
    if (bundleName !== "ChatGPT.app" && bundleName !== "Codex.app") continue;
    const contentsPath = path.join(applicationPath, "Contents");
    const plist = path.join(contentsPath, "Info.plist");
    if (
      !isFile(plist) ||
      !within(path.resolve(realpath(plist)), contentsPath) ||
      readPlistValue(plist, "CFBundleIdentifier") !== "com.openai.codex"
    ) {
      continue;
    }
    const executableName = readPlistValue(plist, "CFBundleExecutable");
    if (executableName !== bundleName.slice(0, -".app".length)) continue;
    const executablePath = path.join(contentsPath, "MacOS", executableName);
    const canonicalExecutablePath = path.resolve(realpath(executablePath));
    if (!isFile(executablePath) || !within(canonicalExecutablePath, contentsPath)) continue;

    const resourcesPath = path.join(contentsPath, "Resources");
    const nestedCli = path.join(
      resourcesPath,
      "codex-cli",
      "CodexCLI.app",
      "Contents",
      "MacOS",
      "codex",
    );
    const legacyCli = path.join(resourcesPath, "codex");
    const auxiliaryExecutablePath =
      isFile(nestedCli) && within(path.resolve(realpath(nestedCli)), contentsPath)
        ? path.resolve(realpath(nestedCli))
        : isFile(legacyCli) && within(path.resolve(realpath(legacyCli)), contentsPath)
          ? path.resolve(realpath(legacyCli))
          : null;
    found.set(applicationPath, {
      applicationPath,
      executablePath: canonicalExecutablePath,
      auxiliaryExecutablePath,
    });
  }

  if (found.size > 1) return { status: "ambiguous" };
  const target = found.values().next().value;
  return target === undefined ? { status: "not-found" } : { status: "found", target };
}
