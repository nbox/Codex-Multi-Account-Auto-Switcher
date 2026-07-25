import { build } from "esbuild";

await build({
  bundle: true,
  entryPoints: ["src/preload/index.ts"],
  external: ["electron"],
  format: "cjs",
  logLevel: "info",
  outfile: "dist/preload/index.cjs",
  platform: "node",
  sourcemap: true,
  target: "node22",
});
