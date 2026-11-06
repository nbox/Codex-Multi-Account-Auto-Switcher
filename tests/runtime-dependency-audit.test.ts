import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  auditRuntimeDependencies,
  classifyRuntimeAdvisories,
  inspectElectronRuntime,
  parseAuditResult,
  type RuntimeAuditOptions,
} from "../scripts/audit-runtime-dependencies.mjs";

const temporaryDirectories: string[] = [];
const electronVersion = "42.11.10";

function fixtureWorkspace(declaredVersion = electronVersion, installedVersion = declaredVersion) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "switcher-runtime-audit-"));
  temporaryDirectories.push(directory);
  const desktopDirectory = path.join(directory, "apps/desktop");
  const installedDirectory = path.join(desktopDirectory, "node_modules/electron");
  mkdirSync(installedDirectory, { recursive: true });
  writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({ engines: { node: ">=22.20.0 <23" }, packageManager: "pnpm@10.34.5" }),
  );
  writeFileSync(
    path.join(desktopDirectory, "package.json"),
    JSON.stringify({ devDependencies: { electron: declaredVersion } }),
  );
  writeFileSync(
    path.join(installedDirectory, "package.json"),
    JSON.stringify({ name: "electron", version: installedVersion }),
  );
  return directory;
}

function advisory(moduleName: string, version: string, severity = "high") {
  return {
    module_name: moduleName,
    findings: [{ version, paths: [`apps__desktop>${moduleName}`] }],
    severity,
    title: `Synthetic ${moduleName} advisory`,
    url: "https://github.com/advisories/GHSA-xxxx-yyyy-zzzz",
  };
}

function report(advisories: Record<string, ReturnType<typeof advisory>> = {}) {
  const values = Object.values(advisories);
  return {
    advisories,
    metadata: {
      vulnerabilities: {
        info: 0,
        low: values.filter((entry) => entry.severity === "low").length,
        moderate: values.filter((entry) => entry.severity === "moderate").length,
        high: values.filter((entry) => entry.severity === "high").length,
        critical: values.filter((entry) => entry.severity === "critical").length,
      },
    },
  };
}

