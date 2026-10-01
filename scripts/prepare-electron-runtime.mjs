import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const EXECUTABLES = {
  darwin: "Electron.app/Contents/MacOS/Electron",
  linux: "electron",
  win32: "electron.exe",
};

export function inspectElectronInstallation({ workspaceRoot, platform = process.platform }) {
  const desktopManifestPath = path.join(workspaceRoot, "apps/desktop/package.json");
  const declared = JSON.parse(readFileSync(desktopManifestPath, "utf8")).devDependencies?.electron;
  if (typeof declared !== "string" || !/^\d+\.\d+\.\d+$/u.test(declared)) {
    throw new Error("Electron must have an exact version pin before preparing its runtime");
  }
  const require = createRequire(desktopManifestPath);
  const packagePath = require.resolve("electron/package.json");
  const manifest = JSON.parse(readFileSync(packagePath, "utf8"));
  if (manifest.name !== "electron" || manifest.version !== declared) {
    throw new Error("Installed Electron package does not match its pin; run a frozen install");
  }
  if (manifest.bin?.["install-electron"] !== "install.js") {
    throw new Error("Installed Electron package has no supported explicit runtime installer");
  }
  const relativeExecutable = EXECUTABLES[platform];
  if (relativeExecutable === undefined)
    throw new Error(`Unsupported Electron platform: ${platform}`);
  const directory = path.dirname(packagePath);
  const installerPath = path.join(directory, "install.js");
  if (!existsSync(installerPath)) throw new Error("Electron runtime installer is missing");
  const versionPath = path.join(directory, "dist/version");
  const executablePath = path.join(directory, "dist", relativeExecutable);
  const pathFile = path.join(directory, "path.txt");
  const ready =
    existsSync(versionPath) &&
    readFileSync(versionPath, "utf8").trim().replace(/^v/u, "") === declared &&
    existsSync(pathFile) &&
    readFileSync(pathFile, "utf8").trim() === relativeExecutable &&
    existsSync(executablePath);
  return { version: declared, installerPath, executablePath, ready };
}

export function prepareElectronRuntime({
  workspaceRoot,
  environment = process.env,
  nodeExecutable = process.execPath,
  platform = process.platform,
  architecture = process.arch,
  spawn = spawnSync,
}) {
  if (
    environment.ELECTRON_OVERRIDE_DIST_PATH !== undefined ||
    [environment.ELECTRON_INSTALL_PLATFORM, environment.npm_config_platform].some(
      (value) => value !== undefined && value !== platform,
    ) ||
    [environment.ELECTRON_INSTALL_ARCH, environment.npm_config_arch].some(
      (value) => value !== undefined && value !== architecture,
    )
  ) {
    throw new Error(
      "Prepare the pinned native Electron runtime without binary path/target overrides",
    );
  }
  let installation = inspectElectronInstallation({ workspaceRoot, platform });
  if (!installation.ready) {
    const result = spawn(nodeExecutable, [installation.installerPath], {
      cwd: workspaceRoot,
      env: environment,
      stdio: "inherit",
      timeout: 300_000,
    });
    if (result.error !== undefined || result.signal !== null || result.status !== 0) {
      throw new Error(
        "Electron runtime download failed; retry npm run runtime:prepare before building",
      );
    }
    installation = inspectElectronInstallation({ workspaceRoot, platform });
  }
  if (!installation.ready) {
    throw new Error("Electron runtime is missing or does not match its pin after installation");
  }
  return installation;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const installation = prepareElectronRuntime({
    workspaceRoot: path.resolve(import.meta.dirname, ".."),
  });
  process.stdout.write(`Pinned Electron runtime is ready (${installation.version}).\n`);
}
