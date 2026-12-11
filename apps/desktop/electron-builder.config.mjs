import { readFile } from "node:fs/promises";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "../..");
const releaseMetadata = JSON.parse(
  await readFile(path.join(projectRoot, "release-metadata.json"), "utf8"),
);

if (releaseMetadata.distribution?.unsigned !== true) {
  throw new Error("Desktop packaging requires unsigned distribution metadata");
}
if (releaseMetadata.distribution?.automaticUpdater !== false) {
  throw new Error("Desktop packaging does not permit an automatic updater");
}

const { product, artifacts } = releaseMetadata;
const macIcon = "build/icon.icns";
const windowsIcon = "build/icon.ico";
const macosArtifactName = artifacts.macosArm64Dmg.replace("arm64", "${arch}");
if (
  macosArtifactName.replace("${arch}", "arm64") !== artifacts.macosArm64Dmg ||
  macosArtifactName.replace("${arch}", "x64") !== artifacts.macosX64Dmg
) {
  throw new Error("macOS artifact templates must differ only by architecture");
}

export default {
  appId: product.applicationId,
  productName: product.productName,
  asar: true,
  protocols: [
    {
      name: "Codex Switcher",
      schemes: ["codex-switcher"],
    },
  ],
  compression: "normal",
  afterPack: "scripts/after-pack.cjs",
  directories: {
    output: "../../release",
  },
  files: ["dist/main/**/*", "dist/preload/**/*", "dist/renderer/**/*", "main.cjs", "package.json"],
  extraResources: [
    {
      from: "build/licenses",
      to: "licenses",
      filter: ["**/*", "!.codex-switcher-licenses"],
    },
    {
      from: "../../release-metadata.json",
      to: "release-metadata.json",
    },
    {
      from: "build/codex-routerctl",
      to: "codex-routerctl",
      filter: ["codex-routerctl", "codex-routerctl.cmd", "codex-routerctl.mjs"],
    },
  ],
  mac: {
    category: "public.app-category.developer-tools",
    executableName: product.bundleName,
    icon: macIcon,
    hardenedRuntime: false,
    identity: null,
    target: [{ target: "dmg", arch: ["arm64", "x64"] }],
    artifactName: macosArtifactName,
  },
  dmg: {
    icon: macIcon,
    title: "Install Codex Switcher ${shortVersion}${arch}",
    background: "build/dmg-background.png",
    contents: [
      { x: 138, y: 195, type: "file" },
      { x: 422, y: 195, type: "link", path: "/Applications" },
      {
        x: 280,
        y: 258,
        type: "file",
        path: path.join(import.meta.dirname, "build", "First Launch Help.webloc"),
      },
    ],
    iconSize: 64,
    writeUpdateInfo: false,
  },
  win: {
    executableName: product.executableName,
    icon: windowsIcon,
    target: [{ target: "nsis", arch: ["x64"] }],
    artifactName: artifacts.windowsX64Installer,
  },
  nsis: {
    installerIcon: windowsIcon,
    uninstallerIcon: windowsIcon,
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    perMachine: false,
    differentialPackage: false,
    packElevateHelper: false,
    deleteAppDataOnUninstall: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: product.productName,
  },
  publish: null,
};
