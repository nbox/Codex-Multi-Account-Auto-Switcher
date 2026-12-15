import path from "node:path";

const electronVersion = process.env.CODEX_SWITCHER_DEVELOPMENT_ELECTRON_VERSION;
const output = process.env.CODEX_SWITCHER_DEVELOPMENT_LAUNCHER_OUTPUT;
if (!electronVersion) {
  throw new Error("CODEX_SWITCHER_DEVELOPMENT_ELECTRON_VERSION is required");
}
if (!output || !path.isAbsolute(output)) {
  throw new Error("CODEX_SWITCHER_DEVELOPMENT_LAUNCHER_OUTPUT must be an absolute path");
}

export default {
  appId: "com.codexswitcher.desktop.development.launcher",
  productName: "Codex Switcher",
  electronVersion,
  asar: true,
  npmRebuild: false,
  protocols: [{ name: "Codex Switcher Development", schemes: ["codex-switcher-dev"] }],
  afterPack: path.resolve(import.meta.dirname, "../scripts/after-pack.cjs"),
  directories: { output },
  files: ["main.cjs", "package.json"],
  extraResources: [
    {
      from: path.resolve(import.meta.dirname, "development-runtime.json"),
      to: "development-runtime.json",
    },
  ],
  mac: {
    category: "public.app-category.developer-tools",
    executableName: "Codex Switcher",
    icon: path.resolve(import.meta.dirname, "../build/icon.icns"),
    hardenedRuntime: false,
    identity: null,
    target: [{ target: "dir", arch: [process.arch === "arm64" ? "arm64" : "x64"] }],
  },
  publish: null,
};
