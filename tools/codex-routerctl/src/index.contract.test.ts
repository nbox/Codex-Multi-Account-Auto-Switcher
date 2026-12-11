import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  CodexIntegrationService,
  CodexSessionRetagService,
  ConfigurationMutationLeaseManager,
  createBoundCodexConfig,
  type CodexRouterVerifier,
} from "@codex-switcher/codex-integration";
import { atomicWriteFile } from "@codex-switcher/platform-node";
import { afterEach, describe, expect, it } from "vitest";

import { runRouterCtl, type RouterCtlDependencies, type RouterCtlIo } from "./index.js";

const CONNECTION = {
  baseUrl: "http://127.0.0.1:43123/v1",
  bearerToken: "local-router-contract-secret",
} as const;

const temporaryDirectories: string[] = [];

async function fixture(): Promise<{
  readonly root: string;
  readonly configPath: string;
  readonly statePath: string;
  readonly backupPath: string;
  readonly dependencies: RouterCtlDependencies;
  readonly setHealthy: (healthy: boolean) => void;
}> {
  const root = await mkdtemp(join(tmpdir(), "codex-routerctl-contract-"));
  temporaryDirectories.push(root);
  const configPath = join(root, ".codex", "config.toml");
  const statePath = join(root, "application-data", "integration", "binding-state.json");
  const backupPath = join(root, "application-data", "integration", "config-backup.json");
  const leasePath = join(root, "application-data", "integration", "mutation.lock");
  let healthy = true;
  const routerVerifier: CodexRouterVerifier = {
    verify: () => Promise.resolve(healthy),
  };
  const leaseManager = new ConfigurationMutationLeaseManager({
    leasePath,
    owner: "codex-routerctl",
    leaseTtlMs: 2_000,
    waitTimeoutMs: 500,
    pollIntervalMs: 10,
  });
  const service = new CodexIntegrationService({
    paths: {
      configPath,
      statePath,
      backupPath,
      leasePath,
      backupDirectory: join(root, "application-data", "integration", "backups"),
    },
    leaseManager,
    routerVerifier,
    now: () => 1_784_763_600_000,
  });
  return {
    root,
    configPath,
    statePath,
    backupPath,
    dependencies: {
      service,
      discover: () => ({
        status: "found",
        candidate: {
          path: join(root, "bin", "codex"),
          source: "path",
          launchMode: "direct",
        },
      }),
      environment: {
        CODEX_SWITCHER_ROUTER_BASE_URL: CONNECTION.baseUrl,
        CODEX_SWITCHER_ROUTER_TOKEN: CONNECTION.bearerToken,
      },
      homeDirectory: root,
      platform: "darwin",
      applicationVersion: "0.1.0",
      sessionRetag: new CodexSessionRetagService({
        codexHome: join(root, ".codex"),
        platform: "darwin",
        leaseManager,
      }),
      isCodexClosed: () => Promise.resolve(true),
      now: () => new Date("2026-07-23T00:00:00.000Z"),
    },
    setHealthy: (next) => {
      healthy = next;
    },
  };
}

