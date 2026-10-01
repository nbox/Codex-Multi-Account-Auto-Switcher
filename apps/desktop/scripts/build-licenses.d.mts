import type { Metafile } from "esbuild";

export function analyzeRecoveryBundle(
  workspaceRoot: string,
  outputDirectory: string,
): Promise<Metafile>;
export function sourceNotice(
  metadata: unknown,
  version: string,
): { readonly source: string | null; readonly text: string };
export function generateLicenseResources(options: {
  readonly workspaceRoot: string;
  readonly outputDirectory: string;
  readonly recoveryMetafile?: Metafile;
}): Promise<{ readonly componentCount: number; readonly outputDirectory: string }>;
