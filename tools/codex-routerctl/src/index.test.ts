import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { parseRouterCtlArguments, runRouterCtl, type RouterCtlDependencies } from "./index.js";

const HOME = "/Users/tester";
const status = {
  code: "not-connected" as const,
  managed: false,
  configExists: false,
  bound: false,
  router: "not-checked" as const,
  restartRequired: false,
  paths: {
    configPath: `${HOME}/.codex/config.toml`,
    statePath: `${HOME}/Library/state.json`,
    backupPath: `${HOME}/Library/backup.json`,
    leasePath: `${HOME}/Library/lease.lock`,
  },
};
const preview = {
  sourceProvider: "openai" as const,
  targetProvider: "codex-switcher" as const,
  jsonlFilesScanned: 1,
  jsonlFilesMatched: 1,
  jsonlRecordsMatched: 1,
  sqliteDatabasesScanned: 0,
  sqliteDatabasesMatched: 0,
  sqliteRowsMatched: 0,
  methods: ["jsonl" as const],
};

function deps(): {
  dependencies: RouterCtlDependencies;
  output: string[];
  errors: string[];
} {
  const output: string[] = [];
  const errors: string[] = [];
  const service = {
    inspect: vi.fn().mockResolvedValue(status),
    connect: vi.fn().mockResolvedValue({ changed: true, status }),
    disconnect: vi.fn().mockResolvedValue({ changed: true, status }),
    repair: vi.fn().mockResolvedValue({ changed: false, status }),
  };
  return {
    output,
    errors,
    dependencies: {
      service,
      discover: () => ({
        status: "found",
        candidate: { path: `${HOME}/bin/codex`, source: "path", launchMode: "direct" },
      }),
      environment: {},
      homeDirectory: HOME,
      platform: "darwin",
      applicationVersion: "0.1.0",
      sessionRetag: {
        status: vi.fn().mockResolvedValue({
          forward: preview,
          reverse: {
            ...preview,
            sourceProvider: "codex-switcher",
            targetProvider: "openai",
            jsonlFilesMatched: 0,
            jsonlRecordsMatched: 0,
          },
          repairRequired: false,
          backupAvailable: false,
        }),
        preview: vi.fn().mockResolvedValue(preview),
        recoveryAssessment: vi.fn().mockResolvedValue({
          repairRequired: true,
          journalState: "rollback-required",
          failureStage: "write-jsonl",
          failureCause: "concurrent-change",
          backupState: "valid",
          sourceProvider: "openai",
          targetProvider: "codex-switcher",
          sourceRecords: 2,
          targetRecords: 0,
          sqliteIntegrity: "ok",
          currentState: "source-consistent",
          filesChangedSinceBackup: 1,
          adoptable: true,
        }),
        apply: vi.fn().mockResolvedValue({
          ...preview,
          changed: true,
          jsonlFilesUpdated: 1,
          sqliteRowsUpdated: 0,
          backupId: "backup-id",
        }),
        reverse: vi.fn(),
        adoptVerifiedCurrentState: vi.fn().mockResolvedValue({
          adopted: true,
          backupRetained: true,
        }),
        restoreLatest: vi.fn().mockResolvedValue({ restored: true, backupId: "backup-id" }),
      },
      isCodexClosed: vi.fn().mockResolvedValue(true),
      now: () => new Date("2026-07-22T00:00:00.000Z"),
    },
  };
}

