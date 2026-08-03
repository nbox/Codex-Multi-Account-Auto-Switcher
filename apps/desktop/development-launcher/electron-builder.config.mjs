import path from "node:path";

const electronDist = process.env.CODEX_SWITCHER_DEVELOPMENT_ELECTRON_DIST;
const electronVersion = process.env.CODEX_SWITCHER_DEVELOPMENT_ELECTRON_VERSION;
const output = process.env.CODEX_SWITCHER_DEVELOPMENT_LAUNCHER_OUTPUT;
if (!electronDist || !path.isAbsolute(electronDist)) {
  throw new Error("CODEX_SWITCHER_DEVELOPMENT_ELECTRON_DIST must be an absolute path");
}
if (!electronVersion) {
  throw new Error("CODEX_SWITCHER_DEVELOPMENT_ELECTRON_VERSION is required");
}
if (!output || !path.isAbsolute(output)) {
  throw new Error("CODEX_SWITCHER_DEVELOPMENT_LAUNCHER_OUTPUT must be an absolute path");
}

export default {
  appId: "com.codexswitcher.desktop.development.launcher",
  productName: "Codex Switcher",
  electronDist,
  electronVersion,
  asar: true,
  protocols: [{ name: "Codex Switcher", schemes: ["codex-switcher"] }],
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
