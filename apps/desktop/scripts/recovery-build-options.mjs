import path from "node:path";

export function recoveryBuildOptions(workspaceRoot, outfile) {
  return {
    absWorkingDir: workspaceRoot,
    alias: Object.fromEntries(
      ["codex-integration", "core", "diagnostics", "platform-node"].map((name) => [
        `@codex-switcher/${name}`,
        path.join(workspaceRoot, "packages", name, "src/index.ts"),
      ]),
    ),
    bundle: true,
    entryPoints: ["tools/codex-routerctl/src/index.ts"],
    format: "esm",
    logLevel: "info",
    outfile,
    platform: "node",
    target: "node22",
  };
}
