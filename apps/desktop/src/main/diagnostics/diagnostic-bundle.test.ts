import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createDiagnosticBundle,
  createDiagnosticPreview,
  type DiagnosticSnapshotInput,
} from "./diagnostic-bundle.js";
import { DiagnosticExportError, exportDiagnosticPreview } from "./diagnostic-export.js";

const FIXTURE_ACCESS_TOKEN = "access-token-diagnostics-fixture";
const FIXTURE_REFRESH_TOKEN = "refresh-token-diagnostics-fixture";
const FIXTURE_HOME = "/Users/private-user";
const temporaryDirectories: string[] = [];

function fixtureInput(): DiagnosticSnapshotInput {
  return {
    generatedAt: "2026-07-21T00:00:00.000Z",
    applicationVersion: "0.1.0",
    homeDirectory: FIXTURE_HOME,
    system: { platform: "darwin", architecture: "arm64", release: "26.5.2" },
    router: { state: "running", port: 42_195 },
    storage: {
      databaseState: "ready",
      vaultState: "ready",
      databaseSchemaVersion: 4,
      vaultSchemaVersion: 1,
    },
    operations: {
      lastTokenRefreshCode: "TOKEN_REFRESH_OK",
      lastQuotaProbeCode: "QUOTA_OK",
      lastIntegrationVerificationCode: "NOT_RUN",
      lastIntegrationMutationCode: "history-operation-failed:backup:insufficient-storage",
    },
    compatibility: {
      profileVersion: "1",
      mode: "compatibility",
      features: { quotaProbes: false, webSocketResponses: false },
      clients: [{ kind: "cli", version: "0.145.0", status: "verified" }],
    },
    configuration: {
      state: "inspected",
      topLevelKeys: ["model", "mcp_servers", "model_providers"],
      providerIds: ["codex-switcher"],
    },
    recentErrors: [
      {
        occurredAt: "2026-07-21T00:00:00.000Z",
        code: "UPSTREAM_ERROR",
        message: `Bearer ${FIXTURE_ACCESS_TOKEN} at ${FIXTURE_HOME}/Library/state.json`,
      },
    ],
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("diagnostic bundle", () => {
  it("projects only the fixed secret-free allowlist and masks sensitive values", () => {
    const input = fixtureInput() as DiagnosticSnapshotInput & {
      accessToken: string;
      storage: DiagnosticSnapshotInput["storage"] & { refreshToken: string };
    };
    input.accessToken = FIXTURE_ACCESS_TOKEN;
    input.storage = { ...input.storage, refreshToken: FIXTURE_REFRESH_TOKEN };

    const serialized = JSON.stringify(createDiagnosticBundle(input));

    expect(serialized).not.toContain(FIXTURE_ACCESS_TOKEN);
    expect(serialized).not.toContain(FIXTURE_REFRESH_TOKEN);
    expect(serialized).not.toContain(FIXTURE_HOME);
    expect(serialized).toContain("<home>/Library/state.json");
    expect(serialized).toContain('"mode":"compatibility"');
    expect(serialized).toContain('"webSocketResponses":false');
    expect(serialized).toContain('"lastIntegrationMutationCode"');
    expect(Object.keys(JSON.parse(serialized) as object)).toEqual([
      "formatVersion",
      "generatedAt",
      "application",
      "system",
      "router",
      "storage",
      "operations",
      "compatibility",
      "configuration",
      "recentErrors",
      "requests",
    ]);
  });

  it("creates a stable preview without writing a file", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-diagnostics-"));
    temporaryDirectories.push(directory);
    const target = path.join(directory, "diagnostics.json");

    const preview = createDiagnosticPreview(fixtureInput());

    expect(preview.byteLength).toBe(Buffer.byteLength(preview.json, "utf8"));
    expect(preview.json.endsWith("\n")).toBe(true);
    await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("exports the exact preview atomically with private POSIX permissions", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codex-switcher-diagnostics-"));
    temporaryDirectories.push(directory);
    const target = path.join(directory, "diagnostics.json");
    const preview = createDiagnosticPreview(fixtureInput());

    const result = await exportDiagnosticPreview(target, preview, { platform: "darwin" });

    expect(await readFile(target, "utf8")).toBe(preview.json);
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect(result).toEqual({
      target,
      byteLength: preview.byteLength,
      generatedAt: "2026-07-21T00:00:00.000Z",
    });
  });

  it("fails explicitly for invalid targets and write failures", async () => {
    const preview = createDiagnosticPreview(fixtureInput());
    await expect(exportDiagnosticPreview("diagnostics.txt", preview)).rejects.toMatchObject({
      code: "INVALID_TARGET",
    });
    await expect(
      exportDiagnosticPreview("/diagnostics.json", preview, {
        fileSystem: {
          mkdir: () => Promise.reject(new Error("blocked")),
        },
      }),
    ).rejects.toBeInstanceOf(DiagnosticExportError);
  });
});