function result(
  value: unknown,
  status: number = Object.keys((value as ReturnType<typeof report>).advisories ?? {}).length === 0
    ? 0
    : 1,
): SpawnSyncReturns<string> {
  const stdout = JSON.stringify(value);
  return { pid: 1, output: [null, stdout, ""], stdout, stderr: "", status, signal: null };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe("shipped runtime dependency audit", () => {
  it("audits the production workspace graph and the full graph without suppression flags", () => {
    const spawn = vi.fn<NonNullable<RuntimeAuditOptions["spawn"]>>(() => result(report()));
    const audited = auditRuntimeDependencies({ workspaceRoot: fixtureWorkspace(), spawn });

    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[0]?.[1]).toEqual([
      "pnpm",
      "audit",
      "--prod",
      "--json",
      "--audit-level",
      "low",
    ]);
    expect(spawn.mock.calls[1]?.[1]).toEqual(["pnpm", "audit", "--json", "--audit-level", "low"]);
    expect(audited.passed).toBe(true);
    expect(audited.electron).toEqual({
      declaredVersion: electronVersion,
      installedVersion: electronVersion,
      manifest: "apps/desktop/package.json",
    });
    expect(audited.limitations.join(" ")).toContain("Chromium");
    expect(audited.limitations.join(" ")).toContain("support policy");
  });

  it("blocks an Electron advisory even when Electron is a development dependency", () => {
    const spawn = vi
      .fn()
      .mockReturnValueOnce(result(report()))
      .mockReturnValueOnce(result(report({ "123": advisory("electron", electronVersion, "low") })));
    const audited = auditRuntimeDependencies({ workspaceRoot: fixtureWorkspace(), spawn });

    expect(audited.passed).toBe(false);
    expect(audited.runtime).toEqual([
      expect.objectContaining({
        moduleName: "electron",
        severity: "low",
        source: "electron-runtime",
      }),
    ]);
    expect(audited.buildOnly).toEqual([]);
  });

  it("blocks production and recovery dependencies without treating them as tooling", () => {
    const entry = advisory("recovery-external", "1.2.3", "moderate");
    entry.findings[0]!.paths = ["tools__codex-routerctl>recovery-external"];
    const spawn = vi.fn(() => result(report({ "123": entry })));
    const audited = auditRuntimeDependencies({ workspaceRoot: fixtureWorkspace(), spawn });

    expect(audited.passed).toBe(false);
    expect(audited.runtime[0]).toMatchObject({
      moduleName: "recovery-external",
      source: "production",
    });
  });

  it("reports full-only build advisories separately without claiming they are safe", () => {
    const spawn = vi
      .fn()
      .mockReturnValueOnce(result(report()))
      .mockReturnValueOnce(result(report({ "123": advisory("build-tool", "1.0.0", "critical") })));
    const audited = auditRuntimeDependencies({ workspaceRoot: fixtureWorkspace(), spawn });

    expect(audited.passed).toBe(true);
    expect(audited.runtime).toEqual([]);
    expect(audited.buildOnly[0]).toMatchObject({ moduleName: "build-tool", severity: "critical" });
    expect(audited.limitations.join(" ")).toContain("not declared safe");
  });

  it("rejects an unpinned or mismatched installed Electron runtime", () => {
    expect(() => inspectElectronRuntime(fixtureWorkspace("^42.11.10"))).toThrow(
      "exact version pin",
    );
    expect(() => inspectElectronRuntime(fixtureWorkspace(electronVersion, "41.10.3"))).toThrow(
      "does not match",
    );
  });

  it("fails closed on spawn errors, timeouts and unexpected exit statuses", () => {
    for (const failed of [
      { ...result(report()), error: new Error("registry unavailable") },
      { ...result(report()), status: null, signal: "SIGTERM" as const },
      result(report(), 2),
    ]) {
      expect(() => parseAuditResult(failed, "Synthetic")).toThrow("failed to complete");
    }
  });

  it("fails closed for registry errors and malformed or incomplete JSON", () => {
    expect(() =>
      parseAuditResult({ ...result(report()), stdout: "not JSON" }, "Synthetic"),
    ).toThrow("valid JSON");
    for (const value of [
      {},
      { error: { code: "ERR_PNPM_AUDIT_BAD_RESPONSE" }, ...report() },
      { advisories: {}, metadata: {} },
      {
        ...report(),
        metadata: { vulnerabilities: { low: -1, moderate: 0, high: 0, critical: 0 } },
      },
    ]) {
      expect(() => parseAuditResult(result(value), "Synthetic")).toThrow();
    }
  });

  it("rejects reports that claim vulnerabilities without advisory provenance", () => {
    const filtered = report();
    filtered.metadata.vulnerabilities.high = 1;
    expect(() => parseAuditResult(result(filtered), "Synthetic")).toThrow("totals disagree");
  });

  it("accepts overlapping advisories whose totals count package instances", () => {
    const overlapping = report({
      "123": advisory("undici", "7.29.1", "high"),
      "456": advisory("undici", "7.29.1", "high"),
    });
    overlapping.metadata.vulnerabilities.high = 1;
    expect(parseAuditResult(result(overlapping), "Synthetic")).toHaveLength(2);
  });

  it("rejects unexpected advisory severity, missing provenance and inconsistent exit codes", () => {
    const invalidSeverity = report({ "123": advisory("electron", electronVersion, "unknown") });
    const invalidProvenance = report({ "123": advisory("electron", electronVersion) });
    invalidProvenance.advisories["123"]!.findings[0]!.paths = [];
    expect(() => parseAuditResult(result(invalidSeverity), "Synthetic")).toThrow(
      "invalid advisory",
    );
    expect(() => parseAuditResult(result(invalidProvenance), "Synthetic")).toThrow(
      "invalid dependency provenance",
    );
    expect(() => parseAuditResult(result(report(), 1), "Synthetic")).toThrow("exit code disagrees");
    expect(() =>
      parseAuditResult(
        result(report({ "123": advisory("electron", electronVersion) }), 0),
        "Synthetic",
      ),
    ).toThrow("exit code disagrees");
  });

  it("rejects drift between production and full audit reports or Electron version provenance", () => {
    const production = parseAuditResult(
      result(report({ "123": advisory("undici", "7.29.1") })),
      "Production",
    );
    const electron = inspectElectronRuntime(fixtureWorkspace());
    expect(() => classifyRuntimeAdvisories(production, [], electron)).toThrow(
      "omitted an advisory",
    );
    const mismatched = parseAuditResult(
      result(report({ "123": advisory("electron", "41.10.3") })),
      "Full",
    );
    expect(() => classifyRuntimeAdvisories([], mismatched, electron)).toThrow("do not match");
  });

  it("deduplicates Electron when it also appears in the production graph", () => {
    const entries = parseAuditResult(
      result(report({ "123": advisory("electron", electronVersion) })),
      "Synthetic",
    );
    const classified = classifyRuntimeAdvisories(
      entries,
      entries,
      inspectElectronRuntime(fixtureWorkspace()),
    );
    expect(classified.runtime).toHaveLength(1);
    expect(classified.buildOnly).toEqual([]);
  });

  it("wires both CI and release verification to the shipped-runtime gate", () => {
    for (const file of ["ci.yml", "release.yml"]) {
      const workflow = readFileSync(
        path.resolve(import.meta.dirname, `../.github/workflows/${file}`),
        "utf8",
      );
      expect(workflow).toContain("corepack pnpm audit:runtime");
      expect(workflow).not.toContain("corepack pnpm audit --prod --audit-level low");
      expect(workflow).not.toContain("--ignore-registry-errors");
    }
  });
});