function capture(): {
  readonly io: RouterCtlIo;
  readonly output: string[];
  readonly errors: string[];
} {
  const output: string[] = [];
  const errors: string[] = [];
  return {
    output,
    errors,
    io: {
      write: (text) => output.push(text),
      error: (text) => errors.push(text),
    },
  };
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("codex-routerctl filesystem contract", () => {
  it("returns from the native diagnostic binding through existing connect without history or auth writes", async () => {
    const state = await fixture();
    await mkdir(join(state.root, ".codex", "sessions"), { recursive: true });
    const historyPath = join(state.root, ".codex", "sessions", "unchanged.jsonl");
    const authPath = join(state.root, ".codex", "auth.json");
    const history = '{"type":"session_meta","payload":{"model_provider":"codex-switcher"}}\n';
    const auth = '{"synthetic":"untouched-login"}\n';
    await writeFile(historyPath, history);
    await writeFile(authPath, auth);
    await writeFile(state.configPath, 'model_provider = "openai"\n');
    await state.dependencies.service.connect({
      consent: true,
      connection: { ...CONNECTION, nativeProviderDiagnostic: true },
    });
    const before = await readFile(state.configPath, "utf8");
    const backup = await readFile(state.backupPath, "utf8");
    expect(before).toContain(`openai_base_url = "${CONNECTION.baseUrl}"`);
    const io = capture();

    state.setHealthy(false);
    await expect(
      runRouterCtl(["connect", "--consent"], state.dependencies, io.io),
    ).rejects.toMatchObject({ code: "router-unavailable" });
    expect(await readFile(state.configPath, "utf8")).toBe(before);
    state.setHealthy(true);
    await expect(runRouterCtl(["connect", "--consent"], state.dependencies, io.io)).resolves.toBe(
      0,
    );
    const restored = await readFile(state.configPath, "utf8");
    expect(restored).toContain('model_provider = "codex-switcher"');
    expect(restored).not.toContain("openai_base_url");
    expect(await readFile(state.backupPath, "utf8")).toBe(backup);
    expect(await state.dependencies.service.inspect()).toMatchObject({
      managed: true,
      bound: true,
    });
    expect(await readFile(historyPath, "utf8")).toBe(history);
    expect(await readFile(authPath, "utf8")).toBe(auth);
    expect(JSON.stringify(io.output)).not.toContain(CONNECTION.bearerToken);
    expect(io.errors).toEqual([]);
  });

  it("connects only to a healthy router and disconnects byte-for-byte without vault access", async () => {
    const state = await fixture();
    const original = [
      'model_provider = "openai"',
      "",
      "[mcp_servers.local]",
      'command = "local-server"',
      "",
    ].join("\n");
    await atomicWriteFile(state.configPath, original);
    const io = capture();

    await expect(runRouterCtl(["connect", "--consent"], state.dependencies, io.io)).resolves.toBe(
      0,
    );
    const bound = await readFile(state.configPath, "utf8");
    expect(bound).toContain('model_provider = "codex-switcher"');
    expect(bound).toContain("[mcp_servers.local]");
    expect(JSON.stringify(io.output)).not.toContain(CONNECTION.bearerToken);

    state.setHealthy(false);
    await expect(runRouterCtl(["disconnect"], state.dependencies, io.io)).resolves.toBe(0);
    expect(await readFile(state.configPath, "utf8")).toBe(original);
    expect(await exists(state.statePath)).toBe(false);
    expect(await exists(state.backupPath)).toBe(false);

    await expect(
      runRouterCtl(["connect", "--consent"], state.dependencies, io.io),
    ).rejects.toMatchObject({ code: "router-unavailable" });
    expect(await readFile(state.configPath, "utf8")).toBe(original);
    expect(await exists(state.statePath)).toBe(false);
    expect(await exists(state.backupPath)).toBe(false);
  });

  it("runs status, doctor, export, and repair while the managed router is down", async () => {
    const state = await fixture();
    await atomicWriteFile(state.configPath, createBoundCodexConfig("", CONNECTION));
    state.setHealthy(false);
    const io = capture();

    await expect(runRouterCtl(["status"], state.dependencies, io.io)).resolves.toBe(0);
    await expect(runRouterCtl(["doctor"], state.dependencies, io.io)).resolves.toBe(0);
    const exportPath = join(state.root, "diagnostics.json");
    await expect(
      runRouterCtl(["export", "--output", exportPath], state.dependencies, io.io),
    ).resolves.toBe(0);
    await expect(runRouterCtl(["repair"], state.dependencies, io.io)).resolves.toBe(0);

    const combined = io.output.join("\n");
    expect(combined).toContain('"code":"bound-but-unmanaged"');
    expect(combined).not.toContain(state.root);
    expect(combined).not.toContain(CONNECTION.bearerToken);
    expect(await readFile(exportPath, "utf8")).not.toContain(state.root);
    expect(await readFile(state.configPath, "utf8")).not.toContain("codex-switcher");
  });

  it("previews, applies, reverses, and restores chat-provider metadata without exposing it", async () => {
    const state = await fixture();
    const sessionPath = join(state.root, ".codex", "sessions", "2026", "session.jsonl");
    await mkdir(dirname(sessionPath), { recursive: true });
    await writeFile(
      sessionPath,
      `${JSON.stringify({
        type: "session_meta",
        payload: {
          id: "private-thread-id",
          title: "private title",
          model_provider: "openai",
        },
      })}\n`,
    );
    const io = capture();

    await expect(runRouterCtl(["history-preview"], state.dependencies, io.io)).resolves.toBe(0);
    expect(io.output.at(-1)).toContain('"jsonlRecordsMatched":1');
    expect(await readFile(sessionPath, "utf8")).toContain('"model_provider":"openai"');

    await expect(
      runRouterCtl(["history-apply", "--yes", "--keep-backup"], state.dependencies, io.io),
    ).resolves.toBe(0);
    expect(await readFile(sessionPath, "utf8")).toContain('"model_provider":"codex-switcher"');
    await expect(runRouterCtl(["history-status"], state.dependencies, io.io)).resolves.toBe(0);
    expect(io.output.at(-1)).toContain('"backupAvailable":true');

    await expect(
      runRouterCtl(["history-reverse", "--yes"], state.dependencies, io.io),
    ).resolves.toBe(0);
    expect(await readFile(sessionPath, "utf8")).toContain('"model_provider":"openai"');

    await expect(runRouterCtl(["history-apply", "--yes"], state.dependencies, io.io)).resolves.toBe(
      0,
    );
    expect(io.output.at(-1)).toContain('"backupCreated":false');
    await writeFile(sessionPath, '{"model_provider":"corrupt"}\n');
    await expect(
      runRouterCtl(["history-restore", "--yes"], state.dependencies, io.io),
    ).resolves.toBe(0);
    expect(await readFile(sessionPath, "utf8")).toContain('"model_provider":"openai"');

    const output = io.output.join("\n");
    expect(output).not.toContain("private-thread-id");
    expect(output).not.toContain("private title");
    expect(output).not.toContain(state.root);
  });
});
