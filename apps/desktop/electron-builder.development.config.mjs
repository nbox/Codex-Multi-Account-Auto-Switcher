import productionConfig from "./electron-builder.config.mjs";

const developmentArchitecture = process.arch === "arm64" ? "arm64" : "x64";

export default {
  ...productionConfig,
  appId: "com.codexswitcher.desktop.development",
  electronDist: "node_modules/electron/dist",
  productName: "Codex Switcher",
  directories: {
    ...productionConfig.directories,
    output: "../../temp/development-package",
  },
  mac: {
    ...productionConfig.mac,
    executableName: "Codex Switcher",
    target: [{ target: "dir", arch: [developmentArchitecture] }],
  },
};
