import { readdirSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { SupportedCodexPlatform } from "../config/codex-home.js";

export type CodexCliCandidateSource = "override" | "desktop-bundle" | "npm-prefix" | "path";
export type CodexCliLaunchMode = "direct" | "node" | "command-shell";

export interface CodexCliCandidate {
  readonly path: string;
  readonly source: CodexCliCandidateSource;
  readonly launchMode: CodexCliLaunchMode;
}

export type CodexCliDiscoveryResult =
  | { readonly status: "found"; readonly candidate: CodexCliCandidate }
  | { readonly status: "ambiguous"; readonly candidates: readonly CodexCliCandidate[] }
  | { readonly status: "invalid-override"; readonly path: string }
  | { readonly status: "not-found"; readonly searchedPaths: readonly string[] };

export interface DiscoverCodexCliInput {
  readonly platform?: NodeJS.Platform;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory?: string;
  readonly packagedCandidates?: readonly string[];
  readonly excludedPaths?: readonly string[];
  readonly excludedDirectories?: readonly string[];
  readonly isFile?: (candidate: string) => boolean;
  readonly realpath?: (candidate: string) => string;
  readonly listDirectories?: (directory: string) => readonly string[];
}

function supportedPlatform(platform: NodeJS.Platform): SupportedCodexPlatform {
  if (platform === "darwin" || platform === "win32") return platform;
  throw new Error(`Unsupported Codex platform: ${platform}`);
}

function pathApiFor(platform: SupportedCodexPlatform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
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

function defaultListDirectories(directory: string): readonly string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function identity(value: string, platform: SupportedCodexPlatform): string {
  return platform === "win32" ? value.toLowerCase() : value;
}

function launchMode(candidate: string): CodexCliLaunchMode {
  const extension = path.extname(candidate).toLowerCase();
  if (extension === ".js" || extension === ".mjs" || extension === ".cjs") return "node";
  if (extension === ".cmd" || extension === ".bat") return "command-shell";
  return "direct";
}

function normalizeCandidate(
  candidate: string,
  platform: SupportedCodexPlatform,
  realpath: (candidate: string) => string,
): string {
  const pathApi = pathApiFor(platform);
  const normalized = pathApi.normalize(candidate);
  return pathApi.normalize(realpath(normalized));
}

function isWithinDirectory(
  candidate: string,
  directory: string,
  platform: SupportedCodexPlatform,
): boolean {
  const pathApi = pathApiFor(platform);
  const relative = pathApi.relative(directory, candidate);
  return relative === "" || (!relative.startsWith("..") && !pathApi.isAbsolute(relative));
}

export function splitCodexPathEntries(
  pathValue: string | undefined,
  platform: SupportedCodexPlatform,
): readonly string[] {
  if (pathValue === undefined || pathValue.trim().length === 0) return [];
  const delimiter = platform === "win32" ? ";" : ":";
  return pathValue
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function defaultPackagedCandidates(
  platform: SupportedCodexPlatform,
  environment: Readonly<Record<string, string | undefined>>,
  homeDirectory: string | undefined,
  listDirectories: (directory: string) => readonly string[],
  isFile: (candidate: string) => boolean,
): readonly string[] {
  const pathApi = pathApiFor(platform);
  if (platform === "darwin") {
    const bundledCli = (root: string, bundle: string): string => {
      const resources = pathApi.join(root, bundle, "Contents", "Resources");
      const current = pathApi.join(resources, "codex-cli", "bin", "codex");
      const currentExecutable = pathApi.join(
        resources,
        "codex-cli",
        "CodexCLI.app",
        "Contents",
        "MacOS",
        "codex",
      );
      return isFile(current) && isFile(currentExecutable)
        ? current
        : pathApi.join(resources, "codex");
    };
    const systemApplications = ["ChatGPT.app", "Codex.app"].map((bundle) =>
      bundledCli("/Applications", bundle),
    );
    const userApplications =
      homeDirectory === undefined
        ? []
        : ["ChatGPT.app", "Codex.app"].map((bundle) =>
            bundledCli(pathApi.join(homeDirectory, "Applications"), bundle),
          );
    return [...systemApplications, ...userApplications];
  }

  const roots = [
    environment["LOCALAPPDATA"],
    environment["ProgramFiles"],
    environment["ProgramW6432"],
    environment["ProgramFiles(x86)"],
  ]
    .map((value) => value?.trim())
    .filter((value): value is string => value !== undefined && value.length > 0);
  const uniqueRoots = [...new Map(roots.map((root) => [identity(root, platform), root])).values()];
  const standardCandidates = uniqueRoots.flatMap((root) =>
    ["ChatGPT", "Codex"].flatMap((application) => {
      const applicationRoots = [
        pathApi.join(root, "Programs", application),
        pathApi.join(root, application),
      ];
      return applicationRoots.flatMap((applicationRoot) => [
        pathApi.join(applicationRoot, "resources", "codex.exe"),
        ...versionedResourceCandidates(applicationRoot, platform, listDirectories),
      ]);
    }),
  );
  const storeCandidates = uniqueRoots.flatMap((root) =>
    windowsStoreResourceCandidates(pathApi.join(root, "WindowsApps"), listDirectories),
  );
  return [...standardCandidates, ...storeCandidates];
}

/**
 * Electron/Squirrel and MSIX installers keep the current application under a
 * versioned directory. The directory scan is deliberately shallow and bounded:
 * discovery must not turn into a filesystem walk on startup.
 */
function versionedResourceCandidates(
  applicationRoot: string,
  platform: SupportedCodexPlatform,
  listDirectories: (directory: string) => readonly string[],
): readonly string[] {
  if (platform !== "win32") return [];
  return listDirectories(applicationRoot)
    .filter((entry) => /^(?:app-|\d+\.\d+)/iu.test(entry))
    .sort(compareVersionedDirectoryNames)
    .slice(0, 1)
    .map((entry) => path.win32.join(applicationRoot, entry, "resources", "codex.exe"));
}

function compareVersionedDirectoryNames(left: string, right: string): number {
  const version = (value: string): readonly number[] => {
    const match = /(?:app-)?(\d+(?:\.\d+)+)/iu.exec(value);
    return match?.[1]?.split(".").map((part) => Number.parseInt(part, 10)) ?? [];
  };
  const leftParts = version(left);
  const rightParts = version(right);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (rightParts[index] ?? 0) - (leftParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return right.localeCompare(left);
}

function windowsStoreResourceCandidates(
  windowsAppsRoot: string,
  listDirectories: (directory: string) => readonly string[],
): readonly string[] {
  return listDirectories(windowsAppsRoot)
    .filter((entry) => /(?:chatgpt|codex|openai)/iu.test(entry))
    .slice(0, 64)
    .flatMap((entry) => {
      const packageRoot = path.win32.join(windowsAppsRoot, entry);
      return [
        path.win32.join(packageRoot, "resources", "codex.exe"),
        path.win32.join(packageRoot, "app", "resources", "codex.exe"),
      ];
    });
}

function npmPrefixCandidates(
  platform: SupportedCodexPlatform,
  environment: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const pathApi = pathApiFor(platform);
  const prefix = (environment["npm_config_prefix"] ?? environment["PREFIX"] ?? "").trim();
  if (prefix.length === 0 || !pathApi.isAbsolute(prefix)) return [];
  const packagePath = ["@openai", "codex", "bin", "codex.js"];
  return [
    pathApi.join(prefix, "node_modules", ...packagePath),
    pathApi.join(prefix, "lib", "node_modules", ...packagePath),
  ];
}

function pathCandidates(
  platform: SupportedCodexPlatform,
  environment: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const pathApi = pathApiFor(platform);
  const entries = splitCodexPathEntries(
    environment["PATH"] ?? environment["Path"],
    platform,
  ).filter((entry) => pathApi.isAbsolute(entry));
  if (platform === "win32") {
    return entries.flatMap((entry) => [
      pathApi.join(entry, "codex.exe"),
      pathApi.join(entry, "codex"),
      pathApi.join(entry, "node_modules", "@openai", "codex", "bin", "codex.js"),
    ]);
  }
  return entries.map((entry) => pathApi.join(entry, "codex"));
}

function resolveTier(
  paths: readonly string[],
  source: CodexCliCandidateSource,
  context: {
    readonly platform: SupportedCodexPlatform;
    readonly isFile: (candidate: string) => boolean;
    readonly realpath: (candidate: string) => string;
    readonly excludedPaths: ReadonlySet<string>;
    readonly excludedDirectories: readonly string[];
    readonly searchedPaths: string[];
  },
): readonly CodexCliCandidate[] {
  const pathApi = pathApiFor(context.platform);
  const found = new Map<string, CodexCliCandidate>();
  for (const candidate of paths) {
    if (!pathApi.isAbsolute(candidate)) continue;
    const normalized = pathApi.normalize(candidate);
    context.searchedPaths.push(normalized);
    if (!context.isFile(normalized)) continue;
    const canonical = normalizeCandidate(normalized, context.platform, context.realpath);
    if (launchMode(canonical) === "command-shell") continue;
    const canonicalIdentity = identity(canonical, context.platform);
    if (context.excludedPaths.has(canonicalIdentity)) continue;
    if (
      context.excludedDirectories.some((directory) =>
        isWithinDirectory(canonical, directory, context.platform),
      )
    ) {
      continue;
    }
    found.set(canonicalIdentity, { path: canonical, source, launchMode: launchMode(canonical) });
  }
  return [...found.values()];
}

export function discoverCodexCli(input: DiscoverCodexCliInput = {}): CodexCliDiscoveryResult {
  const platform = supportedPlatform(input.platform ?? process.platform);
  const environment = input.environment ?? process.env;
  const pathApi = pathApiFor(platform);
  const isFile = input.isFile ?? defaultIsFile;
  const realpath = input.realpath ?? defaultRealpath;
  const listDirectories = input.listDirectories ?? defaultListDirectories;
  const searchedPaths: string[] = [];
  const excludedPaths = new Set(
    (input.excludedPaths ?? []).map((candidate) =>
      identity(normalizeCandidate(candidate, platform, realpath), platform),
    ),
  );
  const excludedDirectories = (input.excludedDirectories ?? []).map((directory) =>
    normalizeCandidate(directory, platform, realpath),
  );
  const context = {
    platform,
    isFile,
    realpath,
    excludedPaths,
    excludedDirectories,
    searchedPaths,
  } as const;

  const override = environment["CODEX_SWITCHER_CODEX_BIN"]?.trim();
  if (override !== undefined && override.length > 0) {
    if (!pathApi.isAbsolute(override)) return { status: "invalid-override", path: override };
    const matches = resolveTier([override], "override", context);
    return matches.length === 1
      ? { status: "found", candidate: matches[0]! }
      : { status: "invalid-override", path: override };
  }

  const tiers: ReadonlyArray<readonly [CodexCliCandidateSource, readonly string[]]> = [
    [
      "desktop-bundle",
      input.packagedCandidates ??
        defaultPackagedCandidates(
          platform,
          environment,
          input.homeDirectory ?? os.homedir(),
          listDirectories,
          isFile,
        ),
    ],
    ["npm-prefix", npmPrefixCandidates(platform, environment)],
    ["path", pathCandidates(platform, environment)],
  ];
  for (const [source, paths] of tiers) {
    const matches = resolveTier(paths, source, context);
    if (matches.length === 1) return { status: "found", candidate: matches[0]! };
    if (matches.length > 1) return { status: "ambiguous", candidates: matches };
  }
  return { status: "not-found", searchedPaths };
}
