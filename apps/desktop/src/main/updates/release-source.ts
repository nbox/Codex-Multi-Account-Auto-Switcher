import { readFile } from "node:fs/promises";

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/u;

export interface ManualUpgradeSource {
  readonly enabled: boolean;
  readonly owner: string;
  readonly repository: string;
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
  };
}
