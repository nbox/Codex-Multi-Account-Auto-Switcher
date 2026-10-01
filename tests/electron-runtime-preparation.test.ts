import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  inspectElectronInstallation,
  prepareElectronRuntime,
} from "../scripts/prepare-electron-runtime.mjs";

const directories: string[] = [];
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "switcher-electron-preparation-"));
  directories.push(root);
  const desktop = path.join(root, "apps/desktop");
  const electron = path.join(desktop, "node_modules/electron");
  mkdirSync(electron, { recursive: true });
  writeFileSync(
    path.join(desktop, "package.json"),
    JSON.stringify({ devDependencies: { electron: "42.11.10" } }),
  );
  writeFileSync(
    path.join(electron, "package.json"),
    JSON.stringify({
      name: "electron",
      version: "42.11.10",
      bin: { "install-electron": "install.js" },
    }),
  );
  writeFileSync(path.join(electron, "install.js"), "// synthetic installer; never executed\n");
  return { root, electron };
}
function complete(electron: string, platform: NodeJS.Platform, version = "42.11.10") {
  const executable =
    platform === "darwin"
      ? "Electron.app/Contents/MacOS/Electron"
      : platform === "win32"
        ? "electron.exe"
        : "electron";
  mkdirSync(path.dirname(path.join(electron, "dist", executable)), { recursive: true });
  writeFileSync(path.join(electron, "dist", executable), "synthetic executable; never launched");
  writeFileSync(path.join(electron, "dist/version"), version);
  writeFileSync(path.join(electron, "path.txt"), executable);
}
const success = {
  status: 0,
  signal: null,
  pid: 0,
  output: [],
  stdout: Buffer.alloc(0),
  stderr: Buffer.alloc(0),
} as const;
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("explicit pinned Electron runtime preparation", () => {
  it.each(["win32", "darwin", "linux"] as const)(
    "prepares a fresh %s runtime before path.txt consumers",
    (platform) => {
      const { root, electron } = fixture();
      expect(inspectElectronInstallation({ workspaceRoot: root, platform }).ready).toBe(false);
      const spawn = vi.fn(() => {
        complete(electron, platform);
        return { ...success, output: [] };
      });
      expect(
        prepareElectronRuntime({ workspaceRoot: root, platform, environment: {}, spawn }).ready,
      ).toBe(true);
      expect(spawn).toHaveBeenCalledExactlyOnceWith(
        process.execPath,
        [path.join(realpathSync(electron), "install.js")],
        expect.objectContaining({ cwd: root }),
      );
    },
  );
  it("does not download or launch an already prepared runtime", () => {
    const { root, electron } = fixture();
    complete(electron, "win32");
    const spawn = vi.fn();
    expect(
      prepareElectronRuntime({ workspaceRoot: root, platform: "win32", environment: {}, spawn })
        .version,
    ).toBe("42.11.10");
    expect(spawn).not.toHaveBeenCalled();
  });
  it("rejects mismatched package pins without calling an installer", () => {
    const { root, electron } = fixture();
    writeFileSync(
      path.join(electron, "package.json"),
      JSON.stringify({ name: "electron", version: "41.10.3" }),
    );
    const spawn = vi.fn();
    expect(() => prepareElectronRuntime({ workspaceRoot: root, environment: {}, spawn })).toThrow(
      /frozen install/u,
    );
    expect(spawn).not.toHaveBeenCalled();
  });
  it("repairs a stale binary but verifies the installer result", () => {
    const { root, electron } = fixture();
    complete(electron, "win32", "41.10.3");
    const spawn = vi.fn(() => ({ ...success, output: [] }));
    expect(() =>
      prepareElectronRuntime({ workspaceRoot: root, platform: "win32", environment: {}, spawn }),
    ).toThrow(/after installation/u);
    expect(spawn).toHaveBeenCalledOnce();
  });
  it("fails closed on download failure or missing installed executable", () => {
    const { root } = fixture();
    expect(() =>
      prepareElectronRuntime({
        workspaceRoot: root,
        environment: {},
        spawn: () => ({ ...success, output: [], status: 1 }),
      }),
    ).toThrow(/download failed/u);
    expect(() =>
      prepareElectronRuntime({
        workspaceRoot: root,
        environment: {},
        spawn: () => ({ ...success, output: [] }),
      }),
    ).toThrow(/after installation/u);
  });
  it("rejects binary location/target overrides", () => {
    const { root } = fixture();
    for (const environment of [
      { ELECTRON_OVERRIDE_DIST_PATH: "/synthetic" },
      { ELECTRON_INSTALL_PLATFORM: "other" },
      { ELECTRON_INSTALL_ARCH: "other" },
    ]) {
      expect(() => prepareElectronRuntime({ workspaceRoot: root, environment })).toThrow(
        /overrides/u,
      );
    }
  });
  it("prepares the runtime after every normal workspace install, including CI", () => {
    const manifest = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(manifest.scripts["postinstall"]).toBe("node scripts/prepare-electron-runtime.mjs");
    expect(manifest.scripts["runtime:prepare"]).toBe(manifest.scripts["postinstall"]);
  });
});
