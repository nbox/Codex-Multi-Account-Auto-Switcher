#!/usr/bin/env node

import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  assertUnsignedPeFile,
  parseCaskVersion,
  planCaskUpdate,
  planPublicationState,
  parseReleaseWorkflowMode,
  planReleaseWorkflow,
  prepareReleaseBundle,
  readReleaseMetadata,
  releaseRecordsFromGitHub,
  stageReleaseAssets,
  validateReleaseVersion,
} from "./index.js";

function option(args: readonly string[], name: string, fallback: string): string {
  const index = args.indexOf(name);
  const value = index < 0 ? fallback : args[index + 1];
  if (value === undefined || value.length === 0) throw new Error(`${name} requires a value`);
  return value;
}

async function manifestVersion(root: string, manifestPath: string): Promise<string> {
  const input: unknown = JSON.parse(await readFile(path.join(root, manifestPath), "utf8"));
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Version manifest must be an object");
  }
  return validateReleaseVersion((input as Record<string, unknown>)["version"]);
}

async function main(args: readonly string[]): Promise<void> {
  const command = args[0] ?? "plan";
  const root = path.resolve(import.meta.dirname, "../../..");
  const metadataPath = path.resolve(root, option(args, "--metadata", "release-metadata.json"));
  const metadata = await readReleaseMetadata(metadataPath);
  if (command === "validate-metadata") {
    process.stdout.write(`${JSON.stringify(metadata, null, 2)}\n`);
    return;
  }
  const defaultVersion = await manifestVersion(root, metadata.version.manifestPath);
  const version = validateReleaseVersion(option(args, "--version", defaultVersion));
  if (command === "stage-assets") {
    const inputDirectory = path.resolve(root, option(args, "--input", "release"));
    const outputDirectory = path.resolve(
      root,
      option(args, "--output", `release/staged/${version}`),
    );
    const windowsApplicationPath = path.resolve(
      root,
      option(args, "--windows-app", `release/win-unpacked/${metadata.product.executableName}.exe`),
    );
    const staged = await stageReleaseAssets({
      metadata,
      version,
      inputDirectory,
      outputDirectory,
      windowsApplicationPath,
    });
    process.stdout.write(`${JSON.stringify(staged, null, 2)}\n`);
    return;
  }
  if (command === "prepare-release") {
    const stagedDirectory = path.resolve(
      root,
      option(args, "--staged", `release/staged/${version}`),
    );
    const outputDirectory = path.resolve(
      root,
      option(args, "--output", `release/prepared/${version}`),
    );
    const prepared = await prepareReleaseBundle({
      metadata,
      version,
      stagedDirectory,
      outputDirectory,
      templatePath: path.resolve(root, metadata.releaseNotes.templatePath),
      includeCask: args.includes("--include-cask"),
    });
    process.stdout.write(`${JSON.stringify(prepared, null, 2)}\n`);
    return;
  }
  if (command === "inspect-pe") {
    const inspected = await assertUnsignedPeFile(path.resolve(root, option(args, "--file", "")));
    if (args.includes("--require-amd64") && !inspected.isAmd64) {
      throw new Error("PE file is unsigned but is not AMD64");
    }
    process.stdout.write(`${JSON.stringify(inspected, null, 2)}\n`);
    return;
  }
  if (command === "plan-publication") {
    const mode = option(args, "--mode", "normal");
    if (mode !== "normal" && mode !== "recover-release" && mode !== "sync-cask") {
      throw new Error("Publication mode is invalid");
    }
    const releases: unknown = JSON.parse(
      await readFile(path.resolve(option(args, "--releases-file", "")), "utf8"),
    );
    const tagExists = option(args, "--tag-exists", "false") === "true";
    const tagCommitMatches = option(args, "--tag-commit-matches", "false") === "true";
    const action = planPublicationState({
      mode,
      tag: `v${version}`,
      tagExists,
      releases: releaseRecordsFromGitHub({
        releases,
        metadata,
        version,
        tagCommitMatches,
      }),
    });
    const result = { mode, version, tag: `v${version}`, action };
    if (args.includes("--github-output")) {
      await appendFile(
        path.resolve(option(args, "--github-output", "")),
        `publication_action=${action}\n`,
        "utf8",
      );
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  if (command === "plan-cask-update") {
    const candidatePath = path.resolve(option(args, "--candidate", ""));
    const candidate = await readFile(candidatePath, "utf8");
    const currentPath = args.includes("--current")
      ? path.resolve(option(args, "--current", ""))
      : undefined;
    let current: string | undefined;
    try {
      current = currentPath === undefined ? undefined : await readFile(currentPath, "utf8");
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        (error as NodeJS.ErrnoException).code === "ENOENT"
      )) {
        throw error;
      }
    }
    const action = planCaskUpdate({
      releaseVersion: version,
      nextContent: candidate,
      ...(current === undefined
        ? {}
        : {
            currentVersion: parseCaskVersion(current),
            currentContent: current,
          }),
    });
    if (args.includes("--github-output")) {
      await appendFile(
        path.resolve(option(args, "--github-output", "")),
        `cask_action=${action}\n`,
        "utf8",
      );
    }
    process.stdout.write(`${JSON.stringify({ version, action })}\n`);
    return;
  }
  if (command !== "plan") {
    throw new Error(
      "Usage: codex-switcher-release <plan|stage-assets|prepare-release|inspect-pe|plan-publication|plan-cask-update|validate-metadata>",
    );
  }
  const workflowMode = parseReleaseWorkflowMode(option(args, "--workflow-mode", "normal"));
  const previous = args.includes("--before-version")
    ? option(args, "--before-version", "")
    : undefined;
  const plan = planReleaseWorkflow({
    metadata,
    mode: workflowMode,
    version,
    ...(previous === undefined ? {} : { previousVersion: previous }),
  });
  const serialized = `${JSON.stringify(plan, null, 2)}\n`;
  if (args.includes("--plan-file")) {
    await writeFile(path.resolve(option(args, "--plan-file", "")), serialized, "utf8");
  }
  if (args.includes("--github-output")) {
    await appendFile(
      path.resolve(option(args, "--github-output", "")),
      [
        `should_build=${String(plan.version.shouldBuild)}`,
        `should_publish=${String(plan.version.shouldPublish)}`,
        `workflow_mode=${workflowMode}`,
        `version=${plan.version.version}`,
        `tag=${plan.version.tag}`,
        `reason=${plan.version.reason}`,
        `github_repository=${metadata.github.owner}/${metadata.github.repository}`,
        `tap_repository=${metadata.homebrew.tapOwner}/${metadata.homebrew.tapRepository}`,
        `tap_branch=${metadata.homebrew.tapBranch}`,
        `cask_slug=${metadata.homebrew.caskSlug}`,
        "",
      ].join("\n"),
      "utf8",
    );
  }
  process.stdout.write(serialized);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "Release planner failed"}\n`);
  process.exitCode = 1;
}
