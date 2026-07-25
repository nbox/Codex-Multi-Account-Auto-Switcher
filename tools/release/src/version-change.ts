import { compareSemVer, parsePlainSemVer } from "./semver.js";

export interface VersionChangeInput {
  readonly currentVersion: unknown;
  readonly previousVersion?: unknown;
  readonly beforeAvailable: boolean;
}

export interface VersionChangeResult {
  readonly version: string;
  readonly tag: string;
  readonly shouldBuild: boolean;
  readonly shouldPublish: boolean;
  readonly reason: "changed" | "unchanged" | "before-unavailable";
}

export function planVersionChange(input: VersionChangeInput): VersionChangeResult {
  const version = parsePlainSemVer(input.currentVersion).value;
  const tag = `v${version}`;
  if (!input.beforeAvailable || input.previousVersion === undefined) {
    return { version, tag, shouldBuild: false, shouldPublish: false, reason: "before-unavailable" };
  }
  const previous = parsePlainSemVer(input.previousVersion);
  if (previous.value === version) {
    return { version, tag, shouldBuild: false, shouldPublish: false, reason: "unchanged" };
  }
  if (compareSemVer(parsePlainSemVer(version), previous) <= 0) {
    throw new Error("Release version must increase SemVer precedence");
  }
  return { version, tag, shouldBuild: true, shouldPublish: false, reason: "changed" };
}
