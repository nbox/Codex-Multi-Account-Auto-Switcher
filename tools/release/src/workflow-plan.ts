import { planAssets } from "./assets.js";
import { planVersionChange } from "./version-change.js";
import type { ReleaseMetadata } from "./types.js";

export type ReleaseWorkflowMode =
  "normal" | "plan" | "retry-unpublished" | "recover-release" | "sync-cask";

export interface ReleaseWorkflowPlan {
  readonly mode: ReleaseMetadata["mode"];
  readonly workflowMode: ReleaseWorkflowMode;
  readonly publicReleaseEnabled: boolean;
  readonly version: {
    readonly version: string;
    readonly tag: string;
    readonly shouldBuild: boolean;
    readonly shouldPublish: boolean;
    readonly reason:
      | "changed"
      | "unchanged"
      | "before-unavailable"
      | "retry-unpublished"
      | "recovery"
      | "sync-cask"
      | "manual-plan";
  };
  readonly assets: ReturnType<typeof planAssets>;
  readonly remoteActions: "enabled" | "disabled";
}

export function parseReleaseWorkflowMode(value: string): ReleaseWorkflowMode {
  if (
    value !== "normal" &&
    value !== "plan" &&
    value !== "retry-unpublished" &&
    value !== "recover-release" &&
    value !== "sync-cask"
  ) {
    throw new Error("Workflow mode is invalid");
  }
  return value;
}

export function planReleaseWorkflow(input: {
  readonly metadata: ReleaseMetadata;
  readonly mode: ReleaseWorkflowMode;
  readonly version: string;
  readonly previousVersion?: string;
}): ReleaseWorkflowPlan {
  const versionPlan =
    input.mode === "normal"
      ? planVersionChange({
          currentVersion: input.version,
          ...(input.previousVersion === undefined
            ? {}
            : { previousVersion: input.previousVersion }),
          beforeAvailable: input.previousVersion !== undefined,
        })
      : {
          version: input.version,
          tag: `v${input.version}`,
          shouldBuild: input.mode === "recover-release" || input.mode === "retry-unpublished",
          shouldPublish: false,
          reason:
            input.mode === "recover-release"
              ? ("recovery" as const)
              : input.mode === "sync-cask" || input.mode === "retry-unpublished"
                ? input.mode
                : ("manual-plan" as const),
        };
  const publicationEnabled =
    input.metadata.mode === "production" && input.metadata.distribution.publicReleaseEnabled;
  const shouldPublish =
    publicationEnabled &&
    (input.mode === "sync-cask" ||
      input.mode === "recover-release" ||
      input.mode === "retry-unpublished" ||
      (input.mode === "normal" && versionPlan.shouldBuild));
  return {
    mode: input.metadata.mode,
    workflowMode: input.mode,
    publicReleaseEnabled: input.metadata.distribution.publicReleaseEnabled,
    version: { ...versionPlan, shouldPublish },
    assets: planAssets(input.metadata, input.version),
    remoteActions: publicationEnabled ? "enabled" : "disabled",
  };
}
