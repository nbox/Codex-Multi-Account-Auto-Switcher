export interface WorkspaceToolchainInput {
  readonly nodeExecutable?: string;
  readonly nodeVersion?: string;
  readonly platform?: NodeJS.Platform;
  readonly workspaceRoot: string;
}

export interface WorkspaceToolchain {
  readonly corepackExecutable: string;
  readonly nodeEngine: string;
  readonly nodeVersion: string;
  readonly pnpmVersion: string;
}

export interface ToolchainEnvironmentInput {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly nodeExecutable: string;
  readonly platform: NodeJS.Platform;
}

export interface RunPinnedPnpmOptions {
  readonly cwd: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly nodeExecutable?: string;
  readonly nodeVersion?: string;
  readonly platform?: NodeJS.Platform;
}

export interface CreatePnpmShimInput {
  readonly corepackExecutable: string;
  readonly directory: string;
  readonly platform: NodeJS.Platform;
}

export function nodeVersionSatisfiesEngine(version: string, engine: string): boolean;
export function resolveCorepackExecutable(
  nodeExecutable: string,
  platform: NodeJS.Platform,
): string;
export function resolvePinnedPnpmCommand(
  nodeExecutable: string,
  platform: NodeJS.Platform,
  arguments_: readonly string[],
): readonly [string, string[]];
export function createToolchainEnvironment(input: ToolchainEnvironmentInput): NodeJS.ProcessEnv;
export function createPnpmShim(input: CreatePnpmShimInput): string;
export function inspectWorkspaceToolchain(input: WorkspaceToolchainInput): WorkspaceToolchain;
export function runPinnedPnpm(
  arguments_: readonly string[],
  options: RunPinnedPnpmOptions,
): WorkspaceToolchain;
export function createWorkspaceInstallArguments(): readonly string[];
export function installWorkspace(options: RunPinnedPnpmOptions): WorkspaceToolchain;
