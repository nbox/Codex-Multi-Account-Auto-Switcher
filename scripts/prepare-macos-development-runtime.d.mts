export interface DevelopmentCacheDirectoryInput {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory: string;
}

export interface PrepareDevelopmentRuntimeInput {
  readonly cacheDirectory: string;
  readonly workspaceRoot: string;
}

export interface PreparedDevelopmentRuntime {
  readonly applicationDirectory: string;
  readonly runtimeDirectory: string;
}

export function resolveMacosDevelopmentCacheDirectory(
  input: DevelopmentCacheDirectoryInput,
): string;

export function prepareMacosDevelopmentRuntime(
  input: PrepareDevelopmentRuntimeInput,
): PreparedDevelopmentRuntime;
