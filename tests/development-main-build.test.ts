import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

it("emits the local statistics worker beside the bundled development entry without running the app", async () => {
  // Do not import a build script in a test: its side effects could replace the
  // artifacts used by a running development app. Actual builds run in a copy.
  const source = await readFile(
    new URL("../apps/desktop/scripts/build-development-main.mjs", import.meta.url),
    "utf8",
  );
  expect(source).toContain('index: "apps/desktop/src/main/index.ts"');
  expect(source).toContain(
    '"usage-summary-read-worker": "apps/desktop/src/main/usage/usage-summary-read-worker.ts"',
  );
  expect(source).toContain('"development-runtime", "main"');
  expect(source).toContain("outdir: outputDirectory");
  expect(source).not.toContain("outfile:");
  expect(source).toContain("bundle: true");
  expect(source).toContain('external: ["electron"]');
});

it("stamps only safe compile-time revision metadata into both desktop entry paths", async () => {
  const source = await readFile(
    new URL("../apps/desktop/scripts/build-development-main.mjs", import.meta.url),
    "utf8",
  );
  const entry = await readFile(
    new URL("../apps/desktop/src/main/index.ts", import.meta.url),
    "utf8",
  );
  expect(source).toContain('["rev-parse", "--short=12", "HEAD"]');
  expect(source).toContain('["diff-index", "--quiet", "HEAD", "--"]');
  expect(source).toContain("/^[a-f0-9]{12}$/u.test(revisionText)");
  expect(source).toContain("__CODEX_SWITCHER_BUILD_ID__: JSON.stringify(buildId)");
  expect(source).toContain('path.join(desktopRoot, "dist", "main", "index.js")');
  expect(source).toContain("const __CODEX_SWITCHER_BUILD_ID__ = ${JSON.stringify(buildId)};");
  expect(source).toContain('"unversioned"');
  expect(entry).toContain('typeof __CODEX_SWITCHER_BUILD_ID__ === "string"');
  expect(entry).toContain(' : "unversioned"');
  expect(entry).not.toContain('"node:child_process"');
  expect(entry).not.toContain("spawnSync(");
});
