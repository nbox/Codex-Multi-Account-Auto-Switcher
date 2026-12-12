import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile, rename, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { atomicWriteFile } from "@codex-switcher/platform-node";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CodexIntegrationError,
  CodexIntegrationService,
  HttpCodexRouterVerifier,
  parseCodexBindingBackup,
  parseCodexBindingState,
  resolveCodexBindingPaths,
  type CodexBindingPaths,
  type CodexRouterVerificationDiagnostic,
  type CodexRouterVerifier,
} from "./binding-transaction.js";
import { CodexBackupRotation, type CodexBackupRotationStore } from "./backup-rotation.js";
import { ConfigurationMutationLeaseManager } from "./mutation-lease.js";
import { readCodexProfileIdentity } from "./profile-identity.js";
import { createBoundCodexConfig } from "../config/toml-binding.js";

const CONNECTION = {
  baseUrl: "http://127.0.0.1:43123/backend-api/codex",
  bearerToken: "local-router-client-value",
} as const;

const temporaryDirectories: string[] = [];

interface Fixture {
  readonly root: string;
  readonly paths: CodexBindingPaths;
}

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "codex-switcher-binding-transaction-"));
  temporaryDirectories.push(root);
  return {
    root,
    paths: {
      configPath: join(root, "codex-home", "config.toml"),
      statePath: join(root, "integration", "binding-state.json"),
      backupPath: join(root, "integration", "config-backup.json"),
      leasePath: join(root, "integration", "mutation.lock"),
      backupDirectory: join(root, "integration", "backups"),
    },
  };
}

function service(
  paths: CodexBindingPaths,
  options: {
    readonly healthy?: boolean;
    readonly verifier?: CodexRouterVerifier;
    readonly fileSystem?: ConstructorParameters<typeof CodexIntegrationService>[0]["fileSystem"];
    readonly backupRotation?: CodexBackupRotationStore;
  } = {},
): CodexIntegrationService {
  const verifier =
    options.verifier ??
    ({ verify: vi.fn().mockResolvedValue(options.healthy ?? true) } satisfies CodexRouterVerifier);
  return new CodexIntegrationService({
    paths,
    leaseManager: new ConfigurationMutationLeaseManager({
      leasePath: paths.leasePath,
      owner: "desktop",
      leaseTtlMs: 2_000,
      waitTimeoutMs: 500,
      pollIntervalMs: 10,
    }),
    routerVerifier: verifier,
    ...(options.fileSystem === undefined ? {} : { fileSystem: options.fileSystem }),
    ...(options.backupRotation === undefined ? {} : { backupRotation: options.backupRotation }),
    now: () => 1_784_677_200_000,
  });
}

function fetchInputUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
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