describe("codex-routerctl", () => {
  it("parses a narrow command surface and rejects secret flags", () => {
    expect(parseRouterCtlArguments(["status"]).command).toBe("status");
    expect(
      parseRouterCtlArguments(["connect", "--consent", "--base-url", "http://127.0.0.1:4242"]),
    ).toMatchObject({ command: "connect", consent: true, baseUrl: "http://127.0.0.1:4242" });
    expect(() => parseRouterCtlArguments(["connect"])).toThrow(/--consent/u);
    expect(() =>
      parseRouterCtlArguments(["connect", "--consent", "--bearer-token", "secret"]),
    ).toThrow(/CODEX_SWITCHER_ROUTER_TOKEN/u);
    expect(parseRouterCtlArguments(["history-apply", "--yes"])).toMatchObject({
      command: "history-apply",
      confirmed: true,
    });
    expect(() => parseRouterCtlArguments(["history-apply"])).toThrow(/--yes/u);
    expect(() => parseRouterCtlArguments(["history-adopt"])).toThrow(/--yes/u);
  });

  it("assesses recovery read-only and requires closed Codex plus confirmation to adopt", async () => {
    const state = deps();
    const io = {
      write: (text: string) => state.output.push(text),
      error: (text: string) => state.errors.push(text),
    };
    await expect(runRouterCtl(["history-assess"], state.dependencies, io)).resolves.toBe(0);
    expect(state.output.at(-1)).toContain('"adoptable":true');
    expect(state.dependencies.sessionRetag.adoptVerifiedCurrentState).not.toHaveBeenCalled();

    vi.mocked(state.dependencies.isCodexClosed).mockResolvedValueOnce(false);
    await expect(runRouterCtl(["history-adopt", "--yes"], state.dependencies, io)).resolves.toBe(4);
    expect(state.dependencies.sessionRetag.adoptVerifiedCurrentState).not.toHaveBeenCalled();

    await expect(runRouterCtl(["history-adopt", "--yes"], state.dependencies, io)).resolves.toBe(0);
    expect(state.dependencies.sessionRetag.adoptVerifiedCurrentState).toHaveBeenCalledWith({
      confirmed: true,
      codexClosed: true,
    });
  });

  it("previews history without writes and requires a verified closed Codex for apply", async () => {
    const state = deps();
    const io = {
      write: (text: string) => state.output.push(text),
      error: (text: string) => state.errors.push(text),
    };
    await expect(runRouterCtl(["history-preview"], state.dependencies, io)).resolves.toBe(0);
    expect(state.output[0]).toContain('"jsonlRecordsMatched":1');
    expect(state.dependencies.sessionRetag.apply).not.toHaveBeenCalled();

    vi.mocked(state.dependencies.isCodexClosed).mockResolvedValueOnce(false);
    await expect(runRouterCtl(["history-apply", "--yes"], state.dependencies, io)).resolves.toBe(4);
    expect(state.dependencies.sessionRetag.apply).not.toHaveBeenCalled();

    await expect(runRouterCtl(["history-apply", "--yes"], state.dependencies, io)).resolves.toBe(0);
    expect(state.dependencies.sessionRetag.apply).toHaveBeenCalledWith({
      confirmed: true,
      codexClosed: true,
    });
    expect(state.output.at(-1)).not.toContain(HOME);
  });

  it("runs status and doctor without reading or printing credentials or raw home paths", async () => {
    const state = deps();
    expect(
      await runRouterCtl(["status"], state.dependencies, {
        write: (text) => state.output.push(text),
        error: (text) => state.errors.push(text),
      }),
    ).toBe(0);
    expect(state.output[0]).toContain('"code":"not-connected"');
    expect(state.output[0]).not.toContain(HOME);

    state.output.length = 0;
    expect(
      await runRouterCtl(["doctor"], state.dependencies, {
        write: (text) => state.output.push(text),
        error: (text) => state.errors.push(text),
      }),
    ).toBe(0);
    expect(state.output[0]).toContain("<home>/bin/codex");
    expect(state.output[0]).not.toContain(HOME);
  });

  it("requires the consented local router environment for connect", async () => {
    const state = deps();
    await expect(
      runRouterCtl(["connect", "--consent"], state.dependencies, {
        write: (text) => state.output.push(text),
        error: (text) => state.errors.push(text),
      }),
    ).resolves.toBe(2);
    expect(state.errors[0]).toContain("requires");

    const connectedDependencies: RouterCtlDependencies = {
      ...state.dependencies,
      environment: {
        CODEX_SWITCHER_ROUTER_BASE_URL: "http://127.0.0.1:4242",
        CODEX_SWITCHER_ROUTER_TOKEN: "router-secret-test",
      },
    };
    await expect(
      runRouterCtl(["connect", "--consent"], connectedDependencies, {
        write: (text) => state.output.push(text),
        error: (text) => state.errors.push(text),
      }),
    ).resolves.toBe(0);
    expect(state.output.join("\n")).not.toContain("router-secret-test");
  });

  it("exports a bounded private diagnostic bundle without vault access", async () => {
    const state = deps();
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-routerctl-"));
    try {
      const target = path.join(directory, "diagnostics.json");
      await expect(
        runRouterCtl(["export", "--output", target], state.dependencies, {
          write: (text) => state.output.push(text),
          error: (text) => state.errors.push(text),
        }),
      ).resolves.toBe(0);
      const content = await readFile(target, "utf8");
      expect(content).toContain('"formatVersion": 1');
      expect(content).not.toContain(HOME);
      expect((await stat(target)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
