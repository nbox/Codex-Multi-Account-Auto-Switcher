import { homedir } from "node:os";
import path from "node:path";

export type SupportedCodexPlatform = "darwin" | "win32";
export type CodexHomeSource = "environment" | "default";

export interface ResolveCodexHomeInput {
  readonly platform?: NodeJS.Platform;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory?: string;
}

export interface CodexHomePaths {
  readonly source: CodexHomeSource;
  readonly codexHome: string;
  readonly configPath: string;
  readonly authPath: string;
  readonly sessionsDirectory: string;
  readonly stateDirectory: string;
}

function pathApiFor(platform: NodeJS.Platform): typeof path.posix {
  if (platform === "darwin") return path.posix;
  if (platform === "win32") return path.win32;
  throw new Error(`Unsupported Codex platform: ${platform}`);
}

function validatedAbsoluteDirectory(
  value: string,
  pathApi: typeof path.posix,
  label: string,
): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    throw new TypeError(`${label} must be a non-empty safe path`);
  }
  if (!pathApi.isAbsolute(trimmed)) {
    throw new TypeError(`${label} must be an absolute path`);
  }
  const normalized = pathApi.normalize(trimmed);
  if (normalized === pathApi.parse(normalized).root) {
    throw new TypeError(`${label} cannot be a filesystem root`);
  }
  return normalized;
}

export function resolveCodexHome(input: ResolveCodexHomeInput = {}): CodexHomePaths {
  const platform = input.platform ?? process.platform;
  const pathApi = pathApiFor(platform);
  const environment = input.environment ?? process.env;
  const override = environment["CODEX_HOME"]?.trim();
  let source: CodexHomeSource;
  let selected: string;
  if (override !== undefined && override.length > 0) {
    source = "environment";
    selected = override;
  } else {
    source = "default";
    selected = pathApi.join(input.homeDirectory ?? homedir(), ".codex");
  }
  const codexHome = validatedAbsoluteDirectory(selected, pathApi, "CODEX_HOME");

  return {
    source,
    codexHome,
    configPath: pathApi.join(codexHome, "config.toml"),
    authPath: pathApi.join(codexHome, "auth.json"),
    sessionsDirectory: pathApi.join(codexHome, "sessions"),
    stateDirectory: codexHome,
  };
}