async function simulateDeviceRenumbering(paths: CodexBindingPaths): Promise<void> {
  for (const target of [paths.statePath, paths.backupPath]) {
    const record = JSON.parse(await readFile(target, "utf8")) as {
      profileIdentity: { device: string };
    };
    record.profileIdentity.device = String(BigInt(record.profileIdentity.device) + 1n);
    await writeFile(target, JSON.stringify(record));
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe("profile ownership boundary", () => {
  it("rolls back only its own file store setup, including a previously absent file", async () => {
    const { paths } = await fixture();
    const integration = service(paths);
    const undo = await integration.prepareFileCredentialStore();
    await expect(readFile(paths.configPath, "utf8")).resolves.toBe(
      'cli_auth_credentials_store = "file"\n',
    );
    await undo();
    expect(await exists(paths.configPath)).toBe(false);
    const undoAgain = await integration.prepareFileCredentialStore();
    const manualEdit = 'cli_auth_credentials_store = "file"\nmodel = "test"\n';
    await writeFile(paths.configPath, manualEdit);
    await expect(undoAgain()).rejects.toMatchObject({ code: "configuration-conflict" });
    await expect(readFile(paths.configPath, "utf8")).resolves.toBe(manualEdit);
  });

  it("keeps a config with explicit keyring unchanged and rejects writes that cannot complete", async () => {
    const { paths } = await fixture();
    await mkdir(dirname(paths.configPath));
    const original = 'cli_auth_credentials_store = "keyring"\n';
    await writeFile(paths.configPath, original);
    await expect(service(paths).prepareFileCredentialStore()).rejects.toMatchObject({
      code: "configuration-conflict",
    });
    await expect(readFile(paths.configPath, "utf8")).resolves.toBe(original);
    await writeFile(paths.configPath, "# user config\n");
    const denied = Object.assign(new Error("Denied"), { code: "EACCES" });
    const integration = service(paths, {
      fileSystem: { writeFile: vi.fn().mockRejectedValue(denied) },
    });
    await expect(integration.prepareFileCredentialStore()).rejects.toBe(denied);
    await expect(readFile(paths.configPath, "utf8")).resolves.toBe("# user config\n");
  });
  it.each([false, true])(
    "detaches a verified binding after a device-only mismatch (native provider: %s)",
    async (nativeProviderDiagnostic) => {
      const { paths, root } = await fixture();
      const original =
        'model_provider = "openai"\n[projects."/example"]\ntrust_level = "trusted"\n';
      const authPath = join(root, "codex-home", "auth.json");
      await mkdir(join(root, "codex-home"));
      await writeFile(paths.configPath, original);
      await writeFile(authPath, "untouched");
      const integration = service(paths);
      await integration.connect({
        consent: true,
        connection: { ...CONNECTION, bearerToken: "T".repeat(43), nativeProviderDiagnostic },
      });
      await simulateDeviceRenumbering(paths);
      const pathsToPreserve = [paths.statePath, paths.backupPath, authPath];
      const preserved = await Promise.all(pathsToPreserve.map((p) => readFile(p, "utf8")));
      const bound = await readFile(paths.configPath, "utf8");
      await expect(integration.inspect()).resolves.toMatchObject({
        code: "repair-required",
        emergencyDetachAvailable: true,
      });
      await expect(integration.disconnect()).rejects.toMatchObject({ code: "repair-required" });
      await expect(integration.detachUnverifiedProfile()).resolves.toMatchObject({
        changed: true,
        status: { code: "repair-required", bound: false },
      });
      expect(await readFile(paths.configPath, "utf8")).toBe(original);
      expect(await Promise.all(pathsToPreserve.map((p) => readFile(p, "utf8")))).toEqual(preserved);

      for (const altered of [
        original,
        bound.replace("requires_openai_auth = true", "requires_openai_auth = false"),
        `note = """\n${bound}\n[decoy]\n"""\n`,
      ]) {
        await writeFile(paths.configPath, altered);
        expect((await integration.inspect()).emergencyDetachAvailable).toBeUndefined();
        await expect(integration.detachUnverifiedProfile()).rejects.toMatchObject({
          code: "configuration-conflict",
        });
        expect(await readFile(paths.configPath, "utf8")).toBe(altered);
      }
    },
  );

  it("does not overwrite a concurrent config edit during emergency detach", async () => {
    const { paths } = await fixture();
    await service(paths).connect({
      consent: true,
      connection: { ...CONNECTION, bearerToken: "T".repeat(43) },
    });
    await simulateDeviceRenumbering(paths);
    const edited = `${await readFile(paths.configPath, "utf8")}# concurrent edit\n`;
    let configReads = 0;
    const integration = service(paths, {
      fileSystem: {
        readFile: async (target, encoding) => {
          if (target === paths.configPath && ++configReads === 2) {
            await writeFile(target, edited);
          }
          return readFile(target, encoding);
        },
      },
    });

    await expect(integration.detachUnverifiedProfile()).rejects.toMatchObject({
      code: "configuration-conflict",
    });
    expect(await readFile(paths.configPath, "utf8")).toBe(edited);
  });

  it("adopts a device-only binding drift without changing config", async () => {
    const { paths } = await fixture();
    const original = 'model_provider = "openai"\n';
    await mkdir(dirname(paths.configPath), { recursive: true });
    await writeFile(paths.configPath, original);
    const integration = service(paths);
    await integration.connect({ consent: true, connection: CONNECTION });
    const boundConfig = await readFile(paths.configPath, "utf8");
    await simulateDeviceRenumbering(paths);

    await expect(integration.adoptUnverifiedProfile()).resolves.toMatchObject({ changed: true });
    expect(await readFile(paths.configPath, "utf8")).toBe(boundConfig);
    const current = await readCodexProfileIdentity(dirname(paths.configPath));
    const state = parseCodexBindingState(await readFile(paths.statePath, "utf8"));
    const backup = parseCodexBindingBackup(await readFile(paths.backupPath, "utf8"));
    expect(state?.profileIdentity).toEqual(current);
    expect(backup?.profileIdentity).toEqual(current);
    await expect(service(paths).adoptUnverifiedProfile()).resolves.toMatchObject({
      changed: false,
    });
    await writeFile(
      paths.configPath,
      boundConfig.replace(CONNECTION.baseUrl, "http://127.0.0.1:9999/v1"),
    );
    await expect(service(paths).adoptUnverifiedProfile()).rejects.toMatchObject({
      code: "repair-required",
    });
    await writeFile(paths.configPath, boundConfig);
    await expect(integration.disconnect()).resolves.toMatchObject({ changed: true });
  });

  it.each(["connect", "disconnect", "repair"] as const)(
    "blocks %s against a replacement profile and preserves the old artifacts",
    async (operation) => {
      const f = await fixture();
      const integration = service(f.paths);
      await integration.connect({ consent: true, connection: CONNECTION });
      const state = await readFile(f.paths.statePath, "utf8");
      const backup = await readFile(f.paths.backupPath, "utf8");
      const home = join(f.paths.configPath, "..");
      await rename(home, home + "-preserved");
      await mkdir(home);
      await writeFile(f.paths.configPath, "[desktop]\n");
      const status = await integration.inspect();
      expect(status).toMatchObject({ code: "repair-required" });
      expect(status.emergencyDetachAvailable).toBeUndefined();
      await expect(integration.detachUnverifiedProfile()).rejects.toMatchObject({
        code: "configuration-conflict",
      });
      const action =
        operation === "connect"
          ? integration.connect({ consent: true, connection: CONNECTION })
          : operation === "repair"
            ? integration.repair({ strategy: "restore-native" })
            : integration.disconnect();
      await expect(action).rejects.toMatchObject({ code: "repair-required" });
      expect(await readFile(f.paths.configPath, "utf8")).toBe("[desktop]\n");
      expect(await readFile(f.paths.statePath, "utf8")).toBe(state);
      expect(await readFile(f.paths.backupPath, "utf8")).toBe(backup);
    },
  );
});

describe("CodexIntegrationService transaction contract", () => {
  it("keeps both providers reachable across stopped mode changes and restores the native endpoint", async () => {
    const f = await fixture();
    await mkdir(join(f.root, "codex-home"), { recursive: true });
    const original =
      'model_provider = "openai"\nopenai_base_url = "https://native.example/v1" # user URL\nchatgpt_base_url = "https://account.example/backend-api"\n';
    await writeFile(f.paths.configPath, original);
    const integration = service(f.paths);
    const seamless = { ...CONNECTION, nativeProviderDiagnostic: true } as const;
    await integration.connect({ consent: true, connection: CONNECTION });
    const legacy = await readFile(f.paths.configPath, "utf8");
    await expect(
      integration.connect({ consent: true, connection: seamless, preserveProvider: true }),
    ).resolves.toMatchObject({ changed: false });
    expect(await readFile(f.paths.configPath, "utf8")).toBe(legacy);
    await integration.disconnect(undefined, "native-mode");
    const native = await readFile(f.paths.configPath, "utf8");
    expect(native).toContain(original);
    expect(native).toContain("[model_providers.codex-switcher]");
    expect(native).toContain('base_url = "https://native.example/v1"');
    expect(native).not.toContain(CONNECTION.baseUrl);
    expect(native).not.toContain(CONNECTION.bearerToken);
    await expect(integration.inspect()).resolves.toMatchObject({
      code: "not-connected",
      chatHistoryTarget: "openai",
    });

    await integration.connect({ consent: true, connection: seamless });
    const bound = await readFile(f.paths.configPath, "utf8");
    expect(bound).toContain('model_provider = "openai"');
    expect(bound).toContain(`openai_base_url = "${CONNECTION.baseUrl}"`);
    expect(bound).toContain(`base_url = "${CONNECTION.baseUrl}"`);
    expect(bound).toContain('chatgpt_base_url = "https://account.example/backend-api"');
    await integration.disconnect(undefined, "rollback");
    expect(await readFile(f.paths.configPath, "utf8")).toBe(native);

    await integration.connect({ consent: true, connection: seamless });
    await integration.disconnect(undefined, "native-mode");
    expect(await readFile(f.paths.configPath, "utf8")).toBe(native);
    await integration.disconnect();
    expect(await readFile(f.paths.configPath, "utf8")).toBe(original);
  });

  it("rebinds custom → native diagnostic → custom and restores original config without touching history", async () => {
    const f = await fixture();
    await mkdir(join(f.root, "codex-home", "sessions"), { recursive: true });
    const historyPath = join(f.root, "codex-home", "sessions", "history.jsonl");
    const history = '{"type":"session_meta","payload":{"model_provider":"codex-switcher"}}\n';
    await writeFile(historyPath, history);
    const original = 'model_provider = "openai"\nopenai_base_url = "https://original.example/v1"\n';
    await writeFile(f.paths.configPath, original);
    const integration = service(f.paths);
    await integration.connect({ consent: true, connection: CONNECTION });
    expect(await integration.inspect()).toMatchObject({ chatHistoryTarget: "codex-switcher" });
    const backup = await readFile(f.paths.backupPath, "utf8");
    await integration.connect({
      consent: true,
      connection: { ...CONNECTION, nativeProviderDiagnostic: true },
    });
    expect(await integration.inspect()).toMatchObject({
      managed: true,
      chatHistoryTarget: "openai",
    });
    const native = await readFile(f.paths.configPath, "utf8");
    expect(native).toContain('model_provider = "openai"');
    expect(native).toContain(`openai_base_url = "${CONNECTION.baseUrl}"`);
    await writeFile(f.paths.configPath, `model = "later-setting"\n${native}`);
    await integration.connect({ consent: true, connection: CONNECTION });
    const custom = await readFile(f.paths.configPath, "utf8");
    expect(custom).toContain('model_provider = "codex-switcher"');
    expect(custom).toContain('openai_base_url = "https://original.example/v1"');
    expect(await readFile(f.paths.backupPath, "utf8")).toBe(backup);
    await integration.disconnect();
    expect(await integration.inspect()).toMatchObject({
      code: "not-connected",
      chatHistoryTarget: "openai",
    });
    expect(await readFile(f.paths.configPath, "utf8")).toContain(original);
    expect(await readFile(f.paths.configPath, "utf8")).toContain('model = "later-setting"');
    expect(await readFile(historyPath, "utf8")).toBe(history);
  });

  it("disconnects the native diagnostic binding and detects root base URL drift", async () => {
    const f = await fixture();
    const integration = service(f.paths);
    await integration.connect({
      consent: true,
      connection: { ...CONNECTION, nativeProviderDiagnostic: true },
    });
    const bound = await readFile(f.paths.configPath, "utf8");
    await writeFile(
      f.paths.configPath,
      bound.replace(
        `openai_base_url = "${CONNECTION.baseUrl}"`,
        'openai_base_url = "http://127.0.0.1:9999/v1"',
      ),
    );
    expect(await integration.inspect()).toMatchObject({ code: "configuration-drift" });
    await writeFile(f.paths.configPath, bound);
    await integration.disconnect();
    expect(await exists(f.paths.configPath)).toBe(false);
  });

  it("verifies the router through the dedicated capability header only", async () => {
    const diagnostics: CodexRouterVerificationDiagnostic[] = [];
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: "ok", service: "codex-switcher-router" }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    try {
      await expect(
        new HttpCodexRouterVerifier({
          onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
        }).verify(CONNECTION),
      ).resolves.toBe(true);
      const requestInput = request.mock.calls[0]?.[0];
      expect(requestInput === undefined ? undefined : fetchInputUrl(requestInput)).toBe(
        `${CONNECTION.baseUrl}/health`,
      );
      const headers = new Headers(request.mock.calls[0]?.[1]?.headers);
      expect(headers.get("x-codex-switcher-client-token")).toBe(CONNECTION.bearerToken);
      expect(headers.has("authorization")).toBe(false);
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({
        outcome: "success",
        reason: "verified",
        httpStatus: 200,
      });
      expect(diagnostics[0]?.receivedResponseBytes).toBeTypeOf("number");
    } finally {
      request.mockRestore();
    }
  });

  it("uses the injected HTTP transport without reaching global fetch", async () => {
    const globalRequest = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Router verification must use its injected HTTP transport");
    });
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ status: "ok", service: "codex-switcher-router" }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    const controller = new AbortController();
    try {
      await expect(
        new HttpCodexRouterVerifier({ fetch: request }).verify(CONNECTION, controller.signal),
      ).resolves.toBe(true);
      expect(globalRequest).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(1);
      const [input, init] = request.mock.calls[0] ?? [];
      expect(input === undefined ? undefined : fetchInputUrl(input)).toBe(
        `${CONNECTION.baseUrl}/health`,
      );
      expect(init?.method).toBe("GET");
      expect(init?.signal).toBe(controller.signal);
      expect(init?.redirect).toBeUndefined();
      const headers = new Headers(init?.headers);
      expect(headers.get("x-codex-switcher-client-token")).toBe(CONNECTION.bearerToken);
      expect(headers.has("authorization")).toBe(false);
    } finally {
      globalRequest.mockRestore();
    }
  });

  it("does not couple router verification to the size of the model catalog", async () => {
    const largeCatalog = JSON.stringify({
      object: "list",
      data: [{ id: "model-a", metadata: "x".repeat(96 * 1_024) }],
    });
    const request = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = fetchInputUrl(input);
      if (url.endsWith("/health")) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "ok", service: "codex-switcher-router" }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response(largeCatalog, { status: 200 }));
    });
    try {
      await expect(new HttpCodexRouterVerifier().verify(CONNECTION)).resolves.toBe(true);
      expect(request).toHaveBeenCalledTimes(1);
      const requestInput = request.mock.calls[0]?.[0];
      expect(requestInput === undefined ? undefined : fetchInputUrl(requestInput)).toBe(
        `${CONNECTION.baseUrl}/health`,
      );
    } finally {
      request.mockRestore();
    }
  });

  it("rejects an oversized authenticated health response with a precise diagnostic", async () => {
    const diagnostics: CodexRouterVerificationDiagnostic[] = [];
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("x".repeat(4 * 1_024 + 1), { status: 200 }));
    try {
      await expect(
        new HttpCodexRouterVerifier({
          onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
        }).verify(CONNECTION),
      ).resolves.toBe(false);
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({
        outcome: "failure",
        reason: "response-too-large",
        httpStatus: 200,
      });
    } finally {
      request.mockRestore();
    }
  });

  it("resolves deterministic private integration artifacts on macOS and Windows", () => {
    expect(
      resolveCodexBindingPaths({
        platform: "darwin",
        configPath: "/Users/test/.codex/config.toml",
        applicationDataDirectory: "/Users/test/Library/Application Support/Codex Switcher",
      }),
    ).toEqual({
      configPath: "/Users/test/.codex/config.toml",
      statePath:
        "/Users/test/Library/Application Support/Codex Switcher/integration/binding-state.json",
      backupPath:
        "/Users/test/Library/Application Support/Codex Switcher/integration/config-backup.json",
      leasePath:
        "/Users/test/Library/Application Support/Codex Switcher/integration/configuration-mutation.lock",
      backupDirectory: "/Users/test/Library/Application Support/Codex Switcher/integration/backups",
    });
    expect(
      resolveCodexBindingPaths({
        platform: "win32",
        configPath: "C:\\Users\\test\\.codex\\config.toml",
        applicationDataDirectory: "C:\\Users\\test\\AppData\\Roaming\\Codex Switcher",
      }),
    ).toMatchObject({
      statePath:
        "C:\\Users\\test\\AppData\\Roaming\\Codex Switcher\\integration\\binding-state.json",
      leasePath:
        "C:\\Users\\test\\AppData\\Roaming\\Codex Switcher\\integration\\configuration-mutation.lock",
      backupDirectory: "C:\\Users\\test\\AppData\\Roaming\\Codex Switcher\\integration\\backups",
    });
    expect(() =>
      resolveCodexBindingPaths({
        platform: "darwin",
        configPath: "relative.toml",
        applicationDataDirectory: "/safe/data",
      }),
    ).toThrow("absolute");
  });

  it("writes private backup and state before config, then disconnects byte-for-byte", async () => {
    const { paths } = await fixture();
    const original = [
      'model_provider = "custom"',
      "disable_response_storage = true",
      "",
      "[mcp_servers.local]",
      'command = "local-server"',
      "",
    ].join("\n");
    await atomicWriteFile(paths.configPath, original);
    const writes: string[] = [];
    const integration = service(paths, {
      fileSystem: {
        writeFile: async (target, content, signal) => {
          writes.push(target);
          await atomicWriteFile(target, content, signal === undefined ? {} : { signal });
        },
      },
    });

    const connected = await integration.connect({ consent: true, connection: CONNECTION });
    expect(connected).toMatchObject({
      changed: true,
      status: { code: "connected-and-healthy", restartRequired: true },
    });
    expect(writes.slice(0, 3)).toEqual([paths.backupPath, paths.statePath, paths.configPath]);

    const bound = await readFile(paths.configPath, "utf8");
    expect(bound).toContain('model_provider = "codex-switcher"');
    expect(bound).toContain("disable_response_storage = true");
    expect(bound).toContain("[mcp_servers.local]");
    const stateRaw = await readFile(paths.statePath, "utf8");
    const backupRaw = await readFile(paths.backupPath, "utf8");
    expect(parseCodexBindingState(stateRaw)).not.toBeNull();
    expect(parseCodexBindingBackup(backupRaw)).toMatchObject({ content: original, existed: true });
    expect(stateRaw).not.toContain(CONNECTION.bearerToken);
    if (process.platform !== "win32") {
      expect((await stat(paths.statePath)).mode & 0o777).toBe(0o600);
      expect((await stat(paths.backupPath)).mode & 0o777).toBe(0o600);
      expect((await stat(paths.configPath)).mode & 0o777).toBe(0o600);
    }

    const disconnected = await integration.disconnect();
    expect(disconnected).toMatchObject({
      changed: true,
      status: { code: "not-connected", restartRequired: true },
    });
    expect(await readFile(paths.configPath, "utf8")).toBe(original);
    expect(await exists(paths.statePath)).toBe(false);
    expect(await exists(paths.backupPath)).toBe(false);
  });

  it("removes a config that did not exist before connect", async () => {
    const { paths } = await fixture();
    const integration = service(paths);

    await integration.connect({ consent: true, connection: CONNECTION });
    expect(await exists(paths.configPath)).toBe(true);
    const result = await integration.disconnect();

    expect(await exists(paths.configPath)).toBe(false);
    expect(result.status).toMatchObject({ code: "not-connected", configExists: false });
  });

  it("verifies the managed router and reports stopped or healthy without exposing its value", async () => {
    const { paths } = await fixture();
    const verify = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const integration = service(paths, { verifier: { verify } });
    await integration.connect({ consent: true, connection: CONNECTION });

    await expect(integration.inspect()).resolves.toMatchObject({
      code: "connected-router-stopped",
      router: "not-checked",
    });
    await expect(
      integration.verify({ bearerToken: CONNECTION.bearerToken }),
    ).resolves.toMatchObject({ code: "connected-router-stopped", router: "unreachable" });
    expect(verify).toHaveBeenLastCalledWith(CONNECTION, undefined);
    expect(JSON.stringify(await integration.inspect())).not.toContain(CONNECTION.bearerToken);
  });

  it("leaves every file untouched when router verification fails", async () => {
    const { paths } = await fixture();
    const original = 'model_provider = "openai"\n';
    await atomicWriteFile(paths.configPath, original);

    await expect(
      service(paths, { healthy: false }).connect({ consent: true, connection: CONNECTION }),
    ).rejects.toMatchObject({ code: "router-unavailable" });
    expect(await readFile(paths.configPath, "utf8")).toBe(original);
    expect(await exists(paths.statePath)).toBe(false);
    expect(await exists(paths.backupPath)).toBe(false);
  });

  it("requires explicit consent before acquiring a mutation lease", async () => {
    const { paths } = await fixture();
    const integration = service(paths);
    await expect(
      integration.connect({ consent: false as never, connection: CONNECTION }),
    ).rejects.toBeInstanceOf(CodexIntegrationError);
    expect(await exists(paths.leasePath)).toBe(false);
    expect(await exists(paths.configPath)).toBe(false);
  });

  it("rolls back backup and state exactly when config replacement fails", async () => {
    const { paths } = await fixture();
    const original = 'model_provider = "openai"\n';
    await atomicWriteFile(paths.configPath, original);
    let failConfigOnce = true;
    const integration = service(paths, {
      fileSystem: {
        writeFile: async (target, content, signal) => {
          if (target === paths.configPath && failConfigOnce) {
            failConfigOnce = false;
            throw Object.assign(new Error("busy"), { code: "EBUSY" });
          }
          await atomicWriteFile(target, content, signal === undefined ? {} : { signal });
        },
      },
    });

    await expect(integration.connect({ consent: true, connection: CONNECTION })).rejects.toThrow(
      "busy",
    );
    expect(await readFile(paths.configPath, "utf8")).toBe(original);
    expect(await exists(paths.statePath)).toBe(false);
    expect(await exists(paths.backupPath)).toBe(false);
  });

  it("fails a plan/apply conflict closed and preserves both the external edit and prior artifacts", async () => {
    const { paths } = await fixture();
    const original = 'model_provider = "openai"\n';
    const externallyEdited = `${original}model = "gpt-5.6"\n`;
    await atomicWriteFile(paths.configPath, original);
    let editInjected = false;
    const integration = service(paths, {
      fileSystem: {
        writeFile: async (target, content, signal) => {
          await atomicWriteFile(target, content, signal === undefined ? {} : { signal });
          if (target === paths.statePath && !editInjected) {
            editInjected = true;
            await writeFile(paths.configPath, externallyEdited, "utf8");
          }
        },
      },
    });

    await expect(
      integration.connect({ consent: true, connection: CONNECTION }),
    ).rejects.toMatchObject({ code: "configuration-conflict" });
    expect(await readFile(paths.configPath, "utf8")).toBe(externallyEdited);
    expect(await exists(paths.statePath)).toBe(false);
    expect(await exists(paths.backupPath)).toBe(false);
  });

  it("preserves unrelated edits made while connected during disconnect", async () => {
    const { paths } = await fixture();
    const original = 'model_provider = "openai"\n[profiles.default]\nmodel = "gpt-5.4"\n';
    await atomicWriteFile(paths.configPath, original);
    const integration = service(paths);
    await integration.connect({ consent: true, connection: CONNECTION });

    const bound = await readFile(paths.configPath, "utf8");
    await writeFile(
      paths.configPath,
      `${bound}\n[profiles.user-edit]\nmodel = "gpt-5.6"\n`,
      "utf8",
    );
    await expect(integration.inspect()).resolves.toMatchObject({
      code: "connected-router-stopped",
      managed: true,
      bound: true,
    });
    await integration.disconnect();

    const restored = await readFile(paths.configPath, "utf8");
    expect(restored).toContain('model_provider = "openai"');
    expect(restored).toContain("[profiles.default]");
    expect(restored).toContain("[profiles.user-edit]");
    expect(restored).not.toContain("codex-switcher");
  });

  it("detects edits to the owned provider while ignoring unrelated Codex edits", async () => {
    const { paths } = await fixture();
    await atomicWriteFile(paths.configPath, 'model_provider = "openai"\n');
    const integration = service(paths);
    await integration.connect({ consent: true, connection: CONNECTION });

    const bound = await readFile(paths.configPath, "utf8");
    const unrelatedEdit = `${bound}\n[profiles.user-edit]\nmodel = "gpt-5.6"\n`;
    await writeFile(paths.configPath, unrelatedEdit, "utf8");
    await expect(integration.inspect()).resolves.toMatchObject({
      code: "connected-router-stopped",
    });

    await writeFile(
      paths.configPath,
      unrelatedEdit.replace("requires_openai_auth = true", "requires_openai_auth = false"),
      "utf8",
    );
    await expect(integration.inspect()).resolves.toMatchObject({
      code: "configuration-drift",
    });
  });

  it("repairs a full unmanaged bind without a backup while preserving unrelated tables", async () => {
    const { paths } = await fixture();
    const unmanaged = createBoundCodexConfig(
      '[mcp_servers.local]\ncommand = "server"\n',
      CONNECTION,
    );
    await atomicWriteFile(paths.configPath, unmanaged);
    const integration = service(paths);

    await expect(integration.inspect()).resolves.toMatchObject({
      code: "bound-but-unmanaged",
      bound: true,
      managed: false,
    });
    const repaired = await integration.repair();
    const restored = await readFile(paths.configPath, "utf8");

    expect(repaired.status.code).toBe("not-connected");
    expect(restored).toContain('model_provider = "openai"');
    expect(restored).toContain("[mcp_servers.local]");
    expect(restored).not.toContain("codex-switcher");
  });

  it("distinguishes half-orphan artifacts from a fully unmanaged bind", async () => {
    const { paths } = await fixture();
    await atomicWriteFile(paths.configPath, createBoundCodexConfig("", CONNECTION));
    await atomicWriteFile(
      paths.backupPath,
      `${JSON.stringify({
        version: 1,
        configPath: paths.configPath,
        existed: false,
        content: "",
        contentHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        createdAt: 1_784_677_200_000,
      })}\n`,
    );
    const integration = service(paths);

    await expect(integration.inspect()).resolves.toMatchObject({
      code: "repair-required",
      bound: true,
      managed: false,
    });
  });

  it("refuses to connect over an unmanaged bind without changing it", async () => {
    const { paths } = await fixture();
    const unmanaged = createBoundCodexConfig('[profiles.default]\nmodel = "gpt-5.4"\n', CONNECTION);
    await atomicWriteFile(paths.configPath, unmanaged);
    const verifier = { verify: vi.fn().mockResolvedValue(true) };
    const integration = service(paths, { verifier });

    await expect(
      integration.connect({ consent: true, connection: CONNECTION }),
    ).rejects.toMatchObject({ code: "repair-required" });
    expect(await readFile(paths.configPath, "utf8")).toBe(unmanaged);
    expect(await exists(paths.statePath)).toBe(false);
    expect(await exists(paths.backupPath)).toBe(false);
  });

  it("preserves corrupt artifacts and reports repair-required instead of inventing state", async () => {
    const { paths } = await fixture();
    await atomicWriteFile(paths.configPath, createBoundCodexConfig("", CONNECTION));
    await atomicWriteFile(paths.statePath, "{corrupt");
    const integration = service(paths);

    await expect(integration.inspect()).resolves.toMatchObject({ code: "repair-required" });
    await expect(integration.repair()).rejects.toMatchObject({ code: "invalid-artifact" });
    expect(await readFile(paths.statePath, "utf8")).toBe("{corrupt");
  });

  it("keeps the original backup across repeated idempotent connect calls", async () => {
    const { paths } = await fixture();
    const original = 'model_provider = "openai"\n';
    await atomicWriteFile(paths.configPath, original);
    const integration = service(paths);

    await integration.connect({ consent: true, connection: CONNECTION });
    const backupBefore = await readFile(paths.backupPath, "utf8");
    const second = await integration.connect({ consent: true, connection: CONNECTION });

    expect(second.changed).toBe(false);
    expect(await readFile(paths.backupPath, "utf8")).toBe(backupBefore);
    expect(parseCodexBindingBackup(backupBefore)?.content).toBe(original);
  });

  it("upgrades a legacy managed provider without replacing its original backup", async () => {
    const { paths } = await fixture();
    const original = 'model_provider = "openai"\n';
    await atomicWriteFile(paths.configPath, original);
    const integration = service(paths);
    await integration.connect({ consent: true, connection: CONNECTION });
    const backupBefore = await readFile(paths.backupPath, "utf8");
    const current = await readFile(paths.configPath, "utf8");
    const legacy = current
      .replace('name = "OpenAI"', 'name = "Codex Switcher"')
      .replace("requires_openai_auth = true", "requires_openai_auth = false")
      .replace(
        [
          "",
          "[model_providers.codex-switcher.http_headers]",
          'x-codex-switcher-client-token = "local-router-client-value"',
        ].join("\n"),
        '\nexperimental_bearer_token = "local-router-client-value"',
      );
    const state = JSON.parse(await readFile(paths.statePath, "utf8")) as Record<string, unknown>;
    state["boundConfigHash"] = createHash("sha256").update(legacy).digest("hex");
    await atomicWriteFile(paths.configPath, legacy);
    await atomicWriteFile(paths.statePath, `${JSON.stringify(state)}\n`);

    const upgraded = await integration.connect({ consent: true, connection: CONNECTION });
    const config = await readFile(paths.configPath, "utf8");

    expect(upgraded.changed).toBe(true);
    expect(config).toContain("requires_openai_auth = true");
    expect(config).toContain('x-codex-switcher-client-token = "local-router-client-value"');
    expect(config).not.toContain("experimental_bearer_token");
    expect(await readFile(paths.backupPath, "utf8")).toBe(backupBefore);
    expect(parseCodexBindingBackup(backupBefore)?.content).toBe(original);
  });

  it("keeps a bounded timestamped backup history across connection cycles", async () => {
    const { paths } = await fixture();
    const backupDirectory = paths.backupDirectory ?? "";
    let id = 0;
    const integration = service(paths, {
      backupRotation: new CodexBackupRotation({
        directory: backupDirectory,
        maxEntries: 3,
        randomId: () => `cycle-${String(++id).padStart(4, "0")}`,
      }),
    });

    for (let cycle = 1; cycle <= 5; cycle += 1) {
      await atomicWriteFile(
        paths.configPath,
        `model_provider = "openai" # cycle ${String(cycle)}\n`,
      );
      await integration.connect({ consent: true, connection: CONNECTION });
      await integration.disconnect();
    }

    const files = (await readdir(backupDirectory)).sort();
    expect(files).toEqual([
      "codex-config-1784677200000-cycle-0003.json",
      "codex-config-1784677200000-cycle-0004.json",
      "codex-config-1784677200000-cycle-0005.json",
    ]);
    await expect(readFile(join(backupDirectory, files[2] ?? ""), "utf8")).resolves.toContain(
      "cycle 5",
    );
  });

  it("rejects tampered backup content and mismatched artifact paths", async () => {
    const { root, paths } = await fixture();
    const integration = service(paths);
    await integration.connect({ consent: true, connection: CONNECTION });

    const raw = JSON.parse(await readFile(paths.backupPath, "utf8")) as Record<string, unknown>;
    raw["content"] = "tampered";
    await writeFile(paths.backupPath, `${JSON.stringify(raw)}\n`, "utf8");
    await expect(integration.inspect()).resolves.toMatchObject({ code: "repair-required" });
    await expect(integration.disconnect()).rejects.toMatchObject({ code: "invalid-artifact" });

    expect(() =>
      service({
        ...paths,
        statePath: join(root, "same.json"),
        backupPath: join(root, "same.json"),
      }),
    ).toThrow("distinct");
  });
});
