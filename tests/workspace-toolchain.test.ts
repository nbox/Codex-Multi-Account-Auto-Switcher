import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  createWorkspaceInstallArguments,
  createPnpmShim,
  createToolchainEnvironment,
  nodeVersionSatisfiesEngine,
  resolveCorepackExecutable,
  resolvePinnedPnpmCommand,
} from "../scripts/workspace-toolchain.mjs";

describe("workspace toolchain", () => {
  it("makes dependency installation non-interactive when pnpm needs to recreate modules", () => {
    expect(createWorkspaceInstallArguments()).toEqual([
      "install",
      "--frozen-lockfile",
      "--config.confirmModulesPurge=false",
    ]);
  });

  it("accepts only the Node.js range pinned by the workspace", () => {
    expect(nodeVersionSatisfiesEngine("22.20.0", ">=22.20.0 <23")).toBe(true);
    expect(nodeVersionSatisfiesEngine("22.23.1", ">=22.20.0 <23")).toBe(true);
    expect(nodeVersionSatisfiesEngine("22.19.9", ">=22.20.0 <23")).toBe(false);
    expect(nodeVersionSatisfiesEngine("23.0.0", ">=22.20.0 <23")).toBe(false);
    expect(nodeVersionSatisfiesEngine("invalid", ">=22.20.0 <23")).toBe(false);
  });

  it("uses Corepack from the same Node.js installation on every platform", () => {
    expect(resolveCorepackExecutable("/opt/node/bin/node", "darwin")).toBe(
      "/opt/node/bin/corepack",
    );
    expect(resolveCorepackExecutable("C:\\Node\\node.exe", "win32")).toBe("C:\\Node\\corepack.cmd");
  });

  it("uses Node to run the bundled Corepack script on Windows, with literal arguments", () => {
    const node = "C:\\Program Files\\nodejs\\node.exe";
    const args = ["install", "--frozen-lockfile", "--dir", "C:\\Project & Tests"];
    expect(resolvePinnedPnpmCommand(node, "win32", args)).toEqual([
      node,
      ["C:\\Program Files\\nodejs\\node_modules\\corepack\\dist\\corepack.js", "pnpm", ...args],
    ]);
    expect(resolvePinnedPnpmCommand("/opt/node/bin/node", "linux", args)).toEqual([
      "/opt/node/bin/corepack",
      ["pnpm", ...args],
    ]);
  });

  it("places the active Node.js installation first and disables latest-version fallback", () => {
    expect(
      createToolchainEnvironment({
        environment: { PATH: "/old-node/bin:/usr/bin" },
        nodeExecutable: "/active-node/bin/node",
        platform: "darwin",
      }),
    ).toMatchObject({
      COREPACK_DEFAULT_TO_LATEST: "0",
      PATH: ["/active-node/bin", "/old-node/bin", "/usr/bin"].join(path.delimiter),
    });

    expect(
      createToolchainEnvironment({
        environment: { Path: "C:\\OldNode;C:\\Windows" },
        nodeExecutable: "C:\\Node\\node.exe",
        platform: "win32",
      }),
    ).toMatchObject({
      COREPACK_DEFAULT_TO_LATEST: "0",
      Path: "C:\\Node;C:\\OldNode;C:\\Windows",
    });
  });

  it("creates temporary pnpm shims for third-party build tools", () => {
    const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), "switcher-toolchain-test-"));
    try {
      const unixDirectory = path.join(temporaryDirectory, "unix");
      const unixShim = createPnpmShim({
        corepackExecutable: "/active-node/bin/corepack",
        directory: unixDirectory,
        platform: "darwin",
      });
      expect(readFileSync(unixShim, "utf8")).toContain(
        'spawnSync("/active-node/bin/corepack", ["pnpm"',
      );

      const windowsDirectory = path.join(temporaryDirectory, "windows");
      const windowsShim = createPnpmShim({
        corepackExecutable: "C:\\Node\\corepack.cmd",
        directory: windowsDirectory,
        platform: "win32",
      });
      expect(readFileSync(windowsShim, "utf8")).toBe('@"C:\\Node\\corepack.cmd" pnpm %*\r\n');
    } finally {
      rmSync(temporaryDirectory, { force: true, recursive: true });
    }
  });
});
