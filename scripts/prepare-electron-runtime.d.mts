import type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";

export interface ElectronInstallation {
  readonly version: string;
  readonly installerPath: string;
  readonly executablePath: string;
  readonly ready: boolean;
}
export interface InspectElectronInstallationInput {
  readonly workspaceRoot: string;
  readonly platform?: NodeJS.Platform;
}
export interface PrepareElectronRuntimeInput extends InspectElectronInstallationInput {
  readonly environment?: NodeJS.ProcessEnv;
  readonly nodeExecutable?: string;
  readonly architecture?: string;
  readonly spawn?: (
    command: string,
    args: readonly string[],
    options: SpawnSyncOptions,
  ) => SpawnSyncReturns<Buffer>;
}
export function inspectElectronInstallation(
  input: InspectElectronInstallationInput,
): ElectronInstallation;
export function prepareElectronRuntime(input: PrepareElectronRuntimeInput): ElectronInstallation;
