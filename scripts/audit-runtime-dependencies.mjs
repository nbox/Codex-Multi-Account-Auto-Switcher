import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createToolchainEnvironment, inspectWorkspaceToolchain } from "./workspace-toolchain.mjs";

const SEVERITIES = ["low", "moderate", "high", "critical"];
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid audit report: ${label} must be a non-empty string`);
  }
  return value;
}

/** Parse only the report contract provided by the pinned pnpm version. */
export function parseAuditResult(result, label) {
  if (result.error !== undefined || result.signal !== null || ![0, 1].includes(result.status)) {
    throw new Error(`${label} audit failed to complete; dependency safety was not established`);
  }
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error(`${label} audit did not return valid JSON`);
  }
  if (
    !isRecord(report) ||
    "error" in report ||
    !isRecord(report.advisories) ||
    !isRecord(report.metadata) ||
    !isRecord(report.metadata.vulnerabilities)
  ) {
    throw new Error(`${label} audit returned an unsupported or incomplete report`);
  }
  const counts = report.metadata.vulnerabilities;
  for (const severity of SEVERITIES) {
    if (!Number.isSafeInteger(counts[severity]) || counts[severity] < 0) {
      throw new Error(`${label} audit returned invalid vulnerability totals`);
    }
  }
  const advisories = Object.entries(report.advisories).map(([id, value]) => {
    if (
      !isRecord(value) ||
      !SEVERITIES.includes(value.severity) ||
      !Array.isArray(value.findings) ||
      value.findings.length === 0
    ) {
      throw new Error(`${label} audit returned an invalid advisory`);
    }
    const versions = value.findings.map((finding) => {
      if (
        !isRecord(finding) ||
        !Array.isArray(finding.paths) ||
        finding.paths.length === 0 ||
        finding.paths.some((entry) => typeof entry !== "string" || entry.length === 0)
      ) {
        throw new Error(`${label} audit returned invalid dependency provenance`);
      }
      return requiredString(finding.version, "finding.version");
    });
    return {
      id,
      moduleName: requiredString(value.module_name, "module_name"),
      severity: value.severity,
      title: requiredString(value.title, "title"),
      url: requiredString(value.url, "url"),
      versions: [...new Set(versions)],
    };
  });
  // pnpm's vulnerability totals count vulnerable package instances, while the
  // advisory map contains one entry per advisory. Multiple advisories can point
  // at the same installed package, so the totals are not expected to equal the
  // advisory count. Still reject a report that claims vulnerabilities while
  // returning no advisory provenance at all.
  const reportedVulnerabilityCount = SEVERITIES.reduce(
    (total, severity) => total + counts[severity],
    0,
  );
  if (advisories.length === 0 && reportedVulnerabilityCount > 0) {
    throw new Error(`${label} audit totals disagree with advisories`);
  }
  if ((advisories.length === 0) !== (result.status === 0)) {
    throw new Error(`${label} audit exit code disagrees with its report`);
  }
  return advisories;
}

export function inspectElectronRuntime(workspaceRoot) {
  const manifestPath = path.join(workspaceRoot, "apps/desktop/package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const declaredVersion = manifest.devDependencies?.electron;
  if (typeof declaredVersion !== "string" || !EXACT_VERSION.test(declaredVersion)) {
    throw new Error("The shipped Electron runtime must have an exact version pin");
  }
  const require = createRequire(manifestPath);
  const installedManifest = JSON.parse(
    readFileSync(require.resolve("electron/package.json"), "utf8"),
  );
  if (installedManifest.name !== "electron" || installedManifest.version !== declaredVersion) {
    throw new Error(
      "The installed Electron runtime does not match its declared version; run a frozen install",
    );
  }
  return {
    declaredVersion,
    installedVersion: installedManifest.version,
    manifest: "apps/desktop/package.json",
  };
}

export function classifyRuntimeAdvisories(production, full, electron) {
  const productionIds = new Set(production.map((entry) => entry.id));
  const fullIds = new Set(full.map((entry) => entry.id));
  if (production.some((entry) => !fullIds.has(entry.id))) {
    throw new Error(
      "Full audit omitted an advisory present in the production graph; rerun both audits",
    );
  }
  const electronAdvisories = full.filter((entry) => entry.moduleName === "electron");
  for (const advisory of electronAdvisories) {
    if (!advisory.versions.includes(electron.installedVersion)) {
      throw new Error("Electron audit findings do not match the installed runtime version");
    }
  }
  return {
    runtime: [
      ...production.map((entry) => ({ ...entry, source: "production" })),
      ...electronAdvisories
        .filter((entry) => !productionIds.has(entry.id))
        .map((entry) => ({ ...entry, source: "electron-runtime" })),
    ],
    buildOnly: full.filter(
      (entry) => !productionIds.has(entry.id) && entry.moduleName !== "electron",
    ),
  };
}

export function auditRuntimeDependencies({
  workspaceRoot,
  environment = process.env,
  nodeExecutable = process.execPath,
  nodeVersion = process.versions.node,
  platform = process.platform,
  spawn = spawnSync,
}) {
  const toolchain = inspectWorkspaceToolchain({
    workspaceRoot,
    nodeExecutable,
    nodeVersion,
    platform,
  });
  const electron = inspectElectronRuntime(workspaceRoot);
  const options = {
    cwd: workspaceRoot,
    encoding: "utf8",
    env: createToolchainEnvironment({ environment, nodeExecutable, platform }),
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  };
  const production = parseAuditResult(
    spawn(
      toolchain.corepackExecutable,
      ["pnpm", "audit", "--prod", "--json", "--audit-level", "low"],
      options,
    ),
    "Production",
  );
  const full = parseAuditResult(
    spawn(
      toolchain.corepackExecutable,
      ["pnpm", "audit", "--json", "--audit-level", "low"],
      options,
    ),
    "Full graph",
  );
  const { runtime, buildOnly } = classifyRuntimeAdvisories(production, full, electron);
  return {
    electron,
    productionGraph:
      "workspace dependencies and optionalDependencies, including desktop and recovery packages",
    runtime,
    buildOnly,
    passed: runtime.length === 0,
    limitations: [
      "The registry audit does not enumerate all Chromium, Node.js or other native components inside Electron binaries.",
      "Before publication, review the pinned Electron release/support policy and verify the staged package inventory and bundled license notices.",
      "Build-only advisories are reported separately, not declared safe; assess them before building release artifacts.",
    ],
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = auditRuntimeDependencies({
      workspaceRoot: path.resolve(import.meta.dirname, ".."),
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) {
    process.stderr.write(
      `Runtime dependency audit failed: ${error instanceof Error ? error.message : "unknown error"}\n`,
    );
    process.exitCode = 1;
  }
}
