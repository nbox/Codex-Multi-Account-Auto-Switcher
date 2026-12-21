import { readFile } from "node:fs/promises";

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/u;

export interface ManualUpgradeSource {
  readonly enabled: boolean;
  readonly owner: string;
  readonly repository: string;
  readonly artifacts?: {
    readonly macosArm64Dmg: string;
    readonly macosX64Dmg: string;
    readonly windowsX64Installer: string;
  };
  readonly homebrew?: {
    readonly tapOwner: string;
    readonly tapRepository: string;
    readonly caskSlug: string;
  };
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

export async function readManualUpgradeSource(filePath: string): Promise<ManualUpgradeSource> {
  const input: unknown = JSON.parse(await readFile(filePath, "utf8"));
  const root = record(input, "release metadata");
  const github = record(root["github"], "release metadata github");
  const distribution = record(root["distribution"], "release metadata distribution");
  const owner = github["owner"];
  const repository = github["repository"];
  const mode = root["mode"];
  const publicReleaseEnabled = distribution["publicReleaseEnabled"];
  const artifacts = record(root["artifacts"] ?? {}, "release metadata artifacts");
  const homebrew = record(root["homebrew"] ?? {}, "release metadata homebrew");
  if (typeof owner !== "string" || !GITHUB_LOGIN.test(owner)) {
    throw new Error("Release metadata GitHub owner is invalid");
  }
  if (typeof repository !== "string" || !REPOSITORY.test(repository)) {
    throw new Error("Release metadata GitHub repository is invalid");
  }
  if (mode !== "fixture" && mode !== "production") {
    throw new Error("Release metadata mode is invalid");
  }
  if (typeof publicReleaseEnabled !== "boolean") {
    throw new Error("Release metadata publication flag is invalid");
  }
  return {
    enabled: mode === "production" && publicReleaseEnabled,
    owner,
    repository,
    ...(typeof artifacts["macosArm64Dmg"] === "string" &&
    typeof artifacts["macosX64Dmg"] === "string" &&
    typeof artifacts["windowsX64Installer"] === "string"
      ? {
          artifacts: {
            macosArm64Dmg: artifacts["macosArm64Dmg"],
            macosX64Dmg: artifacts["macosX64Dmg"],
            windowsX64Installer: artifacts["windowsX64Installer"],
          },
        }
      : {}),
    ...(typeof homebrew["tapOwner"] === "string" &&
    typeof homebrew["tapRepository"] === "string" &&
    typeof homebrew["caskSlug"] === "string"
      ? {
          homebrew: {
            tapOwner: homebrew["tapOwner"],
            tapRepository: homebrew["tapRepository"],
            caskSlug: homebrew["caskSlug"],
          },
        }
      : {}),
  };
}
