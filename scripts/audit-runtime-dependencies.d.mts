import type { SpawnSyncReturns } from "node:child_process";

export interface RuntimeAdvisory {
  readonly id: string;
  readonly moduleName: string;
  readonly severity: "low" | "moderate" | "high" | "critical";
  readonly title: string;
  readonly url: string;
  readonly versions: readonly string[];
}

export interface ElectronRuntime {
  readonly declaredVersion: string;
  readonly installedVersion: string;
  readonly manifest: string;
}

export interface RuntimeDependencyAudit {
  readonly electron: ElectronRuntime;
  readonly productionGraph: string;
  readonly runtime: readonly (RuntimeAdvisory & { readonly source: string })[];
  readonly buildOnly: readonly RuntimeAdvisory[];
  readonly passed: boolean;
  readonly limitations: readonly string[];
}

export interface RuntimeAuditOptions {
  readonly workspaceRoot: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly nodeExecutable?: string;
  readonly nodeVersion?: string;
  readonly platform?: NodeJS.Platform;
  readonly spawn?: (
    command: string,
    args: readonly string[],
    options: {
      readonly cwd: string;
      readonly encoding: string;
      readonly env: NodeJS.ProcessEnv;
      readonly maxBuffer: number;
      readonly timeout: number;
    },
  ) => SpawnSyncReturns<string>;
}

export function parseAuditResult(
  result: SpawnSyncReturns<string>,
  label: string,
): readonly RuntimeAdvisory[];
export function inspectElectronRuntime(workspaceRoot: string): ElectronRuntime;
export function classifyRuntimeAdvisories(
  production: readonly RuntimeAdvisory[],
  full: readonly RuntimeAdvisory[],
  electron: ElectronRuntime,
): {
  readonly runtime: RuntimeDependencyAudit["runtime"];
  readonly buildOnly: readonly RuntimeAdvisory[];
};
export function auditRuntimeDependencies(options: RuntimeAuditOptions): RuntimeDependencyAudit;
